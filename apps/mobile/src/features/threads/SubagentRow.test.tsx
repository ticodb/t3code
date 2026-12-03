import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { SubagentRow } from "./SubagentRow";

type Children = { children?: ReactNode };

vi.mock("react-native", () => ({ View: ({ children }: Children) => <div>{children}</div> }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: Children) => <span>{children}</span>,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ProviderIcon", () => ({
  ProviderIcon: () => null,
  ProviderInstanceIcon: () => null,
}));
vi.mock("../../state/entities", () => ({
  useEnvironmentServerConfig: () => null,
  useProject: () => null,
  useThreadShell: () => null,
}));
vi.mock("./useMessageTimeFormatter", () => ({
  useMessageTimeFormatter: () => () => "8:00 PM",
}));

it("explains the delegated task's model fallback", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  const root = createRoot(container);
  using _cleanup = { [Symbol.dispose]: () => act(() => root.unmount()) };
  act(() =>
    root.render(
      <SubagentRow
        environmentId={EnvironmentId.make("env")}
        subagent={{
          threadId: ThreadId.make("parent"),
          childThreadId: ThreadId.make("child"),
          model: "gpt-5.4",
          driver: ProviderDriverKind.make("codex"),
          providerInstanceId: ProviderInstanceId.make("codex"),
          title: "Audit the checkout",
          prompt: "Audit the checkout",
          status: "completed",
          result: "Checked the files",
          roleFallback: {
            model: "GPT-5.4",
            provider: "Claude",
            resetsAt: "2026-12-03T20:00:00.000Z",
          },
        }}
        elapsed={null}
      />,
    ),
  );

  expect(container.textContent).toContain(
    "Using GPT-5.4 because Claude is out of usage until 8:00 PM.",
  );
});
