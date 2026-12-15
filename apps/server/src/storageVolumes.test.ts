import { expect, it } from "@effect/vitest";

import { parseLinuxMountTable, parseMacMountTable, parseMacSystemDisks } from "./storageVolumes.ts";

const macMounts = `
/dev/disk2s1s1 on / (apfs, sealed, local, read-only, journaled)
devfs on /dev (devfs, local, nobrowse)
/dev/disk2s6 on /System/Volumes/VM (apfs, local, noexec, journaled, noatime, nobrowse)
/dev/disk2s2 on /System/Volumes/Preboot (apfs, local, journaled, nobrowse)
/dev/disk2s4 on /System/Volumes/Update (apfs, local, journaled, nobrowse)
/dev/disk1s2 on /System/Volumes/xarts (apfs, local, noexec, journaled, noatime, nobrowse)
/dev/disk1s1 on /System/Volumes/iSCPreboot (apfs, local, journaled, nobrowse)
/dev/disk1s3 on /System/Volumes/Hardware (apfs, local, journaled, nobrowse)
/dev/disk2s5 on /System/Volumes/Data (apfs, local, protect, journaled, nobrowse)
map auto_home on /System/Volumes/Data/home (autofs, automounted, nobrowse)
/dev/disk6s1 on /Volumes/Seagate 2 TB (hfs, local, nodev, nosuid, journaled, noowners)
/Applications/Tapo.app/Wrapper on /private/var/folders/kz/abc/X/5C23 (nullfs, local, nodev, nosuid, read-only, nobrowse, mounted by tico)
/dev/disk2s3 on /Volumes/Recovery (apfs, local, journaled, nobrowse)
/dev/disk5s1 on /private/var/run/com.apple.security.cryptexd/mnt/com.apple.iPhoneOS.SimulatorRuntime-v24.2 (apfs, local, nodev, nosuid, read-only, journaled, noowners, noatime, nobrowse)
devices on /Users/tico/Library/Developer/CoreDevice/DeviceFS (devicefs, local, nobrowse)
`;

const linuxMounts = String.raw`
22 1 8:1 / / rw - ext4 /dev/sda1 rw
23 22 8:2 / /home rw - ext4 /dev/sda2 rw
24 23 0:47 / /home/tico/work rw - zfs tank/work rw
25 22 8:17 / /media/Backup\040Drive rw - ext4 /dev/sdb1 rw
26 22 8:33 / /run/media/tico/USB rw - exfat /dev/sdc1 rw
27 22 8:49 / /mnt/archive rw - ext4 /dev/sdd1 rw
28 22 0:49 / /srv/studio-nas rw - cifs //nas/studio rw
29 22 8:3 / /boot rw - ext4 /dev/sda3 rw
30 29 8:4 / /boot/efi rw - vfat /dev/sda4 rw
31 22 7:0 / /snap/core/1 ro - squashfs /dev/loop0 ro
32 22 0:12 / /proc rw - proc proc rw
33 22 0:13 / /sys rw - sysfs sysfs rw
34 22 0:14 / /run rw - tmpfs tmpfs rw
35 22 8:5 / /var/lib/containers rw - ext4 /dev/sda5 rw
36 22 0:15 / /mnt/overlay rw - overlay overlay rw
37 22 0:16 / /mnt/tmp rw - tmpfs tmpfs rw
38 22 7:1 / /mnt/image ro - squashfs /dev/loop1 ro
`;

it("shows only the startup disk and external disk from a macOS mount table", () => {
  expect(parseMacMountTable(macMounts).map(({ folder }) => folder)).toEqual([
    "/",
    "/Volumes/Seagate 2 TB",
  ]);
});

it("includes macOS network shares and identifies APFS volumes with system roles", () => {
  const mounts = parseMacMountTable(
    macMounts +
      `//tico@nas/studio on /Users/tico/studio-nas (smbfs, nodev, nosuid, mounted by tico)
/dev/disk7s2 on /Volumes/Spare Startup (apfs, local, journaled)
/dev/disk7s3 on /Volumes/Projects (apfs, local, journaled)
/dev/disk7s4 on /Volumes/Hidden (apfs, local, journaled, nobrowse)`,
  );
  expect(mounts.map(({ folder, network }) => [folder, network])).toEqual([
    ["/", false],
    ["/Volumes/Seagate 2 TB", false],
    ["/Users/tico/studio-nas", true],
    ["/Volumes/Spare Startup", false],
    ["/Volumes/Projects", false],
  ]);
  expect(
    parseMacSystemDisks(`|   |   APFS Volume Disk (Role):   disk7s2 (System)
|   |   APFS Volume Disk (Role):   disk7s3 (No specific role)`),
  ).toEqual(new Set(["/dev/disk7s2"]));
});

it("shows Linux user storage and network shares without system or virtual mounts", () => {
  expect(parseLinuxMountTable(linuxMounts).map(({ folder, network }) => [folder, network])).toEqual(
    [
      ["/", false],
      ["/home", false],
      ["/home/tico/work", false],
      ["/media/Backup Drive", false],
      ["/run/media/tico/USB", false],
      ["/mnt/archive", false],
      ["/srv/studio-nas", true],
    ],
  );
});
