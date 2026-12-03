import type { ServerSettings } from "@t3tools/contracts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";

export function isFilesystemRoot(directory: string, path: Path.Path): boolean {
  return path.dirname(directory) === directory;
}

export function resolveStorageLocation<D extends string | null>(
  setting: string,
  defaultDir: D,
  path: Path.Path,
  home: string,
): string | D | null {
  if (setting === "") return defaultDir;
  const expanded = expandHomePath(setting, home);
  if (!path.isAbsolute(expanded)) return null;
  const resolved = path.resolve(expanded);
  return isFilesystemRoot(resolved, path) ? null : resolved;
}

export const mountPresent = Effect.fn("StorageLocations.mountPresent")(
  function* (mount: string, fs: FileSystem.FileSystem, path: Path.Path) {
    const stat = yield* fs.stat(mount);
    if (isFilesystemRoot(mount, path)) return stat.type === "Directory";
    return stat.dev !== (yield* fs.stat(path.dirname(mount))).dev;
  },
  Effect.orElseSucceed(() => false),
);

export const managedTempMarker = ".t3-agent-temp";

export const storageFolderFallbackReason = Effect.fn("StorageLocations.probeFolder")(
  function* (folder: string, fs: FileSystem.FileSystem, path: Path.Path, mount?: string) {
    if (mount !== undefined && !(yield* mountPresent(mount, fs, path)))
      return "volume-unmounted" as const;
    const real = yield* realStoragePath(folder, fs, path);
    if (isFilesystemRoot(real, path)) return "folder-unavailable" as const;
    for (let parent = real; !isFilesystemRoot(parent, path); parent = path.dirname(parent)) {
      if (yield* fs.exists(path.join(parent, ".git")).pipe(Effect.orElseSucceed(() => false)))
        return "folder-unavailable" as const;
    }
    const isDirectory = yield* fs.stat(folder).pipe(
      Effect.map((stat) => stat.type === "Directory"),
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () =>
          fs.stat(path.dirname(folder)).pipe(
            Effect.flatMap((parent) =>
              parent.type === "Directory"
                ? fs.makeDirectory(folder, { recursive: false }).pipe(
                    Effect.as(true),
                    Effect.catchIf(
                      (error) => error.reason._tag === "AlreadyExists",
                      () => fs.stat(folder).pipe(Effect.map((stat) => stat.type === "Directory")),
                    ),
                  )
                : Effect.succeed(false),
            ),
          ),
      ),
    );
    if (!isDirectory) return "folder-unavailable" as const;
    yield* fs.access(folder, { writable: true });
    return null;
  },
  Effect.timeoutOption("2 seconds"),
  Effect.map((result) => (result._tag === "Some" ? result.value : ("folder-unavailable" as const))),
  Effect.orElseSucceed(() => "folder-unavailable" as const),
);

export const realStoragePath = Effect.fn("StorageLocations.realPath")(function* (
  folder: string,
  fs: FileSystem.FileSystem,
  path: Path.Path,
) {
  const missing: string[] = [];
  let current = folder;
  while (true) {
    const real = yield* fs.realPath(current).pipe(Effect.option);
    if (real._tag === "Some") return path.join(real.value, ...missing.reverse());
    const parent = path.dirname(current);
    if (parent === current) return folder;
    missing.push(path.basename(current));
    current = parent;
  }
});

export function containsStoragePath(root: string, target: string, path: Path.Path): boolean {
  const relative = path.relative(root, target);
  return (
    relative === "" ||
    (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep))
  );
}

export function managedScratchDirectories(
  settings: Pick<ServerSettings, "storageLocations" | "previousScratchDirectories">,
  fallback: string,
  path: Path.Path,
  home: string,
) {
  return new Set([
    fallback,
    ...[settings.storageLocations.scratch, ...settings.previousScratchDirectories]
      .map((directory) => resolveStorageLocation(directory, null, path, home))
      .filter((directory) => directory !== null),
  ]);
}
