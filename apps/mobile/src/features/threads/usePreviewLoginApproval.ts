import type { PreviewAgentLoginCard, PreviewAgentLoginChoice } from "@t3tools/contracts";
import { msg } from "gt-react-native";
import { useState } from "react";

const failureMessage = msg("Could not send your decision. Try again.");

export function usePreviewLoginApproval(
  logins: PreviewAgentLoginCard["logins"],
  onAnswer: (decision: PreviewAgentLoginChoice, loginId?: string) => Promise<boolean>,
) {
  const [selection, setSelection] = useState<string | undefined>(
    logins.length === 1 ? logins[0]?.id : undefined,
  );
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function decide(decision: PreviewAgentLoginChoice) {
    setBusy(true);
    setFailed(false);
    if (await onAnswer(decision, decision === "deny" ? undefined : selection)) return;
    setBusy(false);
    setFailed(true);
  }

  return {
    selection,
    setSelection,
    busy,
    canFill: !busy && selection !== undefined,
    failure: failed ? failureMessage : null,
    decide,
  };
}
