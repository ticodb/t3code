import { PreviewLoginError, type PreviewLogin } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";

export const LoginSecretLocation = Schema.Literals(["keychain", "server"]);
type LoginSecretLocation = typeof LoginSecretLocation.Type;
type LoginKey = Pick<PreviewLogin, "id" | "origin">;

export class PreviewLoginSecrets extends Context.Service<
  PreviewLoginSecrets,
  {
    readonly read: (
      login: LoginKey,
      location: LoginSecretLocation,
    ) => Effect.Effect<Redacted.Redacted<string> | undefined, PreviewLoginError>;
    readonly write: (
      login: LoginKey,
      password: Redacted.Redacted<string>,
      location?: LoginSecretLocation,
    ) => Effect.Effect<LoginSecretLocation, PreviewLoginError>;
    readonly remove: (
      login: LoginKey,
      location: LoginSecretLocation,
    ) => Effect.Effect<void, PreviewLoginError>;
  }
>()("t3/preview/PreviewLoginSecrets") {}

type KeychainFailure = "unavailable" | "missing" | "failed";

function classifyKeychainFailure(cause: unknown): KeychainFailure {
  const message = cause instanceof Error ? cause.message : "";
  if (
    /(?:-25291|-25294|-25307)\b|not available|unavailable|no (?:such|default) keychain|keychain could not be found/i.test(
      message,
    )
  ) {
    return "unavailable";
  }
  if (/-25300\b|no (?:matching )?entry|no matching credential|could not be found/i.test(message)) {
    return "missing";
  }
  return "failed";
}

const secretName = ({ id }: LoginKey) => `preview-login-${id}`;
const secretError = () => new PreviewLoginError({ reason: "secret" });

const make = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  const store = yield* ServerSecretStore.ServerSecretStore;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const keyring = Effect.tryPromise({
    try: () => import("@napi-rs/keyring"),
    catch: (): KeychainFailure => "unavailable",
  });

  const useKeychain = Effect.fn("PreviewLoginSecrets.useKeychain")(function* <A>(
    login: LoginKey,
    operation: (entry: import("@napi-rs/keyring").AsyncEntry) => Promise<A>,
  ) {
    if (platform !== "darwin") return yield* Effect.fail<KeychainFailure>("unavailable");
    const { AsyncEntry } = yield* keyring;
    return yield* Effect.tryPromise({
      try: () => operation(new AsyncEntry(`t3:login:${login.origin}`, login.id)),
      catch: classifyKeychainFailure,
    });
  });

  const read = Effect.fn("PreviewLoginSecrets.read")(function* (
    login: LoginKey,
    location: LoginSecretLocation,
  ) {
    const value =
      location === "keychain"
        ? yield* useKeychain(login, (entry) => entry.getPassword()).pipe(
            Effect.catch((failure) =>
              failure === "missing" ? Effect.undefined : Effect.fail(secretError()),
            ),
          )
        : yield* store
            .get(secretName(login))
            .pipe(
              Effect.map(
                Option.match({ onNone: () => undefined, onSome: (bytes) => decoder.decode(bytes) }),
              ),
              Effect.mapError(secretError),
            );
    return value === undefined ? undefined : Redacted.make(value);
  });

  const write = Effect.fn("PreviewLoginSecrets.write")(function* (
    login: LoginKey,
    password: Redacted.Redacted<string>,
    location?: LoginSecretLocation,
  ): Effect.fn.Return<LoginSecretLocation, PreviewLoginError> {
    if (location !== "server" && platform === "darwin") {
      const written = yield* useKeychain(login, (entry) =>
        entry.setPassword(Redacted.value(password)),
      ).pipe(
        Effect.as(true),
        Effect.catch((failure) =>
          failure === "unavailable" && location === undefined
            ? Effect.succeed(false)
            : Effect.fail(secretError()),
        ),
      );
      if (written) return "keychain";
    } else if (location === "keychain") {
      return yield* secretError();
    }
    yield* store
      .set(secretName(login), encoder.encode(Redacted.value(password)))
      .pipe(Effect.mapError(secretError));
    return "server";
  });

  const remove = Effect.fn("PreviewLoginSecrets.remove")(function* (
    login: LoginKey,
    location: LoginSecretLocation,
  ) {
    if (location === "server") {
      return yield* store.remove(secretName(login)).pipe(Effect.mapError(secretError));
    }
    yield* useKeychain(login, (entry) => entry.deleteCredential()).pipe(
      Effect.catch((failure) => (failure === "missing" ? Effect.void : Effect.fail(secretError()))),
    );
  });

  return PreviewLoginSecrets.of({ read, write, remove });
});

export const layer = Layer.effect(PreviewLoginSecrets, make);
