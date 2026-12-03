import type {
  HostStorageVolume,
  StorageLocationKind,
  StorageLocationsStatus,
} from "@t3tools/contracts";
import { isWindowsAbsolutePath } from "@t3tools/shared/path";
import { msg, type M } from "gt-i18n";

export function storageLocationForVolume(
  kind: StorageLocationKind,
  volumePath: string,
  defaultVolumePath: string | null | undefined,
): string {
  if (volumePath === (defaultVolumePath === undefined ? "/" : defaultVolumePath)) return "";
  const separator = isWindowsAbsolutePath(volumePath) ? "\\" : "/";
  const root = volumePath.endsWith(separator) ? volumePath : volumePath + separator;
  return `${root}t3-${kind}`;
}

export function storageVolumeSummary(volume: HostStorageVolume, locale: string, resolve: M) {
  const name = volume.name === "Internal disk" ? resolve(msg("Internal disk")) : volume.name;
  const free = volume.freeBytes === null ? null : formatStorageBytes(volume.freeBytes, locale);
  const total = volume.totalBytes === null ? null : formatStorageBytes(volume.totalBytes, locale);
  const summary =
    free === null
      ? name
      : total === null
        ? resolve(msg`${{ name }} · ${{ free }} free`)
        : resolve(msg`${{ name }} · ${{ free }} free of ${{ total }}`);
  const tag = volume.network
    ? resolve(msg("Network"))
    : volume.removable
      ? resolve(msg("USB"))
      : null;
  return tag === null ? summary : resolve(msg`${{ summary }} · ${{ tag }}`);
}

const storageUnits = ["byte", "kilobyte", "megabyte", "gigabyte", "terabyte"] as const;

function formatStorageBytes(bytes: number, locale: string): string {
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < storageUnits.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit: storageUnits[unitIndex]!,
    maximumFractionDigits: 1,
  }).format(value);
}

export function storageLocationStatusText(
  status: StorageLocationsStatus["locations"][number] | undefined,
  locale: string,
  resolve: M,
) {
  if (status?.available === false) {
    return status.fallbackReason === "folder-unavailable"
      ? resolve(msg("Folder not available. Using the default folder."))
      : resolve(msg("Not connected. Using the internal disk."));
  }
  return status?.volume ? storageVolumeSummary(status.volume, locale, resolve) : undefined;
}
