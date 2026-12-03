import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";

/** @internal */
export function simulatorArguments(
  args: readonly string[],
  set: string,
  owns: (udid: string) => boolean,
) {
  if (args[0] !== "simctl" || args[1] === "--set") return args;
  const command = args[1];
  const udid = args
    .slice(2)
    .find((argument) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(argument));
  return command === "create" || (udid !== undefined && owns(udid))
    ? ["simctl", "--set", set, ...args.slice(1)]
    : args;
}

const shim = String.raw`
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
const simulatorArguments = ${simulatorArguments.toString()};
const args = process.argv.slice(2);
const set = process.env.T3_SIMULATOR_SET;
const xcrun = "/usr/bin/xcrun";
const owns = (udid) => existsSync(join(set, udid.toUpperCase(), "device.plist"));
if (set && args[0] === "simctl" && args[1] === "list" &&
    args.includes("devices") && args.some((arg) => ["-j", "--json", "-json"].includes(arg))) {
  const read = (arguments_) => spawnSync(xcrun, arguments_, { encoding: "utf8", timeout: 4000 });
  const primary = read(args);
  const extra = read(["simctl", "--set", set, ...args.slice(1)]);
  try {
    const standard = JSON.parse(primary.stdout);
    const additional = JSON.parse(extra.stdout);
    for (const [runtime, devices] of Object.entries(additional.devices)) {
      const existing = standard.devices[runtime] ?? [];
      const ids = new Set(existing.map((device) => device.udid));
      standard.devices[runtime] = [...existing, ...devices.filter((device) => !ids.has(device.udid))];
    }
    writeFileSync(1, JSON.stringify(standard));
    process.exit();
  } catch {
    if (primary.stdout) writeFileSync(1, primary.stdout);
    if (primary.stderr) writeFileSync(2, primary.stderr);
    process.exit(primary.status ?? 1);
  }
}
const child = spawn(xcrun, set ? simulatorArguments(args, set, owns) : args, { stdio: "inherit" });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
child.on("error", (error) => { console.error(error.message); process.exitCode = 1; });
child.on("exit", (status) => { process.exitCode = status ?? 1; });
`;

const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

export const installSimulatorShim = Effect.fn("LocalDeviceHost.installSimulatorShim")(function* (
  directory: string,
  node: string,
  fs: FileSystem.FileSystem,
  path: Path.Path,
) {
  const program = path.join(directory, "simulator-storage.mjs");
  yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
  yield* fs.writeFileString(program, shim, { mode: 0o600 });
  yield* fs.writeFileString(
    path.join(directory, "xcrun"),
    `#!/bin/sh\nexec ${quote(node)} ${quote(program)} "$@"\n`,
    { mode: 0o700 },
  );
  return directory;
});
