import type { PreviewAgentLoginChoice } from "@t3tools/contracts";
import { act } from "react";
import { expect, it } from "vite-plus/test";
import { renderHook } from "../../../test/renderHook";
import { mSource as m } from "gt-react-native";
import { usePreviewLoginApproval } from "./usePreviewLoginApproval";

it("submits the selected account and allows a failed approval to be declined", async () => {
  const answers: Array<[PreviewAgentLoginChoice, string | undefined]> = [];
  const answer = async (decision: PreviewAgentLoginChoice, loginId?: string) => {
    answers.push([decision, loginId]);
    return decision === "deny";
  };
  const accounts = [
    { id: "alice", username: "alice" },
    { id: "bob", username: "bob" },
  ];
  await using screen = await renderHook(() => usePreviewLoginApproval(accounts, answer), undefined);

  expect(screen.current.canFill).toBe(false);
  await act(() => screen.current.setSelection("alice"));
  await act(() => screen.current.decide("once"));
  expect(answers).toEqual([["once", "alice"]]);
  expect(screen.current.failure && m(screen.current.failure)).toBe(
    "Could not send your decision. Try again.",
  );
  expect(screen.current.busy).toBe(false);
  await act(() => screen.current.decide("deny"));
  expect(answers).toEqual([
    ["once", "alice"],
    ["deny", undefined],
  ]);
});
