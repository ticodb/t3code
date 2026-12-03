import { expect, it } from "vite-plus/test";

import { storageLocationForVolume } from "./storageLocations.ts";

it("uses the default only for the volume containing the default folder", () => {
  expect(storageLocationForVolume("scratch", "/", "/")).toBe("");
  expect(storageLocationForVolume("scratch", "/home", "/home")).toBe("");
  expect(storageLocationForVolume("scratch", "/", "/home")).toBe("/t3-scratch");
  expect(storageLocationForVolume("worktrees", "/mnt/archive", "/home")).toBe(
    "/mnt/archive/t3-worktrees",
  );
});

it("uses host path separators for Windows drives and POSIX mounts", () => {
  expect(storageLocationForVolume("temp", "C:\\", "C:\\")).toBe("");
  expect(storageLocationForVolume("temp", "D:\\", "C:\\")).toBe("D:\\t3-temp");
  expect(storageLocationForVolume("temp", "/Volumes/Work\\Archive", "/")).toBe(
    "/Volumes/Work\\Archive/t3-temp",
  );
});
