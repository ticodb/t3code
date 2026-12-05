import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const { front, stop } = vi.hoisted(() => ({
  front: vi.fn(async (_input: unknown) => ({ _tag: "Success", value: "hidden" })),
  stop: vi.fn(async (_input: unknown) => ({ _tag: "Success" })),
}));

vi.mock("react-native", () => ({
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({
    label,
    disabled,
    onPress,
  }: {
    label: string;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("../../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => true }));
vi.mock("../../state/preview", () => ({
  previewEnvironment: {
    frontBrwsrrr: { cmd: front, permissionAtom: () => true },
    stopBrwsrrr: { cmd: stop, permissionAtom: () => true },
  },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: { cmd: unknown }) => command.cmd,
}));
vi.mock("./PreviewStreamWebView", () => ({
  PreviewStreamWebView: ({ tabId, interactive }: { tabId: string; interactive: boolean }) => (
    <div data-tab-id={tabId} data-interactive={interactive} />
  ),
}));

import { BrwsrrrBrowserView } from "./BrwsrrrBrowserView";

it("shows the brwsrrr picture only on screen and offers Show in brwsrrr for a Mac server", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  const root = createRoot(container);
  const environmentId = EnvironmentId.make("env-1");
  const threadId = ThreadId.make("thread-1");
  const show = (options?: Partial<React.ComponentProps<typeof BrwsrrrBrowserView>>) =>
    act(() =>
      root.render(
        <BrwsrrrBrowserView
          environmentId={environmentId}
          threadId={threadId}
          tabId="brwsrrr-p1"
          title="Example"
          state="live"
          visible
          mac
          background="#fff"
          {...options}
        />,
      ),
    );
  const button = (label: string) =>
    Array.from(container.querySelectorAll("button")).find((entry) => entry.textContent === label);

  try {
    show();
    expect(container.textContent).toContain("Agent tab in brwsrrr");
    expect(
      container.querySelector('[data-tab-id="brwsrrr-p1"]')?.getAttribute("data-interactive"),
    ).toBe("false");
    await act(async () => button("Show in brwsrrr")?.click());
    expect(front).toHaveBeenCalledWith({ environmentId, input: { threadId, tabId: "brwsrrr-p1" } });
    expect(container.textContent).toContain(
      "brwsrrr's agent window is hidden while the laptop lid is closed.",
    );
    await act(async () => button("Stop agent")?.click());
    expect(stop).toHaveBeenCalledWith({ environmentId, input: { threadId } });

    show({ state: "stopped" });
    expect(button("Stop agent")?.disabled).toBe(true);
    expect(container.textContent).toContain(
      "Agent stopped in brwsrrr. Send a message in this thread to let it use brwsrrr again.",
    );
    expect(container.querySelector("[data-tab-id]")).not.toBeNull();

    show({ state: "disconnected" });
    expect(button("Show in brwsrrr")?.disabled).toBe(true);
    expect(button("Stop agent")?.disabled).toBe(true);
    expect(container.querySelector("[data-tab-id]")).not.toBeNull();

    show({ state: "closed", closedByAgent: true });
    expect(button("Show in brwsrrr")).toBeUndefined();
    expect(button("Stop agent")).toBeUndefined();
    expect(container.querySelector("[data-tab-id]")).toBeNull();
    expect(container.textContent).toContain("The agent closed this tab in brwsrrr.");

    show({ visible: false, mac: false });
    expect(button("Show in brwsrrr")).toBeUndefined();
    expect(container.querySelector("[data-tab-id]")).toBeNull();
  } finally {
    act(() => root.unmount());
  }
});
