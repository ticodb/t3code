import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { act } from "react";
import { expect, it } from "vite-plus/test";
import { renderHook } from "../../../test/renderHook";
import { useBrwsrrrBrowserView } from "./useBrwsrrrBrowserView";

it("shows the brwsrrr picture only on screen and offers Show in brwsrrr for a Mac server", async () => {
  const environmentId = EnvironmentId.make("env-1");
  const threadId = ThreadId.make("thread-1");
  const fronted: unknown[] = [];
  const stopped: unknown[] = [];
  const props: Parameters<typeof useBrwsrrrBrowserView>[0] = {
    environmentId,
    threadId,
    tabId: "brwsrrr-p1",
    state: "live",
    visible: true,
    mac: true,
    canFront: true,
    canStop: true,
    front: async (target: unknown) => {
      fronted.push(target);
      return AsyncResult.success("hidden" as const);
    },
    stop: async (target: unknown) => {
      stopped.push(target);
      return AsyncResult.success(undefined);
    },
    alert: () => {
      throw new Error("Unexpected browser error");
    },
  };
  await using screen = await renderHook(
    (input: typeof props) => useBrwsrrrBrowserView(input),
    props,
  );

  expect(screen.current.label).toBe("Agent tab in brwsrrr");
  expect(screen.current.picture).toMatchObject({ tabId: "brwsrrr-p1", interactive: false });
  expect(screen.current.frontButton?.label).toBe("Show in brwsrrr");
  await act(async () => screen.current.frontButton?.onPress());
  expect(fronted).toEqual([{ environmentId, input: { threadId, tabId: "brwsrrr-p1" } }]);
  expect(screen.current.status).toBe(
    "brwsrrr's agent window is hidden while the laptop lid is closed.",
  );
  await act(async () => screen.current.stopButton?.onPress());
  expect(stopped).toEqual([{ environmentId, input: { threadId } }]);

  await screen.rerender({ ...props, state: "stopped" });
  expect(screen.current.stopButton?.disabled).toBe(true);
  expect(screen.current.status).toBe(
    "Agent stopped in brwsrrr. Send a message in this thread to let it use brwsrrr again.",
  );
  expect(screen.current.picture).not.toBeNull();

  await screen.rerender({ ...props, state: "disconnected" });
  expect(screen.current.frontButton?.disabled).toBe(true);
  expect(screen.current.stopButton?.disabled).toBe(true);
  expect(screen.current.picture).not.toBeNull();

  await screen.rerender({ ...props, state: "closed", closedByAgent: true });
  expect(screen.current.frontButton).toBeNull();
  expect(screen.current.stopButton).toBeNull();
  expect(screen.current.picture).toBeNull();
  expect(screen.current.status).toBe("The agent closed this tab in brwsrrr.");

  await screen.rerender({ ...props, visible: false, mac: false });
  expect(screen.current.frontButton).toBeNull();
  expect(screen.current.picture).toBeNull();
});
