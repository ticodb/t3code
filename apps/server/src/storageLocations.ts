// oxlint-disable-next-line effecttsgo/node-builtin-import -- Imported thread IDs need a filesystem-safe deterministic name.
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";
import {
  DEFAULT_SERVER_SETTINGS,
  EventId,
  storageLocationKinds,
  TurnItemId,
  type HostStorageVolume,
  type ServerSettings,
  type StorageFallbackReason,
  type StorageLocationKind,
  type StorageLocationsStatus,
  type ThreadId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "./config.ts";
import * as EventSink from "./orchestration-v2/EventSink.ts";
import * as ServerSettingsService from "./serverSettings.ts";
import {
  managedTempMarker,
  storageFolderFallbackReason,
  realStoragePath,
  resolveStorageLocation,
} from "./storageLocationPath.ts";
import { listStorageVolumes, storageVolumeFor } from "./storageVolumes.ts";

type Resolution = {
  readonly directory: string | null;
  readonly fallback: { readonly configured: string; readonly reason: StorageFallbackReason } | null;
};

export class StorageLocations extends Context.Service<
  StorageLocations,
  {
    readonly retryAfterUnavailable: (
      kind: StorageLocationKind,
      threadId?: ThreadId,
    ) => Effect.Effect<Resolution>;
    readonly resolve: (kind: StorageLocationKind, threadId?: ThreadId) => Effect.Effect<Resolution>;
    readonly getStatus: Effect.Effect<StorageLocationsStatus>;
    readonly listVolumes: Effect.Effect<readonly HostStorageVolume[]>;
    readonly processEnvironment: (threadId: ThreadId) => Effect.Effect<Record<string, string>>;
    readonly removeThreadTemp: (threadId: ThreadId) => Effect.Effect<void>;
  }
>()("t3/storageLocations") {}

const configuredStoragePath = (settings: ServerSettings, kind: StorageLocationKind) =>
  kind === "worktrees" ? settings.worktreesDirectory : settings.storageLocations[kind];

export function threadTempFolderName(threadId: ThreadId): string {
  // Imported IDs can contain colons and external clients can supply path separators.
  return /^[a-zA-Z0-9_-]+$/.test(threadId) && threadId.length <= 128
    ? threadId
    : NodeCrypto.createHash("sha256").update(threadId).digest("hex");
}

export const storageEnvironment = (
  folders: {
    readonly temp: string | null;
    readonly caches: string | null;
    readonly emulators: string | null;
  },
  windows: boolean,
): Record<string, string> => ({
  ...(folders.temp === null
    ? {}
    : {
        TMPDIR: folders.temp,
        CLAUDE_CODE_TMPDIR: folders.temp,
        ...(windows ? { TEMP: folders.temp, TMP: folders.temp } : {}),
      }),
  ...(folders.caches === null
    ? {}
    : {
        XDG_CACHE_HOME: folders.caches,
        npm_config_cache: folders.caches,
        YARN_CACHE_FOLDER: folders.caches,
      }),
  ...(folders.emulators === null ? {} : { ANDROID_AVD_HOME: folders.emulators }),
});

const labels: Record<StorageLocationKind, string> = {
  worktrees: "Worktree",
  scratch: "Scratch",
  temp: "Agent temp",
  captures: "Capture",
  logs: "Log",
  caches: "Cache",
  emulators: "Emulator",
};

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const settings = yield* ServerSettingsService.ServerSettingsService;
  const events = yield* EventSink.EventSinkV2;
  const random = yield* SecureRandom.SecureRandom;
  const outagePrefix = yield* random.uuidV4().pipe(Effect.orDie);
  let outageCount = 0;
  const home = yield* HostProcess.HomeDirectory;
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const availability = yield* Cache.make({
    capacity: 32,
    timeToLive: "3 seconds",
    lookup: (key: string) => {
      const [directory = "", mount] = key.split("\0");
      return storageFolderFallbackReason(directory, fs, path, mount);
    },
  });
  const volumes = yield* Effect.cachedWithTTL(
    listStorageVolumes(platform, path, home),
    "3 seconds",
  );
  const getSettings = settings.getSettings.pipe(
    Effect.orElseSucceed(() => DEFAULT_SERVER_SETTINGS),
  );
  const outages = new Map<
    StorageLocationKind,
    {
      readonly configured: string;
      readonly reason: StorageFallbackReason;
      readonly id: string;
      readonly notified: Set<ThreadId>;
    }
  >();
  const knownVolumes = new Map<StorageLocationKind, HostStorageVolume>();
  const tempDefault = path.join(config.stateDir, "agent-temp");
  const defaults = {
    worktrees: config.worktreesDir,
    scratch: path.join(config.baseDir, "scratch"),
    temp: null,
    captures: config.browserArtifactsDir,
    logs: path.join(config.stateDir, "logs"),
    caches: null,
    emulators: null,
  };
  const pickerDefaults = {
    ...defaults,
    temp: NodeOS.tmpdir(),
    caches: environment.XDG_CACHE_HOME || path.join(home, ".cache"),
    emulators:
      environment.ANDROID_AVD_HOME ||
      path.join(
        environment.ANDROID_EMULATOR_HOME ||
          environment.ANDROID_USER_HOME ||
          path.join(home, ".android"),
        "avd",
      ),
  };

  const warn = Effect.fn("StorageLocations.warn")(function* (
    kind: StorageLocationKind,
    configured: string,
    reason: StorageFallbackReason,
    threadId: ThreadId | undefined,
    mount?: string,
  ) {
    let outage = outages.get(kind);
    if (outage?.configured !== configured || outage.reason !== reason) {
      outage = { configured, reason, id: `${outagePrefix}:${++outageCount}`, notified: new Set() };
      outages.set(kind, outage);
      yield* Effect.logWarning("Storage location is unavailable", { kind, reason });
    }
    if (threadId === undefined || outage.notified.has(threadId)) return;
    outage.notified.add(threadId);
    const volume = knownVolumes.get(kind);
    const mountName = /^(?:\/Volumes|\/media\/[^/]+|\/run\/media\/[^/]+|\/mnt)\/([^/]+)/.exec(
      configured,
    )?.[1];
    const name =
      (volume?.path === mount ? volume?.name : undefined) ??
      (mount === undefined ? undefined : path.basename(mount) || mount) ??
      mountName ??
      (platform === "win32" ? path.parse(configured).root : "The storage location");
    const now = yield* DateTime.now;
    yield* events
      .write({
        events: [
          {
            id: EventId.make(`storage-outage:${outage.id}:${threadId}`),
            threadId,
            type: "turn-item.updated",
            occurredAt: now,
            payload: {
              id: TurnItemId.make(`storage-outage:${outage.id}:${threadId}`),
              threadId,
              runId: null,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 0,
              status: "completed",
              title: null,
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              type: "system_notice",
              level: "warning",
              storageFallback: { kind, volume: name, reason },
              message:
                reason === "volume-unmounted"
                  ? `${name} isn't connected. ${labels[kind]} files are going to the internal disk.`
                  : `The ${labels[kind].toLowerCase()} folder isn't available. Files are going to the default folder.`,
            },
          },
        ],
      })
      .pipe(
        Effect.catch((cause) => {
          outage.notified.delete(threadId);
          return Effect.logWarning("Could not record storage notice", { kind, cause });
        }),
      );
  });

  const resolveFrom = Effect.fn("StorageLocations.resolveFrom")(function* (
    current: ServerSettings,
    kind: StorageLocationKind,
    threadId?: ThreadId,
  ): Effect.fn.Return<Resolution> {
    const configured = configuredStoragePath(current, kind);
    const directory = resolveStorageLocation(configured, defaults[kind], path, home);
    if (configured === "") {
      outages.delete(kind);
      return { directory: kind === "logs" ? config.logsDir : directory, fallback: null };
    }
    const mount = current.storageLocationMounts[kind];
    const reason =
      directory === null
        ? "folder-unavailable"
        : yield* Cache.get(
            availability,
            mount === undefined ? directory : `${directory}\0${mount}`,
          );
    if (reason === null) {
      outages.delete(kind);
      return { directory: kind === "logs" ? config.logsDir : directory, fallback: null };
    }
    yield* warn(kind, directory ?? configured, reason, threadId, mount);
    return {
      directory: kind === "logs" ? config.logsDir : kind === "temp" ? tempDefault : defaults[kind],
      fallback: { configured, reason },
    };
  });

  const resolve = Effect.fn("StorageLocations.resolve")(function* (
    kind: StorageLocationKind,
    threadId?: ThreadId,
  ) {
    return yield* resolveFrom(yield* getSettings, kind, threadId);
  });

  const retryAfterUnavailable = Effect.fn("StorageLocations.retryAfterUnavailable")(function* (
    kind: StorageLocationKind,
    threadId?: ThreadId,
  ) {
    const current = yield* getSettings;
    const directory = configuredStoragePath(current, kind);
    const resolved = resolveStorageLocation(directory, null, path, home);
    if (resolved !== null) {
      const mount = current.storageLocationMounts[kind];
      yield* Cache.invalidate(
        availability,
        mount === undefined ? resolved : `${resolved}\0${mount}`,
      );
    }
    return yield* resolveFrom(current, kind, threadId);
  });

  const getStatus = Effect.fn("StorageLocations.getStatus")(function* () {
    const current = yield* getSettings;
    const mounted = yield* volumes;
    const locations = yield* Effect.forEach(
      storageLocationKinds,
      (kind) =>
        Effect.gen(function* () {
          const configured = configuredStoragePath(current, kind);
          const configuredPath = resolveStorageLocation(configured, defaults[kind], path, home);
          const result = yield* resolveFrom(current, kind);
          const defaultFolder = pickerDefaults[kind];
          const realDefault = yield* realStoragePath(
            path.isAbsolute(defaultFolder) ? defaultFolder : home,
            fs,
            path,
          );
          const defaultVolume = storageVolumeFor(realDefault, mounted, path);
          const volume =
            configuredPath === null || result.fallback !== null
              ? (knownVolumes.get(kind) ?? null)
              : storageVolumeFor(configuredPath, mounted, path);
          if (result.fallback === null && volume !== null) knownVolumes.set(kind, volume);
          return {
            kind,
            configured,
            effective: result.directory,
            defaultVolumePath: defaultVolume?.path ?? null,
            available: result.fallback === null,
            ...(result.fallback === null ? {} : { fallbackReason: result.fallback.reason }),
            volume,
          };
        }),
      { concurrency: 7 },
    );
    const internal = storageVolumeFor(config.stateDir, mounted, path);
    // Suggest only when the server's disk is under 25% free and an external disk has 100 GB more.
    const suggestion =
      current.storageLocationSuggestionDismissed ||
      internal?.freeBytes == null ||
      internal.totalBytes == null ||
      internal.freeBytes >= internal.totalBytes * 0.25
        ? null
        : (mounted
            .filter(
              (volume) =>
                volume.removable &&
                !volume.network &&
                (volume.freeBytes ?? 0) >= internal.freeBytes! + 100_000_000_000,
            )
            .toSorted((a, b) => (b.freeBytes ?? 0) - (a.freeBytes ?? 0))[0] ?? null);
    return { locations, suggestion };
  });

  const prepareThreadTemp = Effect.fn("StorageLocations.prepareThreadTemp")(
    function* (root: string, folderName: string) {
      if (root === tempDefault) yield* fs.makeDirectory(root, { recursive: true, mode: 0o700 });
      const folder = path.join(root, folderName);
      const marker = path.join(folder, managedTempMarker);
      const created = yield* fs.makeDirectory(folder, { mode: 0o700 }).pipe(
        Effect.as(true),
        Effect.catchIf(
          (error) => error.reason._tag === "AlreadyExists",
          () => Effect.succeed(false),
        ),
      );
      if (!created) {
        const stat = yield* fs.lstat(folder);
        if (stat.type !== "Directory" || (yield* fs.lstat(marker)).type !== "File") return null;
        const now = DateTime.toDateUtc(yield* DateTime.now);
        yield* fs.utimes(marker, now, now);
      } else {
        yield* fs.writeFileString(marker, "", { flag: "wx", mode: 0o600 });
      }
      return folder;
    },
    Effect.orElseSucceed(() => null),
  );
  const tempPreparation = yield* Cache.make({
    capacity: 128,
    timeToLive: "1 second",
    lookup: (key: string) => {
      const [root = "", folderName = ""] = key.split("\0");
      return prepareThreadTemp(root, folderName);
    },
  });

  const processEnvironment = Effect.fn("StorageLocations.processEnvironment")(function* (
    threadId: ThreadId,
  ) {
    const current = yield* getSettings;
    const [temp, caches, emulators] = yield* Effect.all(
      [
        resolveFrom(current, "temp", threadId),
        resolveFrom(current, "caches", threadId),
        resolveFrom(current, "emulators", threadId),
      ],
      { concurrency: 3 },
    );
    const folderName = threadTempFolderName(threadId);
    let tempFolder =
      temp.directory === null
        ? null
        : yield* Cache.get(tempPreparation, `${temp.directory}\0${folderName}`);
    if (temp.directory !== null && temp.directory !== tempDefault && tempFolder === null) {
      const mount = current.storageLocationMounts.temp;
      const reason = yield* storageFolderFallbackReason(temp.directory, fs, path, mount);
      yield* warn("temp", temp.directory, reason ?? "folder-unavailable", threadId, mount);
      tempFolder = yield* Cache.get(tempPreparation, `${tempDefault}\0${folderName}`);
    }
    if (current.storageLocations.logs !== "") yield* resolveFrom(current, "logs", threadId);
    return storageEnvironment(
      {
        temp: tempFolder,
        caches: caches.directory,
        emulators: emulators.directory,
      },
      platform === "win32",
    );
  });

  const removeThreadTemp = Effect.fn("StorageLocations.removeThreadTemp")(function* (
    threadId: ThreadId,
  ) {
    const current = yield* getSettings;
    const roots = new Set([
      tempDefault,
      ...[current.storageLocations.temp, ...current.previousAgentTempDirectories].map((setting) =>
        resolveStorageLocation(setting, null, path, home),
      ),
    ]);
    for (const root of roots) {
      if (root === null) continue;
      const folderName = threadTempFolderName(threadId);
      yield* Cache.invalidate(tempPreparation, `${root}\0${folderName}`);
      const folder = path.join(root, folderName);
      yield* Effect.gen(function* () {
        const stat = yield* fs.lstat(folder).pipe(Effect.option);
        if (stat._tag !== "Some" || stat.value.type !== "Directory") return;
        const marker = yield* fs.lstat(path.join(folder, managedTempMarker)).pipe(Effect.option);
        if (marker._tag !== "Some" || marker.value.type !== "File") return;
        yield* fs.remove(folder, { recursive: true, force: true });
      }).pipe(
        Effect.catch((cause) => Effect.logWarning("Could not remove agent temp files", { cause })),
      );
    }
  });

  return StorageLocations.of({
    resolve,
    retryAfterUnavailable,
    getStatus: getStatus(),
    listVolumes: volumes,
    processEnvironment,
    removeThreadTemp,
  });
});

export const layer = Layer.effect(StorageLocations, make);
