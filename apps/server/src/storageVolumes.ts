// oxlint-disable effecttsgo/node-builtin-import -- The host mount table and statfs have no Effect platform API.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeUtil from "node:util";
import type { HostStorageVolume } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as Path from "effect/Path";
import { containsStoragePath } from "./storageLocationPath.ts";

const exec = NodeUtil.promisify(NodeChildProcess.execFile);
const decodeMountPath = (value: string) =>
  value.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8)));
const networkType =
  /^(?:afpfs|cifs|davfs2?|fuse\.(?:sshfs|rclone)|nfs4?|smb3?|smbfs|sshfs|webdav)$/i;
type Mount = Omit<HostStorageVolume, "freeBytes" | "totalBytes">;

const internalDisk: Mount = { path: "/", name: "Internal disk", network: false, removable: false };
const linuxStoragePath = /^\/(?:home(?:\/|$)|media\/|run\/media\/|mnt\/)/;
const linuxSystemPath = /^\/(?:boot[^/]*|snap|proc|sys|var\/lib)(?:\/|$)|^\/run(?:$|\/(?!media\/))/;
const linuxVirtualType = /^(?:autofs|overlay|squashfs|tmpfs)$/;

export function parseMacSystemDisks(stdout: string) {
  return new Set(
    Array.from(
      stdout.matchAll(/APFS Volume Disk \(Role\):\s+(disk\S+) \((?!No specific role\))[^)]+\)/g),
      ([, disk]) => "/dev/" + disk,
    ),
  );
}

export function parseMacMountTable(stdout: string) {
  return stdout.split("\n").flatMap((line) => {
    const match = /^(.+?) on (.+) \(([^,)]+)(?:, ([^)]+))?\)$/.exec(line);
    if (!match) return [];
    const [, source = "", raw = "", type = "", options = ""] = match;
    const folder = decodeMountPath(raw);
    const network = networkType.test(type);
    if (folder !== "/") {
      if (options.split(", ").includes("nobrowse")) return [];
      if (!network && !folder.startsWith("/Volumes/")) return [];
      if (folder.toLowerCase() === "/volumes/recovery") return [];
    }
    return [{ source, folder, type, network }];
  });
}

export function parseLinuxMountTable(table: string) {
  return table.split("\n").flatMap((line) => {
    const [left, right] = line.split(" - ");
    const [, , device, , directory] = left?.split(" ") ?? [];
    const [type] = right?.split(" ") ?? [];
    if (!device || !directory || !type) return [];
    const folder = decodeMountPath(directory);
    const network = networkType.test(type);
    if (folder !== "/") {
      if (linuxSystemPath.test(folder) || linuxVirtualType.test(type)) return [];
      if (!network && !linuxStoragePath.test(folder)) return [];
    }
    return [{ device, folder, network }];
  });
}

async function macSystemDisks() {
  const { stdout } = await exec("/usr/sbin/diskutil", ["apfs", "list"], {
    timeout: 1500,
    env: { ...process.env, LC_ALL: "C" },
  }).catch(() => ({ stdout: "" }));
  return parseMacSystemDisks(stdout);
}

const linuxRemovable = async (device: string) => {
  const sysPath = await NodeFSP.realpath("/sys/dev/block/" + device).catch(() => "");
  if (sysPath.includes("/usb")) return true;
  for (const candidate of [sysPath, sysPath.slice(0, sysPath.lastIndexOf("/"))]) {
    if (
      candidate &&
      (await NodeFSP.readFile(candidate + "/removable", "utf8").catch(() => "")).trim() === "1"
    )
      return true;
  }
  return false;
};

async function readMounts(platform: NodeJS.Platform, path: Path.Path): Promise<Mount[]> {
  if (platform === "win32") {
    const { stdout } = await exec(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-CimInstance Win32_LogicalDisk | ForEach-Object { '{0}|{1}|{2}' -f $_.DeviceID,$_.DriveType,$_.VolumeName }",
      ],
      { timeout: 2500 },
    );
    return stdout
      .trim()
      .split(/\r?\n/)
      .flatMap((line) => {
        const [drive, type, name] = line.split("|");
        return drive && /^[A-Z]:$/i.test(drive)
          ? [
              {
                path: drive + "\\",
                name: name || drive,
                network: type === "4",
                removable: type === "2",
              },
            ]
          : [];
      });
  }
  if (platform === "darwin") {
    const { stdout } = await exec("/sbin/mount", [], { timeout: 2500 });
    const mounts = parseMacMountTable(stdout);
    const systemDisks = mounts.some(({ folder, type }) => folder !== "/" && type === "apfs")
      ? await macSystemDisks()
      : new Set<string>();
    return Promise.all(
      mounts
        .filter(({ folder, source }) => folder === "/" || !systemDisks.has(source))
        .map(async ({ source, folder, network }) => {
          if (folder === "/") return internalDisk;
          const info =
            !network && source.startsWith("/dev/")
              ? await exec("/usr/sbin/diskutil", ["info", "-plist", source], {
                  timeout: 1500,
                }).then(
                  ({ stdout }) => stdout,
                  () => "",
                )
              : "";
          return {
            path: folder,
            name: path.basename(folder),
            network,
            removable: /<key>Internal<\/key>\s*<false\s*\/>/.test(info),
          };
        }),
    );
  }
  if (platform !== "linux") return [];
  const table = await NodeFSP.readFile("/proc/self/mountinfo", "utf8");
  return Promise.all(
    parseLinuxMountTable(table).map(async ({ device, folder, network }) =>
      folder === "/"
        ? internalDisk
        : {
            path: folder,
            name: path.basename(folder),
            network,
            removable: !network && (await linuxRemovable(device)),
          },
    ),
  );
}

export const listStorageVolumes = Effect.fn("StorageLocations.listVolumes")(function* (
  platform: NodeJS.Platform,
  path: Path.Path,
  home: string,
) {
  const mounts = yield* Effect.promise(() => readMounts(platform, path).catch((): Mount[] => []));
  const root = path.parse(home).root;
  if (!mounts.some((volume) => volume.path === root))
    mounts.push({ path: root, name: "Internal disk", network: false, removable: false });
  return yield* Effect.forEach(
    new Map(mounts.map((mount) => [mount.path, mount])).values(),
    (mount) =>
      Effect.promise(() => NodeFSP.statfs(mount.path).catch(() => null)).pipe(
        Effect.timeoutOption("1 second"),
        Effect.map((stat): HostStorageVolume => ({
          ...mount,
          freeBytes:
            stat._tag === "Some" && stat.value !== null
              ? stat.value.bavail * stat.value.bsize
              : null,
          totalBytes:
            stat._tag === "Some" && stat.value !== null
              ? stat.value.blocks * stat.value.bsize
              : null,
        })),
      ),
    { concurrency: 8 },
  );
});

export function storageVolumeFor(
  folder: string,
  volumes: readonly HostStorageVolume[],
  path: Path.Path,
) {
  return volumes.reduce<HostStorageVolume | null>(
    (match, volume) =>
      containsStoragePath(volume.path, folder, path) &&
      (match === null || volume.path.length > match.path.length)
        ? volume
        : match,
    null,
  );
}
