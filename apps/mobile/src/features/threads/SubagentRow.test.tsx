import { roleUsageFallbackLabel } from "@t3tools/client-runtime/state/subagent-display";
import { expect, it } from "vite-plus/test";
import { mSource as m } from "gt-react-native";

it("explains the delegated task's model fallback", () => {
  const fallback = {
    model: "GPT-5.4",
    provider: "Claude",
    resetsAt: "2026-12-03T20:00:00.000Z",
  };
  expect(roleUsageFallbackLabel(fallback, "8:00 PM", m)).toBe(
    "Using GPT-5.4 because Claude is out of usage until 8:00 PM.",
  );
});
