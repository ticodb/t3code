import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { PreviewLoginAddInput, PreviewLoginError } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import * as PreviewLogins from "./PreviewLogins.ts";
import * as PreviewLoginSecrets from "./PreviewLoginSecrets.ts";
import * as PreviewT3fillKeychain from "./PreviewT3fillKeychain.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";

const layerDependencies = Layer.merge(
  ServerConfig.layerTest(process.cwd(), { prefix: "t3-preview-logins-test-" }),
  PreviewT3fillKeychain.layer.pipe(Layer.provide(Layer.succeed(HostProcess.Platform, "linux"))),
).pipe(Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)));
const decodeAddInput = Schema.decodeUnknownEffect(PreviewLoginAddInput);

const input = {
  origin: " HTTPS://APP.Example.com:443/sign-in?next=/ ",
  username: "developer",
  password: Redacted.make("fixture-password"),
  label: "Preview",
  matchSubdomains: false,
};

it.effect("persists metadata and manages passwords separately across edits and deletion", () =>
  Effect.gen(function* () {
    const passwords = new Map<string, Redacted.Redacted<string>>();
    const rejectedPassword = Redacted.make("rejected-replacement-password");
    const secretKey = ({ id, origin }: { readonly id: string; readonly origin: string }) =>
      JSON.stringify([id, origin]);
    const secretLayer = Layer.succeed(PreviewLoginSecrets.PreviewLoginSecrets, {
      read: (login) => Effect.sync(() => passwords.get(secretKey(login))),
      write: (login, password) =>
        password === rejectedPassword
          ? Effect.fail(new PreviewLoginError({ reason: "secret" }))
          : Effect.sync(() => passwords.set(secretKey(login), password)).pipe(
              Effect.as("keychain"),
            ),
      remove: (login) =>
        Effect.sync(() => {
          passwords.delete(secretKey(login));
        }),
    });
    const layer = PreviewLogins.layer.pipe(Layer.provide(secretLayer));
    const added = yield* Effect.gen(function* () {
      const service = yield* PreviewLogins.PreviewLogins;
      assert.deepEqual(yield* service.list, []);
      return yield* service.add(input);
    }).pipe(Effect.provide(layer));
    assert.equal(added.origin, "https://app.example.com");

    yield* Effect.gen(function* () {
      const service = yield* PreviewLogins.PreviewLogins;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const persisted = yield* fs.readFileString(path.join(stateDir, "preview-logins.json"));
      assert.notInclude(persisted, "fixture-password");
      assert.notInclude(persisted, '"password"');
      assert.deepEqual(yield* service.list, [added]);

      const edited = yield* service.update({
        id: added.id,
        origin: "http://STAGING.example.com:80/",
        username: "staging",
        label: null,
        matchSubdomains: true,
      });
      assert.deepEqual(edited, {
        id: added.id,
        origin: "http://staging.example.com",
        username: "staging",
        matchSubdomains: true,
        createdAt: added.createdAt,
        lastUsedAt: null,
      });
      assert.isFalse(passwords.has(secretKey(added)));
      assert.strictEqual(yield* service.readPassword(added.id), input.password);

      const failure = yield* service
        .update({
          id: added.id,
          label: "Will not be saved",
          password: rejectedPassword,
        })
        .pipe(Effect.flip);
      assert.equal(failure.reason, "secret");
      assert.deepEqual(yield* service.list, [edited]);
      assert.strictEqual(yield* service.readPassword(added.id), input.password);

      const replacement = Redacted.make("replacement-password");
      yield* service.update({ id: added.id, password: replacement });
      assert.deepEqual(yield* service.list, [edited]);
      assert.strictEqual(yield* service.readPassword(added.id), replacement);
      yield* service.remove(added.id);
      yield* service.remove(added.id);
      assert.deepEqual(yield* service.list, []);
      assert.isUndefined(yield* service.readPassword(added.id));
      assert.equal(passwords.size, 0);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(layerDependencies)),
);

it.effect("keeps malformed password values out of RPC schema error messages", () =>
  Effect.gen(function* () {
    const error = yield* decodeAddInput({
      ...input,
      password: ["fixture-password"],
    }).pipe(Effect.flip);
    assert.include(error.message, "Expected a password string.");
    assert.notInclude(error.message, "fixture-password");
  }),
);

it.effect("rejects invalid HTTP and HTTPS addresses", () =>
  Effect.gen(function* () {
    const service = yield* PreviewLogins.PreviewLogins;
    for (const origin of [
      "app.example.com",
      "ftp://app.example.com",
      "https://user:secret@app.example.com",
    ]) {
      const error = yield* service.add({ ...input, origin }).pipe(Effect.flip);
      assert.instanceOf(error, PreviewLoginError);
      assert.equal(error.reason, "invalidOrigin");
    }
  }).pipe(
    Effect.provide(
      PreviewLogins.layer.pipe(
        Layer.provide(
          PreviewLoginSecrets.layer.pipe(
            Layer.provide(ServerSecretStore.layer),
            Layer.provide(Layer.succeed(HostProcess.Platform, "linux")),
          ),
        ),
        Layer.provide(layerDependencies),
      ),
    ),
  ),
);

it("matches subdomains only when allowed, on the saved scheme and port", () => {
  const login = {
    id: "7f8b20bd-4e7f-4c15-b5b8-c0a59e028b6c",
    origin: "https://example.com:8443",
    username: "developer",
    createdAt: "2026-11-14T00:00:00.000Z",
    lastUsedAt: null,
  };
  assert.isFalse(
    PreviewLogins.matchesLoginOrigin(
      { ...login, matchSubdomains: false },
      "https://app.example.com:8443",
    ),
  );
  const withSubdomains = { ...login, matchSubdomains: true };
  assert.isTrue(PreviewLogins.matchesLoginOrigin(withSubdomains, "https://app.example.com:8443"));
  for (const origin of [
    "http://app.example.com:8443",
    "https://app.example.com",
    "https://notexample.com:8443",
  ]) {
    assert.isFalse(PreviewLogins.matchesLoginOrigin(withSubdomains, origin));
  }
});
