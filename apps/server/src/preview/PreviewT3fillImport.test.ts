import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { PreviewLoginError } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Redacted from "effect/Redacted";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { vi } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as PreviewLogins from "./PreviewLogins.ts";
import * as PreviewLoginSecrets from "./PreviewLoginSecrets.ts";
import * as PreviewT3fillKeychain from "./PreviewT3fillKeychain.ts";

const readKeychain = vi.hoisted(() => vi.fn<(service: string, account: string) => string>());
vi.mock("@napi-rs/keyring", () => ({
  AsyncEntry: class {
    readonly service: string;
    readonly account: string;

    constructor(service: string, account: string) {
      this.service = service;
      this.account = account;
    }

    async getPassword() {
      return readKeychain(this.service, this.account);
    }
  },
}));

const fixturePassword = "t3fill-fixture-password";
const app = { name: "app.example.com", username: "dev", origin: "https://app.example.com" };
const studio = {
  name: "studio",
  username: " dev ",
  origin: " HTTPS://STUDIO.Example.com:443/sign-in ",
};
const dump = `keychain: "/fixture/Library/Keychains/login.keychain-db"
version: 512
class: "genp"
attributes:
    "acct"<blob>="dev"
    "svce"<blob>="t3fill:app.example.com"
class: "genp"
attributes:
    "svce"<blob>="t3fill:studio"
    "acct"<blob>=" dev "
class: "genp"
attributes:
    "acct"<blob>=0x6A6F73C3A9  "jos\\303\\251"
    "svce"<blob>=0x743366696C6C3A636166C3A9  "t3fill:caf\\303\\251"
class: "genp"
attributes:
    "acct"<blob>="reviewer"
    "svce"<blob>="different-service"
class: "genp"
attributes:
    "svce"<blob>="t3fill:incomplete"
class: "inet"
attributes:
    "acct"<blob>="reviewer"
    "svce"<blob>="t3fill:wrong-class"
class: "genp"
attributes:
    "labl"<blob>="t3fill not-a-service"
    "acct"<blob>="reviewer"
    "svce"<blob>="other-service"
    "gena"<blob>="${fixturePassword}"
`;

function fixture(platform: NodeJS.Platform, exitCode = 0) {
  const commands: Array<ReadonlyArray<string>> = [];
  const messages: unknown[] = [];
  const passwords = new Map<string, Redacted.Redacted<string>>();
  const spawner = ChildProcessSpawner.make((command) =>
    Effect.sync(() => {
      if (!ChildProcess.isStandardCommand(command)) throw new Error("Expected a single command");
      commands.push([String(command.command), ...command.args.map(String)]);
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(exitCode)),
        exitStatus: Effect.succeed({
          _tag: "Exited",
          code: ChildProcessSpawner.ExitCode(exitCode),
        }),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: Stream.make(new TextEncoder().encode(dump)),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );
  const keychain = PreviewT3fillKeychain.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Layer.succeed(HostProcess.Platform, platform),
        Layer.succeed(HostProcess.HomeDirectory, "/fixture"),
      ),
    ),
  );
  const secrets = Layer.succeed(PreviewLoginSecrets.PreviewLoginSecrets, {
    read: ({ id }) => Effect.sync(() => passwords.get(id)),
    write: ({ id }, password) =>
      Effect.sync(() => passwords.set(id, password)).pipe(Effect.as("keychain")),
    remove: ({ id }) => Effect.sync(() => void passwords.delete(id)),
  });
  const layer = PreviewLogins.layer.pipe(
    Layer.provide(Layer.merge(keychain, secrets)),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-preview-t3fill-test-" })),
    Layer.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
  );
  const logger = Logger.layer([Logger.make(({ message }) => messages.push(message))], {
    mergeWithExisting: false,
  });
  return { commands, messages, layer: Layer.merge(layer, logger) };
}

