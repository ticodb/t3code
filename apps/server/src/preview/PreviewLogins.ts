import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import {
  normalizePreviewLoginOrigin,
  PreviewFillLoginError,
  PreviewLogin,
  PreviewLoginError,
  suggestT3fillLoginOrigin,
  type PreviewLoginAddInput,
  type PreviewLoginUpdateInput,
  type T3fillLoginImportInput,
  type T3fillLoginImportOutcome,
  type T3fillLoginImportResult,
  type T3fillLoginList,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerConfig from "../config.ts";
import * as PreviewLoginSecrets from "./PreviewLoginSecrets.ts";
import * as PreviewT3fillKeychain from "./PreviewT3fillKeychain.ts";

const SavedLogins = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      login: PreviewLogin,
      secretLocation: PreviewLoginSecrets.LoginSecretLocation,
    }),
  ),
);
type SavedLogin = (typeof SavedLogins.Type)[number];
const decodeLogins = Schema.decodeEffect(SavedLogins);
const encodeLogins = Schema.encodeEffect(SavedLogins);

function hasLogin(logins: ReadonlyArray<PreviewLogin>, origin: string, username: string): boolean {
  return logins.some((login) => login.origin === origin && login.username === username);
}

export function matchesLoginOrigin(login: PreviewLogin, origin: string): boolean {
  if (login.origin === origin) return true;
  if (!login.matchSubdomains) return false;
  const saved = new URL(login.origin);
  const current = URL.parse(origin);
  return (
    current !== null &&
    current.protocol === saved.protocol &&
    current.port === saved.port &&
    current.hostname.endsWith(`.${saved.hostname}`)
  );
}

export class PreviewLogins extends Context.Service<
  PreviewLogins,
  {
    readonly list: Effect.Effect<ReadonlyArray<PreviewLogin>, PreviewLoginError>;
    readonly candidates: (
      origin: string,
    ) => Effect.Effect<
      ReadonlyArray<{ readonly login: PreviewLogin; readonly revision: number }>,
      PreviewLoginError
    >;
    readonly revision: (id: string) => number;
    readonly changes: Stream.Stream<number>;
    readonly add: (input: PreviewLoginAddInput) => Effect.Effect<PreviewLogin, PreviewLoginError>;
    readonly update: (
      input: PreviewLoginUpdateInput,
    ) => Effect.Effect<PreviewLogin, PreviewLoginError>;
    readonly remove: (loginId: string) => Effect.Effect<void, PreviewLoginError>;
    readonly listT3fill: () => Effect.Effect<T3fillLoginList, PreviewLoginError>;
    readonly importT3fill: (
      input: T3fillLoginImportInput,
    ) => Effect.Effect<T3fillLoginImportResult>;
    readonly readForFill: (
      loginId: string,
      origin: string,
      expectedRevision?: number,
    ) => Effect.Effect<
      { readonly login: PreviewLogin; readonly password: Redacted.Redacted<string> },
      PreviewLoginError | PreviewFillLoginError
    >;
    readonly markUsed: (loginId: string) => Effect.Effect<void, PreviewLoginError>;
    /** Server-internal only. The returned credential must stay out of RPCs and agent tools. */
    readonly readPassword: (
      loginId: string,
    ) => Effect.Effect<Redacted.Redacted<string> | undefined, PreviewLoginError>;
  }
