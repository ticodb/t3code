import { describe, expect, it } from "vite-plus/test";
import { simulatorArguments } from "./SimulatorStorage.ts";

describe("local simulator sets", () => {
  it("routes creation and custom devices to the configured set and keeps default devices usable", () => {
    const folder = "/Volumes/Archive/t3/ios-simulators";
    const custom = "A58EBD49-FA07-4A8E-9894-E0088B45B5E4";
    const defaultDevice = "4451185B-5A46-40AB-B97F-F3F7739BCEE4";
    const args = (input: string[]) => simulatorArguments(input, folder, (id) => id === custom);
    expect(args(["simctl", "create", "Test", "iPhone", "iOS"])).toEqual([
      "simctl",
      "--set",
      folder,
      "create",
      "Test",
      "iPhone",
      "iOS",
    ]);
    expect(args(["simctl", "launch", custom, "example.app"])).toEqual([
      "simctl",
      "--set",
      folder,
      "launch",
      custom,
      "example.app",
    ]);
    expect(args(["simctl", "boot", defaultDevice])).toEqual(["simctl", "boot", defaultDevice]);
    expect(args(["devicectl", "list", "devices"])).toEqual(["devicectl", "list", "devices"]);
  });
});
