import { ThreadId, type OrchestrationV2DomainEvent } from "@t3tools/contracts";
import { TestClock } from "effect/testing";
import * as EventSink from "./orchestration-v2/EventSink.ts";
import * as ServerConfig from "./config.ts";
import * as ServerSettings from "./serverSettings.ts";
import * as StorageLocations from "./storageLocations.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";

import { resolveStorageLocation, storageFolderFallbackReason } from "./storageLocationPath.ts";

describe("storage location paths", () => {
  it.effect("uses the default, expands home and rejects relative paths and roots", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const home = path.resolve("example-home");
      const fallback = path.join(home, "fallback");
      expect(resolveStorageLocation("", fallback, path, home)).toBe(fallback);
      expect(resolveStorageLocation("~/files", fallback, path, home)).toBe(
        path.join(home, "files"),
      );
      expect(resolveStorageLocation("relative", fallback, path, home)).toBeNull();
      expect(resolveStorageLocation(path.parse(home).root, fallback, path, home)).toBeNull();
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("creates a missing folder only when its parent is available", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const volume = path.join(root, "Archive");
      const folder = path.join(volume, "files");
      expect(yield* storageFolderFallbackReason(folder, fs, path)).toBe("folder-unavailable");
      expect(yield* fs.exists(volume)).toBe(false);
      yield* fs.makeDirectory(volume);
      expect(yield* storageFolderFallbackReason(folder, fs, path)).toBeNull();
      expect(yield* fs.exists(folder)).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("agent and terminal storage environment", () => {
  it("sets only configured locations and preserves the pnpm store", () => {
    expect(
      StorageLocations.storageEnvironment({ temp: null, caches: null, emulators: null }, false),
    ).toEqual({});
    expect(
      StorageLocations.storageEnvironment(
        { temp: "/archive/temp/thread-1", caches: "/archive/cache", emulators: "/archive/avd" },
        false,
      ),
    ).toEqual({
      TMPDIR: "/archive/temp/thread-1",
      CLAUDE_CODE_TMPDIR: "/archive/temp/thread-1",
      XDG_CACHE_HOME: "/archive/cache",
      npm_config_cache: "/archive/cache",
      YARN_CACHE_FOLDER: "/archive/cache",
      ANDROID_AVD_HOME: "/archive/avd",
    });
  });
});

describe("storage outages", () => {
  it.effect("falls back once per affected thread and resets the outage after recovery", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const base = yield* fs.makeTempDirectoryScoped();
      const parent = path.join(base, "custom");
      const configured = path.join(parent, "scratch");
      const volume = path.join(base, "Archive");
      const captureFolder = path.join(volume, "captures");
      const thread = ThreadId.make("thread-one");
      const another = ThreadId.make("thread-two");
      const writes = new Array<ReadonlyArray<OrchestrationV2DomainEvent>>();
      const eventSink = {
        write: ({ events }: { readonly events: ReadonlyArray<OrchestrationV2DomainEvent> }) =>
          Effect.sync(() => {
            writes.push(events);
            return [];
          }),
      } as unknown as typeof EventSink.EventSinkV2.Service;
      yield* Effect.gen(function* () {
        const storage = yield* StorageLocations.StorageLocations;
        expect(yield* storage.resolve("scratch", thread)).toEqual({
          directory: path.join(base, "scratch"),
          fallback: { configured, reason: "folder-unavailable" },
        });
        yield* storage.resolve("scratch", thread);
        yield* storage.resolve("scratch", another);
        expect(writes.flat().map((event) => event.threadId)).toEqual([thread, another]);
        expect(writes[0]?.[0]).toMatchObject({
          payload: {
            storageFallback: { kind: "scratch", reason: "folder-unavailable" },
            message: "The scratch folder isn't available. Files are going to the default folder.",
          },
        });
        yield* fs.makeDirectory(parent);
        yield* TestClock.adjust("4 seconds");
        expect(yield* storage.resolve("scratch", thread)).toEqual({
          directory: configured,
          fallback: null,
        });
        yield* fs.rename(parent, path.join(base, "custom-offline"));
        yield* TestClock.adjust("4 seconds");
        yield* storage.resolve("scratch", thread);
        expect(writes.flat().map((event) => event.threadId)).toEqual([thread, another, thread]);

        expect((yield* storage.resolve("captures", thread)).fallback).toEqual({
          configured: captureFolder,
          reason: "volume-unmounted",
        });
        expect(yield* fs.exists(volume)).toBe(false);
        expect(writes[3]?.[0]).toMatchObject({
          payload: {
            storageFallback: { kind: "captures", volume: "Archive", reason: "volume-unmounted" },
            message: "Archive isn't connected. Capture files are going to the internal disk.",
          },
        });
        const { locations } = yield* storage.getStatus;
        expect(locations).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              kind: "scratch",
              available: false,
              fallbackReason: "folder-unavailable",
            }),
            expect.objectContaining({
              kind: "captures",
              available: false,
              fallbackReason: "volume-unmounted",
            }),
          ]),
        );
      }).pipe(
        Effect.provide(
          StorageLocations.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                ServerConfig.layerTest(base, base),
                ServerSettings.layerTest({
                  storageLocations: { scratch: configured, captures: captureFolder },
                  storageLocationMounts: { captures: volume },
                }),
                Layer.succeed(EventSink.EventSinkV2, eventSink),
                NodeCrypto.layer,
              ),
            ),
          ),
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
