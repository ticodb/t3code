import {
  BRWSRRR_TAB_PREFIX,
  PreviewTabId,
  type BrowserNavigationTarget,
  type PreviewAutomationClickInput,
  type PreviewAutomationDragInput,
  type PreviewAutomationEvaluateInput,
  type PreviewAutomationHoverInput,
  type PreviewAutomationNavigateInput,
  type PreviewAutomationOpenInput,
  type PreviewAutomationOperation,
  type PreviewAutomationPressInput,
  type PreviewAutomationRequest,
  type PreviewAutomationScrollInput,
  type PreviewAutomationSelectInput,
  type PreviewAutomationSnapshotInput,
  type PreviewAutomationStatus,
  type PreviewAutomationTypeInput,
  type PreviewAutomationWaitForInput,
} from "@t3tools/contracts";
import { normalizePreviewUrl } from "@t3tools/shared/preview";

import { BrwsrrrWireError, type BrwsrrrSocket } from "./BrwsrrrSocket.ts";

export const supportedOperations = [
  "status",
  "open",
  "navigate",
  "snapshot",
  "click",
  "type",
  "press",
  "scroll",
  "hover",
  "select",
  "drag",
  "evaluate",
  "waitFor",
  "close",
] as const satisfies ReadonlyArray<PreviewAutomationOperation>;

const refRequired = "Take a snapshot and use one of its refs.";
export const stoppedMessage = "Stopped from brwsrrr. The agent's browser session ended.";

type Fields = Record<string, unknown>;

function record(value: unknown): Fields {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Fields)
    : {};
}

const str = (value: unknown) => (typeof value === "string" ? value : undefined);
const num = (value: unknown) => (typeof value === "number" ? value : 0);
const list = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);

export const toTabId = (handle: string) => PreviewTabId.make(BRWSRRR_TAB_PREFIX + handle);

export const fromTabId = (id: PreviewTabId) => {
  if (!id.startsWith(BRWSRRR_TAB_PREFIX)) throw new BrwsrrrWireError({ code: "no_such_tab" });
  return id.slice(BRWSRRR_TAB_PREFIX.length);
};

const tabStatus = (fields: Fields = {}, visible = false): PreviewAutomationStatus => ({
  available: true,
  visible,
  tabId: typeof fields.tab === "string" ? toTabId(fields.tab) : null,
  url: str(fields.url) ?? null,
  title: str(fields.title) ?? null,
  loading: fields.loading === true,
  ...(typeof fields.mine === "boolean"
    ? {
        control: {
          owner: fields.mine ? ("agent" as const) : ("human" as const),
          ownedByCaller: fields.mine,
          generation: 0,
        },
      }
    : {}),
});

function formatNode(node: Fields) {
  const role = str(node.role) ?? "generic";
  const name = str(node.name);
  const handle = str(node.element);
  const flags = ["disabled", "checked", "expanded", "selected", "pressed", "filled", "redacted"]
    .filter((flag) => node[flag] === true)
    .map((flag) => `[${flag}]`);
  return [
    `- ${role}`,
    ...(name ? [JSON.stringify(name)] : []),
    ...(typeof node.level === "number" ? [`[level=${node.level}]`] : []),
    ...flags,
    ...(handle ? [`[ref=${handle}]`] : []),
  ].join(" ");
}

function urlFor(address: string) {
  try {
    return normalizePreviewUrl(address);
  } catch {
    throw new BrwsrrrWireError({ code: "not_allowed_address" });
  }
}

type EnvironmentPort = Extract<BrowserNavigationTarget, { kind: "environment-port" }>;

function environmentUrl(target: EnvironmentPort) {
  const path = target.path ?? "";
  return `${target.protocol ?? "http"}://localhost:${target.port}${path.startsWith("/") || path === "" ? path : `/${path}`}`;
}

