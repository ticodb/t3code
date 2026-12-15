import {
  PREVIEW_URL_MAX_LENGTH,
  ThreadId,
  truncatePreviewTitle,
  type BrwsrrrPreviewState,
  type PreviewNavStatus,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Semaphore from "effect/Semaphore";

import * as Manager from "../Manager.ts";
import {
  ServerBrowserTabNotFoundError,
  type ServerBrowserViewer,
  type ServerBrowserViewerOutput,
} from "../ServerBrowser.ts";
import { toTabId } from "./BrwsrrrOperations.ts";
import type { BrwsrrrSocket, BrwsrrrWireError } from "./BrwsrrrSocket.ts";

type Frame = Extract<ServerBrowserViewerOutput, { readonly _tag: "frame" }>;
type MirrorOutput = Frame | Extract<ServerBrowserViewerOutput, { readonly _tag: "gone" }>;

interface MirrorTab {
  readonly handle: string;
  readonly threadId: ThreadId;
  readonly viewers: Set<Queue.Queue<MirrorOutput>>;
  readonly lock: Semaphore.Semaphore;
  navStatus: PreviewNavStatus;
  state: BrwsrrrPreviewState;
  reveal: boolean;
  watching: BrwsrrrSocket | undefined;
  lastFrame: Frame | undefined;
}

const MAX_JPEG_BASE64_LENGTH = 4 * 1024 * 1024;
const MAX_STOPPED_PICTURES = 8;

function tabNavigation(
  event: Record<string, unknown>,
  current: PreviewNavStatus,
): PreviewNavStatus {
  const before = current._tag === "Idle" ? { url: "", title: "" } : current;
  const url =
    typeof event.url === "string" && event.url.trim() !== ""
      ? event.url.trim().slice(0, PREVIEW_URL_MAX_LENGTH)
      : before.url;
  if (!url) return current;
  const title = typeof event.title === "string" ? truncatePreviewTitle(event.title) : before.title;
  const loading =
    event.loading ??
    (event.kind === "navigated" || (event.kind !== "loaded" && current._tag === "Loading"));
  return { _tag: loading ? "Loading" : "Success", url, title };
}

export const make = Effect.fn("BrwsrrrMirror.make")(function* (options: {
  readonly connection: () => BrwsrrrSocket | undefined;
  readonly stopped: (threadId: ThreadId) => boolean;
  readonly watch: (
    socket: BrwsrrrSocket,
    verb: "watch" | "unwatch",
    tab: string,
    threadId: ThreadId,
  ) => Effect.Effect<unknown, BrwsrrrWireError>;
  readonly onView: () => void;
}) {
  const manager = yield* Manager.PreviewManager;
  const scope = yield* Effect.scope;
  const tabs = new Map<string, MirrorTab>();
  const stoppedPictures = new Map<string, Frame>();

  const publish = (tab: MirrorTab, options?: { opened?: boolean; closedByAgent?: boolean }) =>
    manager.reportBrwsrrrTab({
      threadId: tab.threadId,
      tabId: toTabId(tab.handle),
      navStatus: tab.navStatus,
      brwsrrr: tab.state,
      reveal: tab.reveal,
      opened: options?.opened ?? false,
      closedByAgent: options?.closedByAgent ?? false,
    });

  const close = Effect.fn("BrwsrrrMirror.close")(function* (tab: MirrorTab, closedByAgent = false) {
    if (tabs.get(tab.handle) !== tab) return;
    tabs.delete(tab.handle);
    stoppedPictures.delete(tab.handle);
    tab.state = "closed";
    tab.lastFrame = undefined;
    for (const viewer of tab.viewers) Queue.offerUnsafe(viewer, { _tag: "gone" });
    yield* publish(tab, { closedByAgent });
  });

  const reconcileWatch = Effect.fn("BrwsrrrMirror.reconcileWatch")(
    function* (tab: MirrorTab) {
      const socket = options.connection();
      if (!socket || tab.state !== "live" || options.stopped(tab.threadId)) return;
      if (tab.viewers.size === 0) {
        if (tab.watching !== socket) return;
        tab.watching = undefined;
        yield* options.watch(socket, "unwatch", tab.handle, tab.threadId).pipe(Effect.ignore);
        return;
      }
      if (tab.watching === socket) return;
      tab.watching = socket;
      yield* options.watch(socket, "watch", tab.handle, tab.threadId).pipe(
        Effect.catch((error) => {
          if (tab.watching !== socket || options.connection() !== socket) return Effect.void;
          tab.watching = undefined;
          return error.code === "no_such_tab" || error.code === "not_your_tab"
            ? close(tab)
            : Effect.void;
        }),
      );
    },
    (effect, tab) => tab.lock.withPermit(effect),
  );

  const scheduleWatch = (tab: MirrorTab) => reconcileWatch(tab).pipe(Effect.forkIn(scope));

  const attachViewer = Effect.fn("BrwsrrrMirror.attachViewer")(function* (input: {
    readonly threadId: string;
    readonly tabId: string;
    readonly handle: string;
  }) {
    const tab = tabs.get(input.handle);
    if (!tab || tab.threadId !== input.threadId)
      return yield* new ServerBrowserTabNotFoundError({
        threadId: input.threadId,
        tabId: input.tabId,
      });
    const output = yield* Queue.sliding<MirrorOutput>(1);
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        if (tabs.get(tab.handle) !== tab) {
          Queue.offerUnsafe(output, { _tag: "gone" });
          return;
        }
        tab.viewers.add(output);
        const picture = tab.lastFrame ?? stoppedPictures.get(tab.handle);
        if (picture) Queue.offerUnsafe(output, picture);
        options.onView();
      }),
      () =>
        Effect.gen(function* () {
          tab.viewers.delete(output);
          if (tab.viewers.size === 0) {
            tab.lastFrame = undefined;
            yield* scheduleWatch(tab);
          }
          yield* Queue.shutdown(output);
        }),
    );
    yield* scheduleWatch(tab);
    return {
      output,
      input: () => Effect.void,
      setPaused: (paused) =>
        Effect.sync(() => {
          if (paused || tabs.get(tab.handle) !== tab) return;
          const picture = tab.lastFrame ?? stoppedPictures.get(tab.handle);
          if (picture) Queue.offerUnsafe(output, picture);
        }),
      setFrameCap: () => Effect.void,
    } satisfies ServerBrowserViewer;
  });

  // The socket callback drops frames before decoding when nobody is watching.
  function frame(socket: BrwsrrrSocket, event: Record<string, unknown>) {
    if (typeof event.tab !== "string" || typeof event.jpeg !== "string") return;
    const tab = tabs.get(event.tab);
    if (
      !tab ||
      tab.watching !== socket ||
      tab.viewers.size === 0 ||
      options.stopped(tab.threadId) ||
      event.jpeg.length > MAX_JPEG_BASE64_LENGTH
    )
      return;
    const data = Buffer.from(event.jpeg, "base64");
    if (data[0] !== 0xff || data[1] !== 0xd8) return;
    const output: Frame = { _tag: "frame", data, ack: Effect.void };
    tab.lastFrame = output;
    for (const viewer of tab.viewers) Queue.offerUnsafe(viewer, output);
  }

  const update = Effect.fn("BrwsrrrMirror.update")(function* (
    threadId: ThreadId,
    handle: string,
    event: Record<string, unknown>,
    reveal: boolean,
  ) {
    const previous = tabs.get(handle);
    if (previous && previous.threadId !== threadId) return;
    if (event.kind === "closed") {
      if (previous) yield* close(previous, true);
      return;
    }
    const tab: MirrorTab = previous ?? {
      threadId,
      handle,
      state: options.stopped(threadId) ? "stopped" : "live",
      navStatus: { _tag: "Idle" },
      reveal,
      lock: Semaphore.makeUnsafe(1),
      viewers: new Set(),
      watching: undefined,
      lastFrame: undefined,
    };
    tabs.set(handle, tab);
    const navStatus = tabNavigation(event, tab.navStatus);
    if (
      previous &&
      navStatus._tag === tab.navStatus._tag &&
      (navStatus._tag === "Idle" ||
        (tab.navStatus._tag !== "Idle" &&
          navStatus.url === tab.navStatus.url &&
          navStatus.title === tab.navStatus.title))
    )
      return;
    tab.navStatus = navStatus;
    yield* publish(tab, { opened: previous === undefined });
  });

  const setState = Effect.fn("BrwsrrrMirror.setState")(function* (
    tab: MirrorTab,
    state: BrwsrrrPreviewState,
  ) {
    if (tabs.get(tab.handle) !== tab || tab.state === state) return;
    tab.state = state;
    if (state !== "live") tab.watching = undefined;
    if (state === "stopped" && tab.lastFrame) {
      stoppedPictures.set(tab.handle, tab.lastFrame);
      if (stoppedPictures.size > MAX_STOPPED_PICTURES) {
        const oldest = stoppedPictures.keys().next();
        if (!oldest.done) stoppedPictures.delete(oldest.value);
      }
    }
    if (state === "live") stoppedPictures.delete(tab.handle);
    yield* publish(tab);
    if (state === "live" && tab.viewers.size > 0) yield* scheduleWatch(tab);
  });

  const setThreadState = Effect.fn("BrwsrrrMirror.setThreadState")(function* (
    threadId: ThreadId,
    state: "live" | "stopped",
  ) {
    for (const tab of tabs.values()) {
      if (tab.threadId === threadId) yield* setState(tab, state);
    }
  });

  const reveal = Effect.fn("BrwsrrrMirror.reveal")(function* (
    threadId: ThreadId,
    handle: string,
    force: boolean,
  ) {
    const tab = tabs.get(handle);
    if (!tab || tab.threadId !== threadId || (tab.reveal && !force)) return;
    tab.reveal = true;
    yield* publish(tab, { opened: true });
    yield* manager.requestReveal({ threadId, tabId: toTabId(handle), force }).pipe(Effect.ignore);
  });

  const disconnect = Effect.fn("BrwsrrrMirror.disconnect")(function* (forget: boolean) {
    for (const tab of tabs.values()) {
      yield* forget ? close(tab) : setState(tab, "disconnected");
    }
  });

  const restore = Effect.fn("BrwsrrrMirror.restore")(function* (
    threadId: ThreadId,
    owned: ReadonlyMap<string, Record<string, unknown>>,
  ) {
    for (const tab of tabs.values()) {
      if (tab.threadId !== threadId) continue;
      const description = owned.get(tab.handle);
      if (description) {
        yield* update(threadId, tab.handle, description, tab.reveal);
        yield* setState(tab, "live");
      } else yield* close(tab);
    }
  });

  return {
    attachViewer,
    frame,
    update,
    reveal,
    setThreadState,
    disconnect,
    restore,
    tabBelongsTo: (handle: string, threadId: ThreadId) => tabs.get(handle)?.threadId === threadId,
    threads: () => new Set(Array.from(tabs.values(), (tab) => tab.threadId)),
    hasViewers: () => Array.from(tabs.values()).some((tab) => tab.viewers.size > 0),
  };
});
