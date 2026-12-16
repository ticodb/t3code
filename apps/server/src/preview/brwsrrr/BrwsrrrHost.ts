import {
  BRWSRRR_AUTOMATION_CLIENT_ID,
  BRWSRRR_TAB_PREFIX,
  EventId,
  PreviewAutomationBrwsrrrError,
  ThreadId,
  TurnItemId,
  type BrwsrrrStatus,
  type BrwsrrrDisplay,
  type BrwsrrrFrontInput,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadProjection,
  type PreviewAutomationRequest,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as PreviewAutomationBroker from "../../mcp/PreviewAutomationBroker.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../../serverSettings.ts";
import type { ServerBrowserTabNotFoundError, ServerBrowserViewer } from "../ServerBrowser.ts";
import * as Launcher from "./BrwsrrrLauncher.ts";
import * as Mirror from "./BrwsrrrMirror.ts";
import * as Operations from "./BrwsrrrOperations.ts";
import * as Pairing from "./BrwsrrrPairing.ts";
import * as Socket from "./BrwsrrrSocket.ts";
import packageJson from "../../../package.json" with { type: "json" };

type Unavailable = "notMac" | "missing" | "declined" | "unanswered" | "switchOff" | "forgotten";
const reasons: Record<Unavailable, string> = {
  notMac: "this server isn't on a Mac",
  missing: "brwsrrr isn't installed on this Mac",
  declined: "brwsrrr wasn't allowed",
  unanswered: "brwsrrr didn't answer",
  switchOff: "coding agents are switched off in brwsrrr",
  forgotten: "brwsrrr pairing was removed",
};

type Event = Parameters<Parameters<typeof Socket.connect>[1]>[0];

export class BrwsrrrHost extends Context.Service<
  BrwsrrrHost,
  {
    readonly status: Effect.Effect<BrwsrrrStatus>;
    readonly changes: Stream.Stream<BrwsrrrStatus>;
    readonly pair: Effect.Effect<void, PreviewAutomationBrwsrrrError>;
    readonly forget: Effect.Effect<void, PreviewAutomationBrwsrrrError>;
    readonly attachViewer: (input: {
      readonly threadId: string;
      readonly tabId: string;
    }) => Effect.Effect<ServerBrowserViewer, ServerBrowserTabNotFoundError, Scope.Scope>;
    readonly front: (
      input: BrwsrrrFrontInput,
    ) => Effect.Effect<BrwsrrrDisplay, PreviewAutomationBrwsrrrError>;
    readonly stop: (input: {
      readonly threadId: ThreadId;
    }) => Effect.Effect<void, PreviewAutomationBrwsrrrError>;
  }
>()("t3/preview/brwsrrr/BrwsrrrHost") {}

const fallbackMessage = (reason: Unavailable) =>
  `brwsrrr is not available: ${reasons[reason]}. Call the tool again to use the built-in browser.`;

const wireError = (cause: unknown) =>
  Socket.isWireError(cause) ? cause : new Socket.BrwsrrrWireError({ code: "invalid_response" });

type Threads = ThreadManagementService.ThreadManagementService["Service"];

export const make = Effect.fn("BrwsrrrHost.make")(function* ({
  getEnvironmentId,
  getThreadShell,
  loadNoticeProjection,
  streamDomainEvents,
  writeEvents,
}: {
  readonly getEnvironmentId: ServerEnvironment.ServerEnvironment["Service"]["getEnvironmentId"];
  readonly getThreadShell: (
    id: ThreadId,
  ) => Effect.Effect<
    Pick<
      NonNullable<Effect.Success<ReturnType<Threads["getThreadShell"]>>>,
      "title" | "archivedAt" | "settledOverride" | "deletedAt"
    > | null,
    Effect.Error<ReturnType<Threads["getThreadShell"]>>
  >;
  readonly loadNoticeProjection: (
    id: ThreadId,
  ) => Effect.Effect<
    Pick<OrchestrationV2ThreadProjection, "runs" | "turnItems">,
    Effect.Error<ReturnType<Threads["getThreadRecords"]>>
  >;
  readonly streamDomainEvents: Threads["streamDomainEvents"];
  readonly writeEvents: EventSink.EventSinkV2["Service"]["write"];
}) {
  const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
  const settings = yield* ServerSettings.ServerSettingsService;
  const random = yield* SecureRandom.SecureRandom;
  const launcher = yield* Launcher.make;
  const pairing = yield* Pairing.make(launcher.override);
  const owner = yield* Effect.scope;
  const environmentId = yield* getEnvironmentId;
  const state = yield* SubscriptionRef.make<BrwsrrrStatus>(
    launcher.isMac ? "notPaired" : "unsupported",
  );
  const sessionLock = yield* Semaphore.make(1);
  const registrationLock = yield* Semaphore.make(1);
  const requestSlots = yield* Semaphore.make(32);
  const reconnect = yield* Queue.dropping<void>(1);
  const noticeLock = yield* Semaphore.make(1);
  const tabs = new Map<string, ThreadId>();
  const refs = new Map<string, ReadonlyMap<string, Record<string, unknown>>>();
  const usedThreads = new Set<ThreadId>();
  const stopped = new Set<ThreadId>();
  const running = new Map<
    ThreadId,
    { stop: Deferred.Deferred<never, Socket.BrwsrrrWireError>; users: number }
  >();
  const notified = new Set<ThreadId>();
  const tabLocks = new Map<string, { lock: Semaphore.Semaphore; users: number }>();
  const pendingRelease = new Map<ThreadId, string>();
  const pendingResume = new Map<ThreadId, string>();
  const backgroundOpens = new Set<ThreadId>();
  let candidate: Socket.BrwsrrrSocket | undefined;
  let socket: Socket.BrwsrrrSocket | undefined;
  let registration: Fiber.Fiber<void> | undefined;
  let connectionId: string | undefined;
  let enabled = false;
  let installed = false;
  let unavailable: Unavailable | undefined = launcher.isMac ? undefined : "notMac";
  let lastEndpoint: string | undefined;
  let replaced = false;
  let passivePairingRejected = false;

  const stoppedError = new Socket.BrwsrrrWireError({ code: "stopped" });
  const markStopped = (threadId: ThreadId) => {
    stopped.add(threadId);
    const work = running.get(threadId);
    if (work) {
      running.delete(threadId);
      Deferred.doneUnsafe(work.stop, Effect.fail(stoppedError));
    }
  };

  const whileRunning = <A>(threadId: ThreadId, action: Effect.Effect<A, Socket.BrwsrrrWireError>) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        if (stopped.has(threadId)) return undefined;
        const work = running.get(threadId) ?? {
          stop: Deferred.makeUnsafe<never, Socket.BrwsrrrWireError>(),
          users: 0,
        };
        work.users++;
        running.set(threadId, work);
        return work;
      }),
      (work) =>
        work === undefined
          ? Effect.fail(stoppedError)
          : Effect.raceFirst(
              Deferred.await(work.stop),
              action.pipe(
                Effect.tapError((error) =>
                  Effect.sync(() => {
                    if (error.code === "stopped" && running.get(threadId) === work)
                      markStopped(threadId);
                  }),
                ),
              ),
            ),
      (work) =>
        Effect.sync(() => {
          if (work && --work.users === 0 && running.get(threadId) === work)
            running.delete(threadId);
        }),
    );

  const mirror = yield* Mirror.make({
    connection: () => socket,
    stopped: (threadId) => stopped.has(threadId),
    watch: (client, verb, tab, id) =>
      whileRunning(
        id,
        call(
          client,
          verb,
          {
            thread: { id, title: "" },
            tab,
            fps: verb === "watch" ? 2 : undefined,
            timeoutMs: 3_000,
          },
          3_250,
        ).pipe(requestSlots.withPermit),
      ),
    onView: () => {
      if (socket === undefined && !passivePairingRejected) Queue.offerUnsafe(reconnect, undefined);
    },
  });

  const setStatus = (status: BrwsrrrStatus) => SubscriptionRef.set(state, status);
  const idleStatus = Effect.fn("BrwsrrrHost.idleStatus")(function* () {
    if (!launcher.isMac) return yield* setStatus("unsupported");
    if (!installed) return yield* setStatus("notFound");
    if (passivePairingRejected) return yield* setStatus("notPaired");
    const remembered = yield* pairing.read.pipe(Effect.orElseSucceed(Option.none));
    yield* setStatus(Option.isSome(remembered) ? "paired" : "notPaired");
  });

  const refreshTabs = Effect.fn("BrwsrrrHost.refreshTabs")(function* () {
    if (connectionId === undefined) return;
    yield* broker.focusHost({
      clientId: BRWSRRR_AUTOMATION_CLIENT_ID,
      environmentId,
      connectionId,
      focused: false,
      liveTabs: [...tabs].map(([handle, threadId]) => ({
        threadId,
        tabId: Operations.toTabId(handle),
      })),
    });
  });

  const noteFallback = Effect.fn("BrwsrrrHost.noteFallback")(
    function* (threadId: ThreadId, reason: Unavailable) {
      if (notified.has(threadId)) return;
      const projection = yield* loadNoticeProjection(threadId);
      const id = TurnItemId.make(`brwsrrr-fallback:${threadId}`);
      if (!projection.turnItems.some((item) => item.id === id)) {
        const run = ThreadManagementService.latestActiveRun(projection);
        if (!run) return;
        const now = yield* DateTime.now;
        yield* writeEvents({
          events: [
            {
              id: EventId.make(yield* random.uuidV4()),
              type: "turn-item.updated",
              threadId,
              runId: run.id,
              occurredAt: now,
              payload: {
                id,
                threadId,
                runId: run.id,
                nodeId: run.rootNodeId,
                providerThreadId: run.providerThreadId,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 0,
                type: "system_notice",
                status: "completed",
                level: "info",
                title: `Using the built-in browser: ${reasons[reason]}.`,
                message: `Using the built-in browser: ${reasons[reason]}.`,
                startedAt: now,
                completedAt: now,
                updatedAt: now,
              },
            },
          ],
        });
      }
      notified.add(threadId);
    },
    (effect) => noticeLock.withPermit(effect).pipe(Effect.ignore),
  );

  const disconnect = Effect.fn("BrwsrrrHost.disconnect")(function* (forget = false) {
    candidate?.close();
    socket?.close();
    candidate = undefined;
    socket = undefined;
    tabs.clear();
    refs.clear();
    yield* mirror.disconnect(forget);
    yield* refreshTabs();
  });

  const stopRegistration = Effect.fn("BrwsrrrHost.stopRegistration")(function* () {
    if (registration === undefined) return;
    const fiber = registration;
    registration = undefined;
    connectionId = undefined;
    yield* Fiber.interrupt(fiber);
  }, registrationLock.withPermit);

  const call = Effect.fn("BrwsrrrHost.call")(function* (
    client: Socket.BrwsrrrSocket,
    verb: string,
    fields: Record<string, unknown>,
    timeoutMs: number,
  ) {
    return yield* Effect.tryPromise({
      try: (signal) => client.request(verb, fields, timeoutMs, signal),
      catch: wireError,
    });
  });

  const openConnection = Effect.fn("BrwsrrrHost.openConnection")(function* (
    events: Queue.Queue<Event>,
    passive: boolean,
  ) {
    const connect = Effect.tryPromise({
      try: (signal) =>
        Socket.connect(
          launcher.socketPath,
          (event, client) => {
            if (event.event === "frame") {
              if (socket === client) mirror.frame(client, event);
              return;
            }
            if (
              event.event === "stopped" &&
              socket === client &&
              typeof event.thread === "string"
            ) {
              markStopped(ThreadId.make(event.thread));
            }
            if (
              [
                "tab",
                "stopped",
                "paired",
                "allowed_once",
                "declined",
                "unpaired",
                "replaced",
              ].includes(event.event)
            ) {
              Queue.offerUnsafe(
                events,
                event.event === "tab" && typeof event.thread === "string"
                  ? { ...event, reveal: !backgroundOpens.has(ThreadId.make(event.thread)) }
                  : event,
              );
            }
          },
          signal,
        ),
      catch: wireError,
    }).pipe(
      Effect.timeoutOrElse({
        duration: "1 second",
        orElse: () => Effect.fail(new Socket.BrwsrrrWireError({ code: "disconnected" })),
      }),
    );
    if (passive) return yield* connect;
    return yield* connect.pipe(
      Effect.catch(() =>
        launcher.launch.pipe(
          Effect.andThen(
            Effect.gen(function* () {
              for (;;) {
                yield* Effect.sleep("200 millis");
                const attempt = yield* Effect.option(connect);
                if (Option.isSome(attempt)) return attempt.value;
              }
            }),
          ),
          Effect.timeoutOrElse({
            duration: "10 seconds",
            orElse: () => Effect.fail(new Socket.BrwsrrrWireError({ code: "switch_off" })),
          }),
        ),
      ),
    );
  });

  const lifeRequest = Effect.fn("BrwsrrrHost.lifeRequest")(function* (
    client: Socket.BrwsrrrSocket,
    verb: "resume" | "release",
    id: ThreadId,
    title: string,
  ) {
    const completed = yield* call(
      client,
      verb,
      { thread: { id, title }, timeoutMs: 3_000 },
      3_250,
    ).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (!completed) return;
    if (verb === "resume") {
      stopped.delete(id);
      pendingResume.delete(id);
      if (socket === client) yield* mirror.setThreadState(id, "live");
    } else {
      usedThreads.delete(id);
      pendingRelease.delete(id);
    }
  });

  const restoreMirrors = Effect.fn("BrwsrrrHost.restoreMirrors")(function* (
    client: Socket.BrwsrrrSocket,
  ) {
    for (const id of mirror.threads()) {
      const reply = yield* call(
        client,
        "tabs",
        { thread: { id, title: "" }, timeoutMs: 3_000 },
        3_250,
      ).pipe(Effect.result);
      if (socket !== client) return;
      if (reply._tag === "Failure") {
        if (reply.failure.code === "stopped") {
          markStopped(id);
          yield* mirror.setThreadState(id, "stopped");
        }
        continue;
      }
      if (!Array.isArray(reply.success.tabs)) continue;
      const owned = new Map<string, Record<string, unknown>>();
      for (const entry of reply.success.tabs) {
        if (entry?.mine === true && typeof entry.tab === "string") {
          owned.set(entry.tab, entry);
          tabs.set(entry.tab, id);
        }
      }
      yield* mirror.restore(id, owned);
    }
    yield* refreshTabs();
  });

  const admit = Effect.fn("BrwsrrrHost.admit")(function* (
    mode: "agent" | "pair" | "forget" | "mirror",
  ) {
    if (mode === "agent" && unavailable !== undefined) return yield* Effect.fail(unavailable);
    if (socket !== undefined) return socket;
    const passive = mode === "forget" || mode === "mirror";
    if (passive && passivePairingRejected) return yield* Effect.fail<Unavailable>("forgotten");
    const remembered = yield* pairing.read.pipe(Effect.mapError((): Unavailable => "unanswered"));
    if (passive && Option.isNone(remembered)) return yield* Effect.fail<Unavailable>("forgotten");
    const events = yield* Queue.unbounded<Event>();
    const client = yield* openConnection(events, mode === "mirror").pipe(
      Effect.mapError((): Unavailable => "switchOff"),
    );
    candidate = client;
    void client.closed.then(() => Queue.offerUnsafe(events, { event: "disconnected" }));
    const admission = Effect.gen(function* () {
      const hello = yield* call(
        client,
        "hello",
        {
          client: "T3 Code",
          version: packageJson.version,
          ...(Option.isSome(remembered) ? { token: Redacted.value(remembered.value) } : {}),
        },
        4_000,
      ).pipe(
        Effect.mapError((error): Unavailable =>
          error.code === "switch_off" ? "switchOff" : "unanswered",
        ),
      );
      if (hello.paired === true) return "paired" as const;
      if (passive) {
        if (hello.paired === false && hello.waiting_for_person === true) {
          passivePairingRejected = true;
          client.close();
          yield* setStatus("notPaired");
        }
        return yield* Effect.fail<Unavailable>("forgotten");
      }
      if (hello.waiting_for_person !== true) return yield* Effect.fail<Unavailable>("unanswered");
      yield* setStatus("waiting");
      const event = yield* Effect.gen(function* () {
        let answer = yield* Queue.take(events);
        while (answer.event === "tab") answer = yield* Queue.take(events);
        return answer;
      }).pipe(
        Effect.timeoutOrElse({
          duration: "47 seconds",
          orElse: () => Effect.fail<Unavailable>("unanswered"),
        }),
      );
      if (event.event === "declined") {
        yield* pairing.clear.pipe(Effect.ignore);
        yield* pairing.block("declined").pipe(Effect.ignore);
        return yield* Effect.fail<Unavailable>("declined");
      }
      if (
        event.event === "paired" &&
        typeof event.token === "string" &&
        /^[A-Za-z0-9+/]{43}=$/.test(event.token)
      ) {
        yield* pairing.save(event.token).pipe(Effect.mapError((): Unavailable => "unanswered"));
      } else if (event.event === "allowed_once") {
        yield* pairing.clear.pipe(Effect.mapError((): Unavailable => "unanswered"));
      } else {
        return yield* Effect.fail<Unavailable>("unanswered");
      }
      for (const state of [usedThreads, stopped, refs, tabs, pendingRelease, pendingResume])
        state.clear();
      yield* mirror.disconnect(true);
      return event.event === "paired" ? ("paired" as const) : ("allowedOnce" as const);
    });
    const grant = yield* admission.pipe(
      Effect.onExit((exit) =>
        Effect.sync(() => {
          candidate = undefined;
          if (exit._tag === "Failure") client.close();
        }),
      ),
    );
    if (!enabled && mode === "agent") {
      client.close();
      return yield* Effect.fail<Unavailable>("unanswered");
    }
    socket = client;
    replaced = false;
    passivePairingRejected = false;
    lastEndpoint = yield* launcher.endpoint;
    yield* setStatus(grant);
    yield* Stream.fromQueue(events).pipe(
      Stream.takeUntil((event) => event.event === "disconnected"),
      Stream.runForEach((event) => handleEvent(client, event)),
      Effect.forkIn(owner, { startImmediately: true }),
    );
    if (mode !== "forget") {
      if (grant === "paired") yield* restoreMirrors(client);
      for (const [id, title] of pendingRelease) yield* lifeRequest(client, "release", id, title);
      for (const [id, title] of pendingResume) yield* lifeRequest(client, "resume", id, title);
    }
    return client;
  });

  const connectSession = (mode: "agent" | "pair") => sessionLock.withPermit(admit(mode));

  const handleEvent = Effect.fn("BrwsrrrHost.handleEvent")(function* (
    client: Socket.BrwsrrrSocket,
    event: Event,
  ) {
    if (socket !== client) return;
    if (event.event === "unpaired") {
      unavailable = "forgotten";
      yield* pairing.clear.pipe(Effect.ignore);
      yield* pairing.block("forgotten").pipe(Effect.ignore);
      stopped.clear();
      usedThreads.clear();
      pendingResume.clear();
      pendingRelease.clear();
      yield* disconnect(true);
      yield* setStatus("notPaired");
      yield* stopRegistration();
    } else if (event.event === "replaced") {
      replaced = true;
    } else if (event.event === "disconnected") {
      unavailable = (yield* launcher.endpoint) === undefined ? "switchOff" : "unanswered";
      yield* disconnect();
      yield* idleStatus();
      yield* stopRegistration();
      if (!replaced && mirror.hasViewers()) Queue.offerUnsafe(reconnect, undefined);
    } else if (event.event === "stopped" && typeof event.thread === "string") {
      const threadId = ThreadId.make(event.thread);
      if (stopped.has(threadId)) yield* mirror.setThreadState(threadId, "stopped");
    } else if (
      event.event === "tab" &&
      typeof event.thread === "string" &&
      typeof event.tab === "string"
    ) {
      const threadId = ThreadId.make(event.thread);
      if (event.kind === "closed") tabs.delete(event.tab);
      else {
        tabs.set(event.tab, threadId);
        usedThreads.add(threadId);
      }
      yield* mirror.update(threadId, event.tab, event, event.reveal !== false);
      if (event.kind === "navigated" || event.kind === "closed") refs.delete(event.tab);
      yield* refreshTabs();
    }
  });

  const serialized = <A, E>(tab: string, operation: Effect.Effect<A, E>) =>
    Effect.suspend(() => {
      const lease = tabLocks.get(tab) ?? { lock: Semaphore.makeUnsafe(1), users: 0 };
      tabLocks.set(tab, lease);
      lease.users++;
      return lease.lock.withPermit(operation).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (--lease.users === 0) tabLocks.delete(tab);
          }),
        ),
      );
    });

  const handleRequest = Effect.fn("BrwsrrrHost.handleRequest")(function* (
    connectionId: string,
    request: PreviewAutomationRequest,
  ) {
    const respond = (
      outcome:
        | { ok: true; result: unknown }
        | { ok: false; error: { _tag: string; message: string } },
    ) =>
      broker
        .respond({
          clientId: BRWSRRR_AUTOMATION_CLIENT_ID,
          connectionId,
          requestId: request.requestId,
          ...outcome,
        })
        .pipe(Effect.ignore);
    const refuse = (message: string) =>
      respond({ ok: false, error: { _tag: "PreviewAutomationBrwsrrrError", message } });
    const fallback = Effect.fn("BrwsrrrHost.fallback")(function* (reason: Unavailable) {
      unavailable ??= reason;
      yield* noteFallback(request.threadId, reason);
      yield* refuse(fallbackMessage(reason));
      yield* idleStatus();
      yield* stopRegistration();
    });
    if (!enabled) {
      yield* refuse("Call the tool again to use the built-in browser.");
      return;
    }
    if (stopped.has(request.threadId)) return yield* refuse(Operations.stoppedMessage);
    const connected = yield* Effect.result(connectSession("agent"));
    if (connected._tag === "Failure") return yield* fallback(connected.failure);
    const client = connected.success;
    const shell = yield* getThreadShell(request.threadId).pipe(Effect.orElseSucceed(() => null));
    if (shell?.archivedAt || shell?.settledOverride === "settled" || shell?.deletedAt) {
      return yield* refuse("Reopen the thread before using brwsrrr.");
    }
    const title = shell?.title ?? "";
    usedThreads.add(request.threadId);
    const current = [...tabs].findLast(([, id]) => id === request.threadId)?.[0];
    const tabId =
      request.tabId ?? (current === undefined ? undefined : Operations.toTabId(current));
    const deadline = (yield* Clock.currentTimeMillis) + Math.min(60_000, request.timeoutMs);
    const operation = Effect.gen(function* () {
      if (stopped.has(request.threadId))
        return yield* new Socket.BrwsrrrWireError({ code: "stopped" });
      const timeoutMs = deadline - (yield* Clock.currentTimeMillis);
      if (timeoutMs <= 0) return yield* new Socket.BrwsrrrWireError({ code: "timeout" });
      return yield* Effect.tryPromise({
        try: (signal) =>
          Operations.run(
            client,
            { ...request, timeoutMs },
            title,
            tabId === undefined ? undefined : Operations.fromTabId(tabId),
            refs,
            signal,
          ),
        catch: wireError,
      });
    }).pipe(requestSlots.withPermit);
    const open =
      request.operation === "open"
        ? (request.input as { open?: boolean; show?: boolean; reuseExistingTab?: boolean })
        : undefined;
    const background =
      (open?.open ?? open?.show) === false &&
      (tabId === undefined || open?.reuseExistingTab === false);
    const outcome = yield* whileRunning(
      request.threadId,
      serialized(
        tabId ?? request.threadId,
        Effect.acquireUseRelease(
          Effect.sync(() => {
            if (background) backgroundOpens.add(request.threadId);
          }),
          () => operation,
          () =>
            Effect.sync(() => {
              if (background) backgroundOpens.delete(request.threadId);
            }),
        ),
      ),
    ).pipe(Effect.result);
    if (outcome._tag === "Success") {
      const show = open?.open ?? open?.show;
      if (open && open.reuseExistingTab !== false && tabId !== undefined && show !== false) {
        yield* mirror.reveal(request.threadId, Operations.fromTabId(tabId), show === true);
      }
      return yield* respond({ ok: true, result: outcome.success });
    }
    switch (outcome.failure.code) {
      case "disconnected":
      case "switch_off":
      case "not_paired":
        return yield* fallback(
          outcome.failure.code === "switch_off" ? "switchOff" : (unavailable ?? "unanswered"),
        );
      case "stopped":
        if (stopped.has(request.threadId))
          yield* mirror.setThreadState(request.threadId, "stopped");
    }
    yield* refuse(Operations.messageFor(outcome.failure));
  });

  const register = Effect.fn("BrwsrrrHost.register")(function* () {
    if (
      (registration !== undefined && registration.pollUnsafe() === undefined) ||
      !enabled ||
      unavailable !== undefined
    )
      return;
    const ready = yield* Deferred.make<void>();
    const stream = yield* broker.connect(
      {
        environmentId,
        clientId: BRWSRRR_AUTOMATION_CLIENT_ID,
        supportedOperations: Operations.supportedOperations,
      },
      { priority: 1, startupGraceMs: 63_000 },
    );
    registration = yield* stream.pipe(
      Stream.runForEach((event) => {
        if (event.type === "request") {
          return handleRequest(event.connectionId, event.request).pipe(
            Effect.forkIn(owner),
            Effect.asVoid,
          );
        }
        connectionId = event.connectionId;
        return refreshTabs().pipe(
          Effect.andThen(Deferred.succeed(ready, undefined)),
          Effect.asVoid,
        );
      }),
      Effect.forkIn(owner, { startImmediately: true }),
    );
    yield* Deferred.await(ready);
  }, registrationLock.withPermit);

  const refresh = Effect.fn("BrwsrrrHost.refresh")(function* (browser?: "brwsrrr" | "built-in") {
    const wasEnabled = enabled;
    enabled = launcher.isMac && browser !== "built-in";
    if (!launcher.isMac) return;
    installed = yield* launcher.installed;
    if (unavailable !== "declined" && unavailable !== "forgotten") {
      if (!installed) unavailable = "missing";
      else if (unavailable === "missing" || (!wasEnabled && enabled)) unavailable = undefined;
    }
    if (socket === undefined && candidate === undefined) yield* idleStatus();
    if (!enabled || unavailable !== undefined) yield* stopRegistration();
    else yield* register();
  });

  let manualPair = false;
  const pair = Effect.fn("BrwsrrrHost.pair")(function* () {
    if (!launcher.isMac)
      return yield* new PreviewAutomationBrwsrrrError({
        message: "brwsrrr is not available on this server.",
      });
    if (manualPair) return;
    manualPair = true;
    yield* Effect.gen(function* () {
      installed = yield* launcher.installed;
      if (!installed) {
        unavailable = "missing";
        yield* idleStatus();
        return yield* new PreviewAutomationBrwsrrrError({
          message: "brwsrrr isn't installed on this Mac.",
        });
      }
      yield* pairing.unblock.pipe(
        Effect.tapError((cause) =>
          Effect.logDebug("Could not unblock brwsrrr pairing", cause._tag),
        ),
        Effect.mapError(
          () => new PreviewAutomationBrwsrrrError({ message: "Could not pair with brwsrrr." }),
        ),
      );
      unavailable = undefined;
      yield* connectSession("pair").pipe(
        Effect.catch((reason) =>
          Effect.gen(function* () {
            unavailable = reason;
            yield* idleStatus();
            yield* stopRegistration();
            return yield* new PreviewAutomationBrwsrrrError({
              message: "Could not pair with brwsrrr.",
            });
          }),
        ),
      );
      yield* register();
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          manualPair = false;
        }),
      ),
    );
  });

  const forget = Effect.fn("BrwsrrrHost.forget")(function* () {
    if (!launcher.isMac) return;
    candidate?.close();
    yield* sessionLock
      .withPermit(
        Effect.gen(function* () {
          unavailable = "forgotten";
          yield* admit("forget").pipe(
            Effect.flatMap((client) => call(client, "forget", {}, 4_000)),
            Effect.ignore,
          );
          yield* pairing.clear;
          yield* pairing.block("forgotten");
          stopped.clear();
          usedThreads.clear();
          pendingResume.clear();
          pendingRelease.clear();
          yield* disconnect(true);
          yield* idleStatus();
          yield* stopRegistration();
        }),
      )
      .pipe(
        Effect.tapError((cause) =>
          Effect.logDebug("Could not clear brwsrrr pairing state", cause._tag),
        ),
        Effect.mapError(
          () => new PreviewAutomationBrwsrrrError({ message: "Could not forget brwsrrr." }),
        ),
      );
  });

  const onLifecycleEvent = Effect.fn("BrwsrrrHost.onLifecycleEvent")(function* (
    event: OrchestrationV2DomainEvent,
  ) {
    const id = event.threadId;
    if (!id) return;
    const resume =
      event.type === "message.updated" &&
      event.payload.role === "user" &&
      event.payload.createdBy === "user" &&
      event.payload.idleCompaction === undefined &&
      event.payload.scheduledTaskId === undefined &&
      DateTime.toEpochMillis(event.payload.createdAt) ===
        DateTime.toEpochMillis(event.payload.updatedAt) &&
      stopped.has(id);
    const release =
      (event.type === "thread.archived" ||
        event.type === "thread.settled" ||
        event.type === "thread.deleted") &&
      usedThreads.has(id);
    if (!resume && !release) return;
    const shell = yield* getThreadShell(id).pipe(Effect.orElseSucceed(() => null));
    const title = shell?.title ?? "";
    if (release) pendingRelease.set(id, title);
    else pendingResume.set(id, title);
    if (socket !== undefined) yield* lifeRequest(socket, release ? "release" : "resume", id, title);
  });

  const activeConnection = Effect.fn("BrwsrrrHost.activeConnection")(function* (id: ThreadId) {
    if (!socket || !usedThreads.has(id))
      return yield* new PreviewAutomationBrwsrrrError({ message: "brwsrrr isn't answering." });
    const client = socket;
    const shell = yield* getThreadShell(id).pipe(Effect.orElseSucceed(() => null));
    return { client, thread: { id, title: shell?.title ?? "" } };
  });

  const actionError = (error: Socket.BrwsrrrWireError) =>
    new PreviewAutomationBrwsrrrError({ message: Operations.messageFor(error) });

  const front = Effect.fn("BrwsrrrHost.front")(function* ({ threadId, tabId }: BrwsrrrFrontInput) {
    const handle = tabId.slice(BRWSRRR_TAB_PREFIX.length);
    if (!tabId.startsWith(BRWSRRR_TAB_PREFIX) || !mirror.tabBelongsTo(handle, threadId))
      return yield* new PreviewAutomationBrwsrrrError({
        message: "This tab is no longer open in brwsrrr.",
      });
    const { client, thread } = yield* activeConnection(threadId);
    const result = yield* whileRunning(
      threadId,
      call(client, "front", { thread, tab: handle, timeoutMs: 3_000 }, 3_250).pipe(
        requestSlots.withPermit,
        Effect.retry({
          while: (error) => error.code === "busy",
          times: 2,
          schedule: Schedule.spaced("150 millis"),
        }),
      ),
    ).pipe(Effect.mapError(actionError));
    if (result.display === "builtin" || result.display === "hidden") return result.display;
    return yield* new PreviewAutomationBrwsrrrError({
      message: "Could not show this tab in brwsrrr.",
    });
  });

  const stop = Effect.fn("BrwsrrrHost.stop")(function* ({
    threadId,
  }: {
    readonly threadId: ThreadId;
  }) {
    const { client, thread } = yield* activeConnection(threadId);
    yield* call(client, "stop", { thread, timeoutMs: 3_000 }, 3_250).pipe(
      Effect.mapError(actionError),
    );
  });

  const attachViewer: BrwsrrrHost["Service"]["attachViewer"] = ({ threadId, tabId }) =>
    mirror.attachViewer({ threadId, tabId, handle: tabId.slice(BRWSRRR_TAB_PREFIX.length) });

  const restoreWhileViewed = Effect.fn("BrwsrrrHost.restoreWhileViewed")(function* () {
    const canRestore = () =>
      socket === undefined &&
      !replaced &&
      !passivePairingRejected &&
      unavailable !== "forgotten" &&
      unavailable !== "declined" &&
      mirror.hasViewers();
    while (canRestore()) {
      const attempt = yield* sessionLock
        .withPermit(
          Effect.suspend(() =>
            canRestore() ? admit("mirror") : Effect.fail<Unavailable>("forgotten"),
          ),
        )
        .pipe(Effect.result);
      if (attempt._tag === "Success") {
        unavailable = undefined;
        yield* register();
        return;
      }
      if (attempt.failure === "forgotten") return;
      yield* Effect.sleep("2 seconds");
    }
  });

  yield* Effect.addFinalizer(() => disconnect());
  if (launcher.isMac) {
    lastEndpoint = yield* launcher.endpoint;
    unavailable = yield* pairing.blocked.pipe(Effect.orElseSucceed(() => undefined));
    const changes = yield* settings.subscribeChanges;
    yield* refresh(
      yield* settings.getSettings.pipe(
        Effect.map((current) => current.agentBrowser),
        Effect.orElseSucceed(() => undefined),
      ),
    );
    yield* changes.pipe(
      Stream.map((current) => current.agentBrowser),
      Stream.changes,
      Stream.runForEach(refresh),
      Effect.forkScoped({ startImmediately: true }),
    );
    yield* streamDomainEvents.pipe(
      Stream.runForEach(onLifecycleEvent),
      Effect.forkScoped({ startImmediately: true }),
    );
    yield* Stream.fromQueue(reconnect).pipe(
      Stream.runForEach(restoreWhileViewed),
      Effect.forkScoped({ startImmediately: true }),
    );
  }
  yield* broker.setPreflight(
    Effect.fn("BrwsrrrHost.preflight")(function* ({ scope, updateCurrentTab }) {
      if (updateCurrentTab === false || scope.environmentId !== environmentId) return;
      if (stopped.has(scope.thread.threadId))
        return yield* new PreviewAutomationBrwsrrrError({ message: Operations.stoppedMessage });
      if (
        enabled &&
        (unavailable === "switchOff" || unavailable === "unanswered" || unavailable === "missing")
      ) {
        const endpoint = yield* launcher.endpoint;
        if (endpoint !== undefined && (endpoint !== lastEndpoint || passivePairingRejected)) {
          lastEndpoint = endpoint;
          unavailable = undefined;
          yield* refresh("brwsrrr");
        }
      }
      if ((enabled || !launcher.isMac) && unavailable !== undefined) {
        yield* stopRegistration();
        yield* noteFallback(scope.thread.threadId, unavailable);
      } else if (enabled && registration?.pollUnsafe() !== undefined) {
        yield* register();
      }
    }),
  );

  return BrwsrrrHost.of({
    status: SubscriptionRef.get(state),
    changes: SubscriptionRef.changes(state).pipe(Stream.changes),
    pair: pair(),
    forget: forget(),
    attachViewer,
    front,
    stop,
  });
});

export const layer = Layer.effect(
  BrwsrrrHost,
  Effect.gen(function* () {
    const environment = yield* ServerEnvironment.ServerEnvironment;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const eventSink = yield* EventSink.EventSinkV2;
    return yield* make({
      getEnvironmentId: environment.getEnvironmentId,
      getThreadShell: threads.getThreadShell,
      loadNoticeProjection: (threadId) =>
        threads.getThreadRecords(threadId, ["runs", "turnItems"], {
          turnItemTypes: ["system_notice"],
        }),
      streamDomainEvents: threads.streamDomainEvents,
      writeEvents: eventSink.write,
    });
  }),
);
