import { PreviewLoginError } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const servicePrefix = "t3fill:";
type Entry = { readonly name: string; readonly username: string };
type ReadFailure = "keychainDenied" | "missingPassword" | "keychainRead";

export class PreviewT3fillKeychain extends Context.Service<
  PreviewT3fillKeychain,
  {
    readonly available: boolean;
    readonly list: () => Effect.Effect<ReadonlyArray<Entry>, PreviewLoginError>;
    readonly read: (entry: Entry) => Effect.Effect<Redacted.Redacted<string>, ReadFailure>;
  }
>()("t3/preview/PreviewT3fillKeychain") {}

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function decodeAttribute(value: string): string | undefined {
  if (value === "" || value === "<NULL>") return "";
  if (value.startsWith('"') && value.endsWith('"')) return value.slice(1, -1);
  // security prints bytes in hex when a value contains non-ASCII characters or escapes.
  const hex = /^0x((?:[0-9a-f]{2})+)(?: |$)/i.exec(value)?.[1];
  if (hex === undefined) return undefined;
  try {
    return utf8.decode(Buffer.from(hex, "hex"));
  } catch {
    return undefined;
  }
}

function parseEntries(dump: string): ReadonlyArray<Entry> {
  const entries: Entry[] = [];
  let genericPassword = false;
  let service: string | undefined;
  let username: string | undefined;
  for (const line of dump.split("\n")) {
    if (line.startsWith("class:") || line.startsWith("keychain:") || line === "data:") {
      genericPassword = line === 'class: "genp"';
      service = undefined;
      username = undefined;
    }
    if (!genericPassword) continue;
    const attribute = /^    "(svce|acct)"<blob>=(.*)$/.exec(line);
    if (attribute === null) continue;
    const value = decodeAttribute(attribute[2]!);
    if (attribute[1] === "svce") service = value;
    else username = value;
    if (service?.startsWith(servicePrefix) && username !== undefined) {
      const name = service.slice(servicePrefix.length);
      if (name !== "") entries.push({ name, username });
      genericPassword = false;
    }
  }
  return entries;
}

function readFailure(cause: unknown): ReadFailure {
  // The native binding wraps OSStatus in its message. Keep only a fixed category.
  const message = cause instanceof Error ? cause.message : "";
  if (
    /-25293\b|-128\b|auth(?:entication|orization) failed|access (?:was )?denied|user cancel/i.test(
      message,
    )
  ) {
    return "keychainDenied";
  }
  if (/-25300\b|no (?:matching )?(?:entry|credential)/i.test(message)) return "missingPassword";
  return "keychainRead";
}

async function readNativePassword(service: string, username: string) {
  const { AsyncEntry } = await import("@napi-rs/keyring");
  return new AsyncEntry(service, username).getPassword();
}

type PasswordReader = (service: string, username: string) => Promise<string | undefined | null>;

const make = Effect.fn("PreviewT3fillKeychain.make")(function* (readPassword: PasswordReader) {
  const platform = yield* HostProcess.Platform;
  const home = yield* HostProcess.HomeDirectory;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const list = Effect.fn("PreviewT3fillKeychain.list")(function* () {
    const keychain = path.join(home, "Library", "Keychains", "login.keychain-db");
    const [code, dump] = yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make("/usr/bin/security", ["dump-keychain", keychain], {
            stdin: "ignore",
            stderr: "ignore",
          }),
        );
        return yield* Effect.all(
          [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout))],
          { concurrency: "unbounded" },
        );
      }),
    ).pipe(
      Effect.timeout("10 seconds"),
      Effect.tapError((cause) =>
        Effect.logDebug("Could not read t3fill login metadata", cause._tag),
      ),
      Effect.mapError(() => new PreviewLoginError({ reason: "t3fillList" })),
    );
    if (code !== 0) return yield* new PreviewLoginError({ reason: "t3fillList" });
    return parseEntries(dump);
  });

  const read = Effect.fn("PreviewT3fillKeychain.read")(function* ({ name, username }: Entry) {
    const password = yield* Effect.tryPromise({
      try: async () => {
        const value = await readPassword(`${servicePrefix}${name}`, username);
        return value ? Redacted.make(value) : undefined;
      },
      catch: readFailure,
    });
    return password ?? (yield* Effect.fail<ReadFailure>("missingPassword"));
  });

  return PreviewT3fillKeychain.of({ available: platform === "darwin", list, read });
});

export const layerWithPasswordReader = (readPassword: PasswordReader) =>
  Layer.effect(PreviewT3fillKeychain, make(readPassword));

export const layer = layerWithPasswordReader(readNativePassword);