>()("t3/preview/PreviewLogins") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const secrets = yield* PreviewLoginSecrets.PreviewLoginSecrets;
  const t3fill = yield* PreviewT3fillKeychain.PreviewT3fillKeychain;
  const storeContext = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const lock = yield* Semaphore.make(1);
  const revisions = new Map<string, number>();
  const changes = yield* SubscriptionRef.make(0);
  const revision = (id: string) => revisions.get(id) ?? 0;
  const invalidate = (id: string) =>
    SubscriptionRef.update(changes, (version) => {
      revisions.set(id, version + 1);
      return version + 1;
    });
  const filePath = path.join(config.stateDir, "preview-logins.json");
  const read = fs.readFileString(filePath).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.succeed("[]"),
    ),
    Effect.flatMap(decodeLogins),
    Effect.tapError((cause) => Effect.logDebug("Could not load saved login metadata", cause._tag)),
    Effect.mapError(() => new PreviewLoginError({ reason: "metadata" })),
  );
  const persist = Effect.fn("PreviewLogins.persist")(
    function* (entries: ReadonlyArray<SavedLogin>) {
      const contents = yield* encodeLogins(entries);
      yield* writeFileStringAtomically({ filePath, contents }).pipe(
        Effect.provideContext(storeContext),
      );
    },
    (effect) =>
      effect.pipe(
        Effect.tapError((cause) =>
          Effect.logDebug("Could not persist saved login metadata", cause._tag),
        ),
        Effect.mapError(() => new PreviewLoginError({ reason: "metadata" })),
      ),
  );

  const normalizeOrigin = (address: string) => {
    const origin = normalizePreviewLoginOrigin(address);
    return origin === null
      ? Effect.fail(new PreviewLoginError({ reason: "invalidOrigin" }))
      : Effect.succeed(origin);
  };

  const list = Effect.fn("PreviewLogins.list")(function* () {
    return (yield* read).map(({ login }) => login);
  }, lock.withPermit);

  const candidates = Effect.fn("PreviewLogins.candidates")(function* (origin: string) {
    return (yield* read)
      .filter(({ login }) => matchesLoginOrigin(login, origin))
      .map(({ login }) => ({ login, revision: revision(login.id) }));
  }, lock.withPermit);

  const saveNewLogin = Effect.fn("PreviewLogins.saveNewLogin")(function* (
    input: PreviewLoginAddInput,
    entries: ReadonlyArray<SavedLogin>,
  ) {
    const id = yield* random.uuidV4();
    const login: PreviewLogin = {
      id,
      origin: input.origin,
      username: input.username,
      ...(input.label === undefined ? {} : { label: input.label }),
      matchSubdomains: input.matchSubdomains,
      createdAt: DateTime.formatIso(yield* DateTime.now),
      lastUsedAt: null,
    };
    const secretLocation = yield* secrets.write(login, input.password);
    yield* persist([...entries, { login, secretLocation }]).pipe(
      Effect.onError(() =>
        secrets.remove(login, secretLocation).pipe(Effect.ignore({ log: true })),
      ),
    );
    return login;
  });

  const add = Effect.fn("PreviewLogins.add")(
    function* (input: PreviewLoginAddInput) {
      const origin = yield* normalizeOrigin(input.origin);
      if (Redacted.value(input.password) === "") {
        return yield* new PreviewLoginError({ reason: "missingPassword" });
      }
      return yield* saveNewLogin({ ...input, origin }, yield* read);
    },
    Effect.uninterruptible,
    lock.withPermit,
  );

  const listT3fill = Effect.fn("PreviewLogins.listT3fill")(function* (): Effect.fn.Return<
    T3fillLoginList,
    PreviewLoginError
  > {
    if (!t3fill.available) return { available: false };
    const entries = yield* t3fill.list();
    const logins = entries.length === 0 ? [] : yield* list();
    return {
      available: true,
      entries: entries.map((entry) => {
        const origin = suggestT3fillLoginOrigin(entry.name);
        return {
          ...entry,
          alreadySaved: origin !== null && hasLogin(logins, origin, entry.username.trim()),
        };
      }),
    };
  });

  const saveImportedLogin = Effect.fn("PreviewLogins.saveImportedLogin")(
    function* (
      input: PreviewLoginAddInput,
    ): Effect.fn.Return<"imported" | "skipped", PreviewLoginError> {
      const entries = yield* read;
      if (
        hasLogin(
          entries.map(({ login }) => login),
          input.origin,
          input.username,
        )
      )
        return "skipped";
      yield* saveNewLogin(input, entries);
      return "imported";
    },
    Effect.uninterruptible,
    lock.withPermit,
  );

  const importT3fillEntry = Effect.fn("PreviewLogins.importT3fillEntry")(
    function* (
      entry: T3fillLoginImportInput["entries"][number],
    ): Effect.fn.Return<T3fillLoginImportOutcome, PreviewLoginError> {
      if (!t3fill.available) return { status: "failed", reason: "unavailable" };
      const origin = normalizePreviewLoginOrigin(entry.origin);
      if (origin === null) return { status: "failed", reason: "invalidOrigin" };
      const username = entry.username.trim();
      if (username === "") return { status: "failed", reason: "invalidUsername" };
      if (hasLogin(yield* list(), origin, username)) return { status: "skipped" };

      const password = yield* t3fill.read(entry).pipe(Effect.result);
      if (Result.isFailure(password)) return { status: "failed", reason: password.failure };

      return {
        status: yield* saveImportedLogin({
          origin,
          username,
          password: password.success,
          matchSubdomains: false,
        }),
      };
    },
    Effect.orElseSucceed(() => ({ status: "failed", reason: "saveFailed" }) as const),
  );

  const importT3fill = Effect.fn("PreviewLogins.importT3fill")(function* (
    input: T3fillLoginImportInput,
  ) {
    return yield* Effect.forEach(input.entries, importT3fillEntry);
  });

  const update = Effect.fn("PreviewLogins.update")(
    function* (input: PreviewLoginUpdateInput) {
      const entries = yield* read;
      const current = entries.find(({ login }) => login.id === input.id);
      if (!current) return yield* new PreviewLoginError({ reason: "notFound" });
      const { label: oldLabel, ...previous } = current.login;
      const label = input.label === undefined ? oldLabel : input.label;
      const login: PreviewLogin = {
        ...previous,
        origin: input.origin === undefined ? previous.origin : yield* normalizeOrigin(input.origin),
        username: input.username ?? previous.username,
        ...(label == null ? {} : { label }),
        matchSubdomains: input.matchSubdomains ?? previous.matchSubdomains,
      };
      if (input.password !== undefined && Redacted.value(input.password) === "") {
        return yield* new PreviewLoginError({ reason: "missingPassword" });
      }
      const saveUpdated = (secretLocation: SavedLogin["secretLocation"]) =>
        persist(entries.map((entry) => (entry === current ? { login, secretLocation } : entry)));

      if (current.secretLocation === "keychain" && login.origin !== previous.origin) {
        const password = input.password ?? (yield* secrets.read(previous, "keychain"));
        if (password === undefined)
          return yield* new PreviewLoginError({ reason: "missingPassword" });
        const secretLocation = yield* secrets.write(login, password);
        yield* saveUpdated(secretLocation).pipe(
          Effect.onError(() =>
            secrets.remove(login, secretLocation).pipe(Effect.ignore({ log: true })),
          ),
        );
        yield* secrets
          .remove(previous, "keychain")
          .pipe(
            Effect.onError(() =>
              persist(entries).pipe(
                Effect.andThen(secrets.remove(login, secretLocation)),
                Effect.ignore({ log: true }),
              ),
            ),
          );
      } else {
        yield* saveUpdated(current.secretLocation);
        if (input.password !== undefined) {
          yield* secrets
            .write(login, input.password, current.secretLocation)
            .pipe(Effect.onError(() => persist(entries).pipe(Effect.ignore({ log: true }))));
        }
      }
      yield* invalidate(input.id);
      return login;
    },
    Effect.uninterruptible,
    lock.withPermit,
  );

  const remove = Effect.fn("PreviewLogins.remove")(
    function* (loginId: string) {
      const entries = yield* read;
      const current = entries.find(({ login }) => login.id === loginId);
      if (!current) return;
      const { login, secretLocation } = current;
      const password = yield* secrets.read(login, secretLocation);
      yield* secrets.remove(login, secretLocation);
      yield* persist(entries.filter((entry) => entry !== current)).pipe(
        Effect.onError(() =>
          password === undefined
            ? Effect.void
            : secrets.write(login, password, secretLocation).pipe(Effect.ignore({ log: true })),
        ),
      );
      yield* invalidate(loginId);
    },
    Effect.uninterruptible,
    lock.withPermit,
  );

  const readPassword = Effect.fn("PreviewLogins.readPassword")(function* (loginId: string) {
    const current = (yield* read).find(({ login }) => login.id === loginId);
    return current === undefined
      ? undefined
      : yield* secrets.read(current.login, current.secretLocation);
  }, lock.withPermit);

  const readForFill = Effect.fn("PreviewLogins.readForFill")(function* (
    loginId: string,
    origin: string,
    expectedRevision?: number,
  ) {
    if (expectedRevision !== undefined && revision(loginId) !== expectedRevision)
      return yield* new PreviewFillLoginError({ reason: "approvalExpired" });
    const current = (yield* read).find(({ login }) => login.id === loginId);
    if (!current) return yield* new PreviewLoginError({ reason: "notFound" });
    if (!matchesLoginOrigin(current.login, origin))
      return yield* new PreviewFillLoginError({
        reason: "originMismatch",
        origin: current.login.origin,
      });
    const password = yield* secrets.read(current.login, current.secretLocation);
    if (password === undefined) return yield* new PreviewLoginError({ reason: "missingPassword" });
    return { login: current.login, password };
  }, lock.withPermit);

  const markUsed = Effect.fn("PreviewLogins.markUsed")(function* (loginId: string) {
    const entries = yield* read;
    if (!entries.some(({ login }) => login.id === loginId)) return;
    const lastUsedAt = DateTime.formatIso(yield* DateTime.now);
    yield* persist(
      entries.map((entry) =>
        entry.login.id === loginId ? { ...entry, login: { ...entry.login, lastUsedAt } } : entry,
      ),
    );
  }, lock.withPermit);

  return PreviewLogins.of({
    list: list(),
    candidates,
    revision,
    changes: SubscriptionRef.changes(changes),
    add,
    update,
    remove,
    listT3fill,
    importT3fill,
    readPassword,
    readForFill,
    markUsed,
  });
});

export const layer = Layer.effect(PreviewLogins, make);