it.effect(
  "lists only t3fill generic-password metadata and marks the matching origin and username",
  () => {
    const { commands, layer, messages } = fixture("darwin");
    return Effect.gen(function* () {
      readKeychain.mockReset();
      const logins = yield* PreviewLogins.PreviewLogins;
      yield* logins.add({ ...app, matchSubdomains: false, password: Redacted.make("existing") });
      yield* logins.add({
        origin: "http://studio",
        username: "dev",
        matchSubdomains: true,
        password: Redacted.make("other"),
      });
      const listed = yield* logins.listT3fill();
      expect(listed).toEqual({
        available: true,
        entries: [
          { name: app.name, username: app.username, alreadySaved: true },
          { name: studio.name, username: studio.username, alreadySaved: false },
          { name: "café", username: "josé", alreadySaved: false },
        ],
      });
      expect(commands).toEqual([
        ["/usr/bin/security", "dump-keychain", "/fixture/Library/Keychains/login.keychain-db"],
      ]);
      expect(readKeychain).not.toHaveBeenCalled();
      expect(JSON.stringify({ listed, messages })).not.toContain(fixturePassword);
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "imports valid selections and reports skips, invalid sites, and sanitized keychain failures",
  () => {
    const { layer, messages } = fixture("darwin");
    return Effect.gen(function* () {
      readKeychain.mockReset().mockImplementation((service) => {
        if (service === "t3fill:denied") throw new Error(`user canceled (-128) ${fixturePassword}`);
        if (service === "t3fill:error") throw new Error(`native failure ${fixturePassword}`);
        return fixturePassword;
      });
      const logins = yield* PreviewLogins.PreviewLogins;
      yield* logins.add({ ...app, matchSubdomains: false, password: Redacted.make("existing") });
      const results = yield* logins.importT3fill({
        entries: [
          studio,
          studio,
          app,
          { ...app, name: "invalid", origin: "ftp://app.example.com" },
          { ...app, name: "denied", origin: "https://denied.example.com" },
          { ...app, name: "error", origin: "https://error.example.com" },
        ],
      });
      expect(results).toEqual([
        { status: "imported" },
        { status: "skipped" },
        { status: "skipped" },
        { status: "failed", reason: "invalidOrigin" },
        { status: "failed", reason: "keychainDenied" },
        { status: "failed", reason: "keychainRead" },
      ]);
      expect(readKeychain.mock.calls).toEqual([
        ["t3fill:studio", " dev "],
        ["t3fill:denied", "dev"],
        ["t3fill:error", "dev"],
      ]);
      const saved = yield* logins.list;
      expect(saved).toHaveLength(2);
      expect(saved[1]).toMatchObject({
        origin: "https://studio.example.com",
        username: "dev",
        matchSubdomains: false,
      });
      const savedPassword = yield* logins.readPassword(saved[1]!.id);
      expect(savedPassword && Redacted.value(savedPassword)).toBe(fixturePassword);
      expect(JSON.stringify({ results, saved, messages })).not.toContain(fixturePassword);
    }).pipe(Effect.provide(layer));
  },
);

it.effect("keeps the dump out of listing errors", () => {
  const { layer, messages } = fixture("darwin", 1);
  return Effect.gen(function* () {
    const logins = yield* PreviewLogins.PreviewLogins;
    const error = yield* logins.listT3fill().pipe(Effect.flip);
    expect(error).toEqual(new PreviewLoginError({ reason: "t3fillList" }));
    expect(JSON.stringify({ error, message: error.message, messages })).not.toContain(
      fixturePassword,
    );
  }).pipe(Effect.provide(layer));
});

it.effect("returns unavailable on non-macOS without running security or reading a password", () => {
  const { commands, layer } = fixture("linux");
  return Effect.gen(function* () {
    readKeychain.mockReset();
    const logins = yield* PreviewLogins.PreviewLogins;
    expect(yield* logins.listT3fill()).toEqual({ available: false });
    expect(yield* logins.importT3fill({ entries: [app] })).toEqual([
      { status: "failed", reason: "unavailable" },
    ]);
    expect(commands).toEqual([]);
    expect(readKeychain).not.toHaveBeenCalled();
  }).pipe(Effect.provide(layer));
});
