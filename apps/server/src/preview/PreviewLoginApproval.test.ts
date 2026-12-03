import { it } from "@effect/vitest";
import {
  NodeId,
  PreviewFillLoginError,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2InternalCommand,
  type OrchestrationV2StoredEvent,
  type PreviewAgentLoginChoice,
  type PreviewLogin,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Log from "effect/Logger";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import { NodeCrypto } from "@effect/platform-node";
import { expect } from "vite-plus/test";

import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { PreviewLoginApproval, layer } from "./PreviewLoginApproval.ts";
import { PreviewLogins } from "./PreviewLogins.ts";
import { ServerBrowser } from "./ServerBrowser.ts";

const threadId = ThreadId.make("thread-login");
const otherThread = ThreadId.make("thread-other");
const providerInstanceId = ProviderInstanceId.make("provider-login");
const runId = RunId.make("run-login");
const rootNodeId = NodeId.make("node-login");
const tabId = "tab-login";
const origin = "https://app.example.test";
const otherOrigin = "https://accounts.app.example.test";
const secret = "test-only-password-that-must-stay-in-the-browser";
const alice = "11111111-1111-4111-a111-111111111111";
const bob = "22222222-2222-4222-a222-222222222222";

type RecordLogin = Extract<OrchestrationV2InternalCommand, { type: "preview_login.record" }>;

const fixture = Effect.fnUntraced(function* (pauseFill = false) {
  const logEntries: string[] = [];
  const records = yield* Queue.unbounded<RecordLogin>();
  const stops = yield* PubSub.unbounded<OrchestrationV2StoredEvent>({ replay: 1 });
  const lifecycle = yield* PubSub.unbounded<OrchestrationV2DomainEvent>({ replay: 1 });
  const revisions = yield* SubscriptionRef.make(0);
  const started = yield* Deferred.make<void>();
  const filling = yield* Deferred.make<void>();
  const resume = yield* Deferred.make<void>();
  const fills: string[] = [];
  const revision = () => SubscriptionRef.getUnsafe(revisions);
  let tabOrigin = origin;
  let logins: PreviewLogin[] = [
    {
      id: alice,
      origin,
      username: "alice",
      matchSubdomains: true,
      createdAt: "2026-01-01T00:00:00.000Z",
      lastUsedAt: null,
    },
  ];
  const browser = Layer.mock(ServerBrowser)({
    loginOrigin: () => Effect.sync(() => tabOrigin),
    fillLogin: (input, logins, approval) =>
      Effect.gen(function* () {
        yield* Deferred.succeed(filling, undefined);
        if (pauseFill) yield* Deferred.await(resume);
        if (approval === undefined || !approval.isValid())
          return yield* new PreviewFillLoginError({ reason: "approvalExpired" });
        if (tabOrigin !== approval.origin)
          return yield* new PreviewFillLoginError({
            reason: "originMismatch",
            origin: approval.origin,
          });
        const saved = yield* logins.readForFill(input.loginId, tabOrigin, approval.revision);
        expect(Redacted.value(saved.password)).toBe(secret);
        fills.push(saved.login.username);
        return { submitted: true, privateDiagnostic: Redacted.value(saved.password) };
      }),
  });
  const storage = Layer.mock(PreviewLogins)({
    candidates: () => Effect.sync(() => logins.map((login) => ({ login, revision: revision() }))),
    revision,
    changes: SubscriptionRef.changes(revisions),
    readForFill: (id, _origin, expectedRevision) =>
      Effect.sync(() => {
        expect(expectedRevision).toBe(revision());
        return { login: logins.find((login) => login.id === id)!, password: Redacted.make(secret) };
      }),
  });
  const run = { id: runId, providerInstanceId, rootNodeId, ordinal: 1, status: "running" as const };
  const threads = Layer.mock(ThreadManagementService)({
    getThreadEventSequence: () => Effect.succeed(1),
    getThreadRecords: (() =>
      Effect.succeed({
        thread: { archivedAt: null, deletedAt: null },
        runs: [run],
        turnItems: [],
      })) as ThreadManagementService["Service"]["getThreadRecords"],
    dispatch: ((command: RecordLogin) =>
      Queue.offer(records, command)) as unknown as ThreadManagementService["Service"]["dispatch"],
    streamStoredEventsFrom: () =>
      Stream.fromPubSub(stops).pipe(Stream.onStart(Deferred.succeed(started, undefined))),
    streamDomainEvents: Stream.fromPubSub(lifecycle),
  });
  const context = yield* Layer.build(
    layer.pipe(Layer.provide(Layer.mergeAll(browser, storage, threads, NodeCrypto.layer))),
  );
  const resolved = Context.get(context, PreviewLoginApproval);
  const input = { threadId, providerInstanceId, tabId };
  const ask = Effect.fnUntraced(function* (username?: string) {
    const running = yield* resolved.requestFill({ ...input, username }).pipe(
      Effect.provide(
        Log.layer([
          Log.make(({ message }) => {
            logEntries.push(JSON.stringify(message));
          }),
        ]),
      ),
      Effect.forkScoped,
    );
    const card = yield* Queue.take(records);
    expect(card.login.outcome).toBe("pending");
    const answer = (decision: PreviewAgentLoginChoice, loginId?: string, target = threadId) =>
      resolved.answerFromClient({
        threadId: target,
        requestId: card.turnItemId,
        decision,
        ...(loginId === undefined ? {} : { loginId }),
      });
    const finish = Effect.gen(function* () {
      const result = yield* Fiber.join(running);
      const outcome = yield* Queue.take(records);
      expect(outcome.turnItemId).toBe(card.turnItemId);
      return { result, outcome };
    });
    return { card, answer, finish };
  });
  return {
    service: resolved,
    input,
    fills,
    records,
    ask,
    logEntries,
    clearLogins: () => {
      logins = [];
    },
    addBob: () => {
      logins.push({ ...logins[0]!, id: bob, username: "bob" });
    },
    navigateDuringFill: Deferred.await(filling).pipe(
      Effect.andThen(
        Effect.sync(() => {
          tabOrigin = otherOrigin;
        }),
      ),
      Effect.andThen(Deferred.succeed(resume, undefined)),
    ),
    edit: SubscriptionRef.update(revisions, (revision) => revision + 1),
    closeThread: (type: "thread.archived" | "thread.deleted") =>
      PubSub.publish(lifecycle, {
        type,
        threadId,
      } as OrchestrationV2DomainEvent),
    stop: Deferred.await(started).pipe(
      Effect.andThen(
        PubSub.publish(stops, {
          event: { type: "run.updated", payload: { ...run, status: "interrupted" } },
        } as OrchestrationV2StoredEvent),
      ),
    ),
  };
});

it.effect(
  "waits for a client approval each time and keeps the password out of card events, results and logs",
  () =>
    Effect.gen(function* () {
      const h = yield* fixture();
      const first = yield* h.ask();
      expect(h.fills).toEqual([]);
      expect(yield* first.answer("once", alice, otherThread)).toBe(false);
      expect(yield* first.answer("once", alice)).toBe(true);
      expect(yield* first.answer("thread", alice)).toBe(false);
      const { result, outcome } = yield* first.finish;
      expect(result).toEqual({
        filled: true,
        submitted: true,
        origin,
        username: "alice",
        nextStep: "Check whether the site signed in.",
      });
      expect(JSON.stringify([first.card, result, outcome, h.logEntries])).not.toContain(secret);
      const second = yield* h.ask();
      yield* second.answer("deny");
      expect((yield* second.finish).result.filled).toBe(false);
      expect(h.fills).toEqual(["alice"]);
    }),
);

it.effect.each(["revoke", "edit", "archive", "delete"] as const)(
  "skips repeat cards until %s clears the grant",
  (clear) =>
    Effect.gen(function* () {
      const h = yield* fixture();
      const first = yield* h.ask();
      expect(yield* first.answer("thread", alice)).toBe(true);
      yield* first.finish;
      expect(yield* h.service.changes(threadId).pipe(Stream.runHead)).toMatchObject({
        value: { pending: [], grants: [first.card.turnItemId] },
      });
      const second = yield* h.service.requestFill(h.input);
      expect(second.filled).toBe(true);
      expect((yield* Queue.take(h.records)).login.outcome).toBe("filled");
      if (clear === "revoke") {
        expect(
          yield* h.service.revokeFromClient({ threadId, requestId: first.card.turnItemId }),
        ).toBe(true);
      } else if (clear === "edit") {
        yield* h.edit;
      } else {
        yield* h.closeThread(clear === "archive" ? "thread.archived" : "thread.deleted");
      }
      yield* h.service.changes(threadId).pipe(
        Stream.filter(({ grants }) => grants.length === 0),
        Stream.runHead,
      );
      const third = yield* h.ask();
      expect(yield* third.answer("deny")).toBe(true);
      expect((yield* third.finish).result.nextStep).toMatch(/not approved.*Don't fill/);
      expect(h.fills).toEqual(["alice", "alice"]);
    }),
);

it.effect.each(["timeout", "stop", "navigate"] as const)("does not fill after %s", (action) =>
  Effect.gen(function* () {
    const h = yield* fixture(action === "navigate");
    const first = yield* h.ask();
    if (action === "timeout") yield* TestClock.adjust("5 minutes");
    if (action === "stop") yield* h.stop;
    if (action === "navigate") {
      yield* first.answer("once", alice);
      yield* h.navigateDuringFill;
    }
    const { result } = yield* first.finish;
    expect(result.filled).toBe(false);
    expect(result.nextStep).toMatch(action === "navigate" ? /tab moved/ : /not approved/);
    expect(h.fills).toEqual([]);
    expect(yield* first.answer("once", alice)).toBe(false);
  }),
);

it.effect("asks only when saved logins match and validates account selection", () =>
  Effect.gen(function* () {
    const h = yield* fixture();
    const missing = yield* h.service
      .requestFill({ ...h.input, username: "charlie" })
      .pipe(Effect.flip);
    expect(missing.message).toContain("Settings → Browser → Logins");
    expect(yield* Queue.size(h.records)).toBe(0);
    h.addBob();
    const named = yield* h.ask("bob");
    expect(named.card.login.logins.map(({ id }) => id)).toEqual([bob]);
    expect(yield* named.answer("once", alice)).toBe(false);
    expect(yield* named.answer("once", bob)).toBe(true);
    yield* named.finish;
    const choose = yield* h.ask();
    expect(choose.card.login.logins.map(({ id }) => id)).toEqual([alice, bob]);
    expect(yield* choose.answer("once")).toBe(false);
    expect(yield* choose.answer("once", alice)).toBe(true);
    yield* choose.finish;
    h.clearLogins();
    expect((yield* h.service.requestFill(h.input).pipe(Effect.flip)).message).toContain(
      "No saved login matches",
    );
    expect(yield* Queue.size(h.records)).toBe(0);
    expect(h.fills).toEqual(["bob", "alice"]);
  }),
);
