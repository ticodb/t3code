import * as NodeNet from "node:net";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  EventId,
  MessageId,
  PreviewTabId,
  ProviderInstanceId,
  RunId,
  SERVER_BROWSER_AUTOMATION_CLIENT_ID,
  ThreadId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type PreviewAutomationOperation,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { expect, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as Environment from "../../environment/ServerEnvironment.ts";
import * as Broker from "../../mcp/PreviewAutomationBroker.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as Brwsrrr from "./BrwsrrrHost.ts";

const threadId = ThreadId.make("thread-1");
const environmentId = EnvironmentId.make("environment-1");
const example = "https://example.com/";
const tabId = PreviewTabId.make("brwsrrr-p1");
const token = Buffer.alloc(32, 9).toString("base64");
const now = DateTime.makeUnsafe("2026-01-01T00:00:00Z");
const fakeTab = { tab: "p1", url: example, title: "Example", loading: false };
const scope = {
  environmentId,
  requestNamespace: "test",
  thread: {
    threadId,
    providerInstanceId: ProviderInstanceId.make("test"),
    providerSessionId: "s1",
  },
  client: undefined,
  capabilities: new Set(["preview"] as const),
  issuedAt: 1,
};
const openRequest = { url: example, reuseExistingTab: false, open: false };

const harness = Effect.fn("BrwsrrrHostTest.harness")(function* (remembered: boolean) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const scratch = path.join(home, ".t3", "scratch");
  yield* fs.makeDirectory(scratch, { recursive: true });
  const directory = yield* fs.makeTempDirectoryScoped({ directory: scratch, prefix: "br-" });
  const socketPath = path.join(directory, "s");
  const wires = yield* Queue.unbounded<{ peer: NodeNet.Socket; fields: Record<string, unknown> }>();
  const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
  const settingsUpdates = yield* Queue.unbounded<typeof DEFAULT_SERVER_SETTINGS>();
  const notices: OrchestrationV2DomainEvent[] = [];
  const secrets = new Map<string, Uint8Array>();
  const peers = new Set<NodeNet.Socket>();
  yield* Effect.acquireRelease(
    Effect.callback<NodeNet.Server>((resume) => {
      const listener = NodeNet.createServer((peer) => {
        peers.add(peer);
        peer.setEncoding("utf8");
        let buffered = "";
        peer.on("error", () => peer.destroy());
        peer.on("close", () => peers.delete(peer));
        peer.on("data", (chunk: string) => {
          const lines = (buffered + chunk).split("\n");
          buffered = lines.pop()!;
          for (const line of lines)
            Queue.offerUnsafe(wires, { peer, fields: JSON.parse(line) as Record<string, unknown> });
        });
      });
      listener.listen(socketPath, () => resume(Effect.succeed(listener)));
    }),
    (server) =>
      Effect.callback<void>((resume) => {
        for (const peer of peers) peer.destroy();
        server.close(() => resume(Effect.void));
      }),
  );
  const services = yield* Layer.build(
    Layer.merge(Broker.layer, Brwsrrr.layer.pipe(Layer.provide(Broker.layer))).pipe(
      Layer.provide(
        Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          Layer.succeed(HostProcess.Platform, "darwin"),
          ConfigProvider.layer(ConfigProvider.fromUnknown({ T3_BRWSRRR_SOCKET: socketPath })),
          Layer.mock(Environment.ServerEnvironment)({
            getEnvironmentId: Effect.succeed(environmentId),
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
            subscribeChanges: Effect.succeed(Stream.fromQueue(settingsUpdates)),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({
            getThreadShell: (() =>
              Effect.succeed({
                title: "Browser thread",
              })) as unknown as ThreadManagement.ThreadManagementService["Service"]["getThreadShell"],
            getThreadRecords: (() =>
              Effect.succeed({
                runs: [
                  {
                    id: RunId.make("test-run"),
                    status: "running",
                    providerThreadId: null,
                    rootNodeId: null,
                  },
                ],
                turnItems: [],
              })) as ThreadManagement.ThreadManagementService["Service"]["getThreadRecords"],
            streamDomainEvents: Stream.fromQueue(events),
          }),
          Layer.mock(EventSink.EventSinkV2)({
            write: (input) =>
              Effect.sync(() => {
                notices.push(...input.events);
                return [];
              }),
          }),
          Layer.mock(ServerSecretStore.ServerSecretStore)({
            get: (name) =>
              Effect.sync(() => {
                if (remembered && !name.endsWith("-blocked") && !secrets.has(name)) {
                  secrets.set(name, new TextEncoder().encode(token));
                  remembered = false;
                }
                return Option.fromUndefinedOr(secrets.get(name));
              }),
            set: (name, value) =>
              Effect.sync(() => {
                secrets.set(name, value);
              }),
            remove: (name) =>
              Effect.sync(() => {
                secrets.delete(name);
              }),
          }),
        ),
      ),
    ),
  );
  const broker = Context.get(services, Broker.PreviewAutomationBroker);
  const host = Context.get(services, Brwsrrr.BrwsrrrHost);
  const builtInReady = yield* Deferred.make<void>();
  const builtIn = yield* broker.connect(
    {
      environmentId,
      clientId: SERVER_BROWSER_AUTOMATION_CLIENT_ID,
    },
    { preferred: true },
  );
  yield* builtIn.pipe(
    Stream.runForEach((event) =>
      event.type === "connected"
        ? Deferred.succeed(builtInReady, undefined)
        : broker.respond({
            clientId: SERVER_BROWSER_AUTOMATION_CLIENT_ID,
            connectionId: event.connectionId,
            requestId: event.request.requestId,
            ok: true,
            result: "built-in",
          }),
    ),
    Effect.forkScoped,
  );
  yield* Deferred.await(builtInReady);
  const tool = <A = unknown>(
    operation: PreviewAutomationOperation,
    input: unknown = {},
    target?: PreviewTabId,
  ) =>
    broker.invoke<A>({
      operation,
      input,
      scope,
      ...(target === undefined ? {} : { tabId: target }),
    });
  const next = Effect.fn("BrwsrrrHostTest.next")(function* (verb: string) {
    const { fields, peer } = yield* Queue.take(wires);
    expect(fields.verb).toBe(verb);
    const event = (fields: Record<string, unknown>) => peer.write(JSON.stringify(fields) + "\n");
    return {
      fields,
      event,
      reply: (reply: Record<string, unknown> = {}) => event({ id: fields.id, ok: true, ...reply }),
    };
  });
  const waitStatus = (status: string) =>
    host.changes.pipe(
      Stream.filter((value) => value === status),
      Stream.runHead,
    );

  return { host, tool, next, notices, secrets, events, waitStatus };
}, Effect.provide(NodeServices.layer));

it.live("pairs on the first request, keeps the token local, and clears it when unpaired", () =>
  Effect.gen(function* () {
    const h = yield* harness(false);
    const open = yield* h.tool("open", openRequest).pipe(Effect.forkScoped);
    const hello = yield* h.next("hello");
    expect(hello.fields).toMatchObject({ client: "T3 Code", version: expect.any(String) });
    expect(hello.fields).not.toHaveProperty("token");
    hello.reply({ paired: false, waiting_for_person: true });
    yield* h.waitStatus("waiting");
    hello.event({ event: "paired", token });
    const request = yield* h.next("open");
    expect(request.fields).toMatchObject({
      thread: { id: threadId, title: "Browser thread" },
      front: false,
      url: example,
    });
    request.reply(fakeTab);
    expect(yield* Fiber.join(open)).toMatchObject({ tabId, url: example });
    expect(yield* h.host.status).toBe("paired");
    expect([...h.secrets.values()]).toEqual([new TextEncoder().encode(token)]);

    request.event({ event: "unpaired" });
    yield* h.waitStatus("notPaired");
    expect([...h.secrets.keys()].every((name) => name.endsWith("-blocked"))).toBe(true);
    expect(yield* h.tool("open", openRequest)).toBe("built-in");
  }),
);

it.live("sends a remembered token in hello and forgets it on both sides", () =>
  Effect.gen(function* () {
    const h = yield* harness(true);
    const pairing = yield* h.host.pair.pipe(Effect.forkScoped);
    const hello = yield* h.next("hello");
    expect(hello.fields.token).toBe(token);
    hello.reply({ paired: true });
    yield* Fiber.join(pairing);
    const forgetting = yield* h.host.forget.pipe(Effect.forkScoped);
    const request = yield* h.next("forget");
    expect(request.fields).not.toHaveProperty("thread");
    request.reply();
    request.event({ event: "unpaired" });
    yield* Fiber.join(forgetting);
    expect(yield* h.host.status).toBe("notPaired");
    expect([...h.secrets.keys()].every((name) => name.endsWith("-blocked"))).toBe(true);
  }),
);

it.effect.each(["declined", "timeout"] as const)(
  "falls back after %s and records only one thread line",
  (reason) =>
    Effect.gen(function* () {
      const h = yield* harness(false);
      const first = yield* h.tool<object>("open", openRequest).pipe(Effect.flip, Effect.forkScoped);
      const hello = yield* h.next("hello");
      hello.reply({ paired: false, waiting_for_person: true });
      yield* h.waitStatus("waiting");
      if (reason === "declined") hello.event({ event: "declined" });
      else yield* TestClock.adjust("48 seconds");
      expect((yield* Fiber.join(first)).message).toContain(
        "Call the tool again to use the built-in browser.",
      );
      expect(yield* h.tool("open", openRequest)).toBe("built-in");
      expect(yield* h.tool("status")).toBe("built-in");
      expect(h.notices).toEqual([
        expect.objectContaining({
          type: "turn-item.updated",
          payload: expect.objectContaining({
            message:
              reason === "declined"
                ? "Using the built-in browser: brwsrrr wasn't allowed."
                : "Using the built-in browser: brwsrrr didn't answer.",
          }),
        }),
      ]);
    }),
);

it.live(
  "uses a temporary grant, maps snapshots and actions, and serializes requests on a tab",
  () =>
    Effect.gen(function* () {
      const h = yield* harness(false);
      const opening = yield* h.tool("open", openRequest).pipe(Effect.forkScoped);
      const hello = yield* h.next("hello");
      hello.reply({ paired: false, waiting_for_person: true });
      hello.event({ event: "allowed_once" });
      (yield* h.next("open")).reply(fakeTab);
      yield* Fiber.join(opening);
      expect(yield* h.host.status).toBe("allowedOnce");
      expect(h.secrets.size).toBe(0);

      const snapshot = yield* h.tool("snapshot", { pixelsRequired: false }).pipe(Effect.forkScoped);
      const read = yield* h.next("read");
      expect(read.fields.tab).toBe("p1");
      read.reply({
        ...fakeTab,
        viewport: { width: 800, height: 600 },
        text: "Buy",
        nodes: [{ role: "button", name: "Buy", element: "p1.s2.e5", disabled: true }],
      });
      expect(yield* Fiber.join(snapshot)).toMatchObject({
        accessibilityTree: '- button "Buy" [disabled] [ref=p1.s2.e5]',
        screenshot: { width: 800, height: 600 },
      });
      expect(
        (yield* h.tool<object>("click", { locator: "getByRole('button')" }).pipe(Effect.flip))
          .message,
      ).toBe("Take a snapshot and use one of its refs.");
      expect(
        (yield* h.tool<object>("press", { key: "Meta+A" }).pipe(Effect.flip)).message,
      ).toContain("blocks Command and Control");

      const click = yield* h
        .tool("click", { locator: "aria-ref=p1.s2.e5", clickCount: 2 })
        .pipe(Effect.forkScoped);
      const clicked = yield* h.next("click");
      expect(clicked.fields).toMatchObject({ tab: "p1", handle: "p1.s2.e5", count: 2 });
      const pressing = yield* h
        .tool("press", { key: "Tab" }, tabId)
        .pipe(Effect.forkScoped({ startImmediately: true }));
      const independent = yield* h
        .tool("evaluate", { expression: "1+1" }, PreviewTabId.make("brwsrrr-p2"))
        .pipe(Effect.forkScoped);
      // A different tab can answer while the second request for p1 is still queued.
      const evaluation = yield* h.next("eval");
      expect(evaluation.fields).toMatchObject({ tab: "p2", script: "1+1" });
      evaluation.reply({ result: 2 });
      expect(yield* Fiber.join(independent)).toBe(2);
      clicked.reply(fakeTab);
      const pressed = yield* h.next("press");
      expect(pressed.fields).toMatchObject({ tab: "p1", key: "Tab" });
      pressed.reply(fakeTab);
      yield* Fiber.join(click);
      yield* Fiber.join(pressing);

      const navigation = yield* h
        .tool(
          "navigate",
          { target: { kind: "environment-port", port: 3000, path: "/settings" } },
          tabId,
        )
        .pipe(Effect.forkScoped);
      const go = yield* h.next("go");
      const url = "http://localhost:3000/settings";
      expect(go.fields).toMatchObject({ tab: "p1", url });
      go.reply({ ...fakeTab, url });
      expect(yield* Fiber.join(navigation)).toMatchObject({ tabId, url });
      expect(
        (yield* h.tool<object>("click", { locator: "p1.s2.e5" }).pipe(Effect.flip)).message,
      ).toBe("Take a snapshot and use one of its refs.");
      expect((yield* h.tool<object>("recordingStart").pipe(Effect.flip)).message).toBe(
        "This operation is unavailable in brwsrrr.",
      );
    }),
);

it.live("refuses requests after Stop, resumes on a user message and releases on archive", () =>
  Effect.gen(function* () {
    const h = yield* harness(true);
    const opening = yield* h.tool("open", openRequest).pipe(Effect.forkScoped);
    (yield* h.next("hello")).reply({ paired: true });
    (yield* h.next("open")).reply(fakeTab);
    yield* Fiber.join(opening);

    const pressing = yield* h.tool("press", { key: "Tab" }).pipe(Effect.forkScoped);
    const pressed = yield* h.next("press");
    pressed.event({ event: "stopped", thread: threadId, by: "brwsrrr" });
    pressed.reply();
    yield* Fiber.join(pressing);
    expect((yield* h.tool<object>("status").pipe(Effect.flip)).message).toBe(
      "Stopped from brwsrrr. The agent's browser session ended.",
    );

    const sendMessage = (createdBy: "agent" | "user") =>
      Queue.offer(h.events, {
        id: EventId.make(createdBy),
        type: "message.updated",
        threadId,
        occurredAt: now,
        payload: {
          id: MessageId.make(createdBy),
          threadId,
          role: "user",
          createdBy,
          createdAt: now,
          updatedAt: now,
        } as OrchestrationV2ConversationMessage,
      });
    yield* sendMessage("agent");
    yield* sendMessage("user");
    const resume = yield* h.next("resume");
    expect(resume.fields.thread).toMatchObject({ id: threadId });
    resume.reply();
    // The archive follows the user message on the committed event stream.
    yield* Queue.offer(h.events, {
      id: EventId.make("archived"),
      threadId,
      occurredAt: now,
      type: "thread.archived",
      payload: { archivedAt: now } as OrchestrationV2AppThread,
    });
    const release = yield* h.next("release");
    expect(release.fields.thread).toMatchObject({ id: threadId });
    release.reply();
  }),
);
