import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";

export const make = Effect.fn("BrwsrrrPairing.make")(function* (override: string | undefined) {
  const store = yield* ServerSecretStore.ServerSecretStore;
  // Isolated test worlds have independent grants, including when they use the same T3 data directory.
  const digest = yield* Digest.Digest;
  const name = override
    ? `brwsrrr-pairing-dev-${Buffer.from(yield* digest.digest(Digest.sha256, new TextEncoder().encode(override)).pipe(Effect.orDie)).toString("hex")}`
    : "brwsrrr-pairing";
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  return {
    read: store
      .get(name)
      .pipe(Effect.map(Option.map((bytes) => Redacted.make(decoder.decode(bytes))))),
    save: (token: string) => store.set(name, encoder.encode(token)),
    clear: store.remove(name),
    blocked: store.get(name + "-blocked").pipe(
      Effect.map(
        Option.match({
          onNone: () => undefined,
          onSome: (bytes) => {
            const value = decoder.decode(bytes);
            return value === "declined" || value === "forgotten" ? value : undefined;
          },
        }),
      ),
    ),
    block: (reason: "declined" | "forgotten") =>
      store.set(name + "-blocked", encoder.encode(reason)),
    unblock: store.remove(name + "-blocked"),
  };
});
