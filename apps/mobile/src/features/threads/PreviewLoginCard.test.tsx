import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { PreviewLoginApprovalForm } from "./PreviewLoginCard";

vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Pressable: ({
    children,
    onPress,
    disabled,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    disabled?: boolean;
  }) => (
    <button type="button" role="radio" onClick={onPress} disabled={disabled}>
      {children}
    </button>
  ),
}));
vi.mock("gt-react-native", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react-native")>();
  const sourceGT = await gt.getGT();
  return { ...gt, useGT: () => sourceGT };
});
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({
    label,
    onPress,
    disabled,
  }: {
    label: string;
    onPress: () => void;
    disabled?: boolean;
  }) => (
    <button type="button" disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("../../state/preview", () => ({ previewEnvironment: {} }));
vi.mock("../../state/query", () => ({ useEnvironmentQuery: vi.fn() }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: vi.fn() }));

it("submits the selected account and allows a failed approval to be declined", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const onAnswer = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    act(() =>
      root.render(
        <PreviewLoginApprovalForm
          login={{
            origin: "https://app.example.test",
            username: null,
            outcome: "pending",
            logins: [
              { id: "alice", username: "alice" },
              { id: "bob", username: "bob" },
            ],
          }}
          onAnswer={onAnswer}
        />,
      ),
    );
    const button = (label: string) =>
      [...container.querySelectorAll("button")].find((element) => element.textContent === label)!;
    expect(button("Fill and sign in").disabled).toBe(true);
    act(() => button("alice").click());
    await act(async () => button("Fill and sign in").click());
    expect(onAnswer).toHaveBeenNthCalledWith(1, "once", "alice");
    expect(container.textContent).toContain("Could not send your decision. Try again.");
    await act(async () => button("Don't fill").click());
    expect(onAnswer).toHaveBeenNthCalledWith(2, "deny", undefined);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
