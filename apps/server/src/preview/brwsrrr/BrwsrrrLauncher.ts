import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { telemetryChannel } from "../../config.ts";

const bundleId = "gg.tico.brwsrrr";

export const make = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  const home = yield* HostProcess.HomeDirectory;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const override =
    telemetryChannel === "dev"
      ? Option.getOrUndefined(
          yield* Config.option(Config.NonEmptyString("T3_BRWSRRR_SOCKET")).pipe(
            Effect.orElseSucceed(Option.none),
          ),
        )
      : undefined;
  const socketPath =
    override ?? path.join(home, "Library/Application Support/brwsrrr/Agent/host.sock");
  const isMac = platform === "darwin";

  const installed = !isMac
    ? Effect.succeed(false)
    : override !== undefined
      ? Effect.succeed(true)
      : spawner
          .exitCode(
            ChildProcess.make(
              "/usr/bin/osascript",
              [
                "-l",
                "JavaScript",
                "-e",
                `ObjC.import("AppKit"); if (!ObjC.unwrap($.NSWorkspace.sharedWorkspace.URLForApplicationWithBundleIdentifier("${bundleId}"))) throw Error("Missing application");`,
              ],
              { stdout: "ignore", stderr: "ignore" },
            ),
          )
          .pipe(
            Effect.map((code) => code === 0),
            Effect.timeoutOrElse({
              duration: "2 seconds",
              orElse: () => Effect.succeed(false),
            }),
            Effect.orElseSucceed(() => false),
          );

  // A recreated listener can reuse the pathname. Compare the socket identity before retrying.
  const endpoint = fs.stat(socketPath).pipe(
    Effect.map((info) =>
      info.type === "Socket"
        ? `${Option.getOrUndefined(info.ino)}:${Option.getOrUndefined(info.mtime)?.getTime()}`
        : undefined,
    ),
    Effect.orElseSucceed(() => undefined),
  );
  const launch =
    override !== undefined
      ? Effect.void
      : spawner
          .exitCode(
            ChildProcess.make("/usr/bin/open", ["-g", "-b", bundleId], {
              stdout: "ignore",
              stderr: "ignore",
            }),
          )
          .pipe(Effect.asVoid, Effect.ignore);

  return { isMac, socketPath, override, installed, endpoint, launch };
});