export async function run(
  socket: BrwsrrrSocket,
  request: PreviewAutomationRequest,
  title: string,
  tab: string | undefined,
  refs: Map<string, ReadonlyMap<string, Fields>>,
) {
  const deadline = performance.now() + request.timeoutMs;
  const remaining = () => {
    const timeoutMs = Math.ceil(deadline - performance.now());
    if (timeoutMs <= 0) throw new BrwsrrrWireError({ code: "timeout" });
    return timeoutMs;
  };
  const call = (verb: string, args: Fields = {}) => {
    const timeoutMs = remaining();
    return socket.request(
      verb,
      { thread: { id: request.threadId, title }, tab, timeoutMs, ...args },
      timeoutMs + 250,
    );
  };
  const status = () => socket.request("status", {}, remaining());
  const latestRef = (locator: string | undefined, selector?: string) => {
    const handle = locator?.replace(/^aria-ref=/, "");
    const node = tab && handle && refs.get(tab)?.get(handle);
    if (selector !== undefined || !node) throw new BrwsrrrWireError({ code: "stale_handle" });
    return { handle: handle!, node };
  };
  const pointer = (input: PreviewAutomationClickInput | PreviewAutomationHoverInput) =>
    input.locator !== undefined || input.selector !== undefined
      ? { handle: latestRef(input.locator, input.selector).handle }
      : { x: input.x, y: input.y };

  if (request.operation === "status") {
    const grant = await status();
    const tabs = list((await call("tabs")).tabs).map(record);
    const current =
      tab === undefined
        ? tabs.find((item) => item.mine === true)
        : tabs.find((item) => item.tab === tab);
    return {
      ...tabStatus(current, current?.mine === true && grant.display === "builtin"),
      tabs: tabs.flatMap((item) =>
        typeof item.tab === "string"
          ? [
              {
                tabId: toTabId(item.tab),
                url: str(item.url) ?? null,
                owner: item.mine === true ? ("agent" as const) : ("human" as const),
                ownedByCaller: item.mine === true,
              },
            ]
          : [],
      ),
    };
  }
  if (request.operation === "open") {
    const input = request.input as PreviewAutomationOpenInput & { target?: EnvironmentPort };
    const front = input.open ?? input.show ?? true;
    const reuse = input.reuseExistingTab !== false && tab !== undefined;
    const url = input.target
      ? environmentUrl(input.target)
      : input.url === undefined
        ? undefined
        : urlFor(input.url);
    if (!reuse) {
      if (input.profileId !== undefined)
        throw new BrwsrrrWireError({ code: "profile_not_supported" });
      if (url === undefined) throw new BrwsrrrWireError({ code: "url_required" });
      const opened = await call("open", { tab: undefined, url, front });
      return tabStatus(opened, front);
    }
    const info =
      url === undefined
        ? list((await call("tabs")).tabs)
            .map(record)
            .find((item) => item.tab === tab)
        : await call("go", { url });
    if (!info) throw new BrwsrrrWireError({ code: "no_such_tab" });
    if (front) await call("front");
    return tabStatus(info, front);
  }

  if (tab === undefined) throw new BrwsrrrWireError({ code: "no_such_tab" });
  switch (request.operation) {
    case "navigate": {
      const { url, target } = request.input as PreviewAutomationNavigateInput;
      refs.delete(tab);
      if (target?.kind === "back" || target?.kind === "forward" || target?.kind === "reload") {
        return tabStatus(await call(target.kind));
      }
      const address =
        target?.kind === "environment-port"
          ? environmentUrl(target)
          : (url ?? (target?.kind === "url" ? target.url : undefined));
      if (address === undefined) throw new BrwsrrrWireError({ code: "url_required" });
      return tabStatus(await call("go", { url: urlFor(address) }));
    }
    case "snapshot": {
      const input = request.input as PreviewAutomationSnapshotInput;
      const page = await call("read", { max_nodes: 300, max_text: 20_000 });
      const nodes = list(page.nodes).map(record);
      refs.set(
        tab,
        new Map(
          nodes.flatMap((node) =>
            typeof node.element === "string" ? [[node.element, node] as const] : [],
          ),
        ),
      );
      const viewport = record(page.viewport);
      const metadata = {
        url: str(page.url) ?? "",
        title: str(page.title) ?? "",
        loading: false,
        visibleText: str(page.text) ?? "",
        accessibilityTree: nodes.map(formatNode).join("\n"),
        consoleEntries: [],
        networkEntries: [],
        actionTimeline: [],
      };
      if (input.pixelsRequired === false) {
        return {
          ...metadata,
          screenshot: { width: num(viewport.width), height: num(viewport.height) },
        };
      }
      const shot = await call("shot");
      if (typeof shot.png !== "string") throw new BrwsrrrWireError({ code: "invalid_response" });
      return {
        ...metadata,
        screenshot: {
          mimeType: "image/png" as const,
          data: shot.png,
          width: num(shot.width),
          height: num(shot.height),
        },
      };
    }
    case "click": {
      const input = request.input as PreviewAutomationClickInput;
      await call("click", { ...pointer(input), button: input.button, count: input.clickCount });
      return {};
    }
    case "hover": {
      await call("hover", pointer(request.input as PreviewAutomationHoverInput));
      return {};
    }
    case "select": {
      const { locator, selector, values } = request.input as PreviewAutomationSelectInput;
      return {
        selected: (await call("select", { handle: latestRef(locator, selector).handle, values }))
          .selected,
      };
    }
    case "drag": {
      const { source, target } = request.input as PreviewAutomationDragInput;
      await call("drag", { from: latestRef(source).handle, to: latestRef(target).handle });
      return {};
    }
    case "type": {
      const { locator, selector, text, clear } = request.input as PreviewAutomationTypeInput;
      const handle =
        locator === undefined && selector === undefined
          ? undefined
          : latestRef(locator, selector).handle;
      await call("type", { text, handle, clear: clear ?? false });
      return {};
    }
    case "press": {
      const { key, modifiers = [] } = request.input as PreviewAutomationPressInput;
      const parts = key.split("+");
      const combo = [...modifiers, ...parts.slice(0, -1)].map((part) => part.toLowerCase());
      if (
        combo.some((part) => ["cmd", "command", "ctrl", "control", "meta", "mod"].includes(part))
      ) {
        throw new BrwsrrrWireError({ code: "blocked_keys" });
      }
      await call("press", { key, modifiers: modifiers.map((part) => part.toLowerCase()) });
      return {};
    }
    case "scroll": {
      const { locator, selector, deltaX, deltaY } = request.input as PreviewAutomationScrollInput;
      await call(
        "scroll",
        locator !== undefined || selector !== undefined
          ? { handle: latestRef(locator, selector).handle }
          : { dx: deltaX, dy: deltaY },
      );
      return {};
    }
    case "evaluate": {
      const { expression, awaitPromise } = request.input as PreviewAutomationEvaluateInput;
      if (awaitPromise === false) throw new BrwsrrrWireError({ code: "await_required" });
      return (await call("eval", { script: expression })).result;
    }
    case "waitFor": {
      const { locator, selector, text, urlIncludes } =
        request.input as PreviewAutomationWaitForInput;
      const node =
        locator === undefined && selector === undefined
          ? undefined
          : latestRef(locator, selector).node;
      const result = await call("wait_for", {
        text,
        url: urlIncludes,
        role: node?.role,
        name: node?.name,
      });
      return { ...tabStatus(result), met: result.met, waitedMs: result.waitedMs };
    }
    case "close":
      await call("close");
      refs.delete(tab);
      return { tabId: null };
    default:
      throw new BrwsrrrWireError({ code: "unsupported" });
  }
}

export function messageFor(error: BrwsrrrWireError) {
  switch (error.code) {
    case "stopped":
      return stoppedMessage;
    case "stale_handle":
      return refRequired;
    case "not_your_tab":
      return "This tab belongs to someone else. Open a tab for this thread.";
    case "no_such_tab":
      return "Open a tab in brwsrrr first, or pass one of its tab IDs.";
    case "blocked_keys":
      return "brwsrrr blocks Command and Control shortcuts. Use a key without those modifiers.";
    case "url_required":
    case "not_allowed_address":
      return "Provide an HTTP or HTTPS URL without a username or password.";
    case "profile_not_supported":
      return "brwsrrr uses its active Space. Omit profileId to open a tab there.";
    case "await_required":
      return "brwsrrr waits for promises. Set awaitPromise to true or omit it.";
    case "busy":
      return "brwsrrr is busy. Try again after the current action finishes.";
    case "timeout":
      return "brwsrrr did not finish in time. Check the tab before trying again.";
    case "hidden_or_covered":
      return "The page or element is out of view or covered. Take a fresh snapshot.";
    case "too_large":
      return "The request or result is too large. Try a smaller input or result.";
    case "bad_request":
      return "brwsrrr could not run that action. Check the arguments and try again.";
    default:
      return "brwsrrr could not complete the request. Check the tab and try again.";
  }
}
