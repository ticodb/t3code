import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  OrchestrationV2TurnItem,
  PreviewAgentLoginCard,
  PreviewAgentLoginChoice,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react";
import { KeyRoundIcon } from "lucide-react";
import { useId, useState } from "react";

import { previewEnvironment } from "../../state/preview";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { WorkLogRow } from "./WorkLog";

export function PreviewLoginCard({
  item,
  environmentId,
  local,
}: {
  readonly item: Extract<OrchestrationV2TurnItem, { type: "preview_login" }>;
  readonly environmentId: EnvironmentId;
  readonly local: boolean;
}) {
  const gt = useGT();
  const canOperate = useAtomValue(
    previewEnvironment.answerAgentLogin.permissionAtom(environmentId),
  );
  const { origin, username, outcome, grantOffered } = item.login;
  const state = useEnvironmentQuery(
    local && canOperate && (outcome === "pending" || grantOffered)
      ? previewEnvironment.agentLoginState({ environmentId, input: { threadId: item.threadId } })
      : null,
  ).data;
  const answer = useAtomCommand(previewEnvironment.answerAgentLogin);
  const revoke = useAtomCommand(previewEnvironment.revokeAgentLogin);
  const [revoking, setRevoking] = useState(false);
  const [revokeFailed, setRevokeFailed] = useState(false);
  const request = { threadId: item.threadId, requestId: item.id };
  if (outcome === "pending" && state?.pending.includes(item.id)) {
    return (
      <PreviewLoginApprovalForm
        login={item.login}
        onAnswer={async (decision, loginId) => {
          const result = await answer({
            environmentId,
            input: {
              ...request,
              decision,
              ...(loginId === undefined ? {} : { loginId }),
            },
          });
          return AsyncResult.isSuccess(result) && result.value;
        }}
      />
    );
  }
  const granted = state?.grants.includes(item.id) === true;
  const label =
    outcome === "filled"
      ? gt`Filled login for ${{ origin }}`
      : outcome === "failed"
        ? gt`Could not fill login for ${{ origin }}`
        : outcome === "notApproved"
          ? gt`Sign-in request closed for ${{ origin }}`
          : gt`Sign-in requested for ${{ origin }}`;
  return (
    <WorkLogRow
      data-v2-item-type={item.type}
      icon={<KeyRoundIcon className="size-3.5 text-icon-muted" aria-hidden />}
      wrapLabel
      label={
        granted && username !== null ? (
          <>
            {label}
            <br />
            {gt`Allowed in this thread as ${{ username }}`}
          </>
        ) : (
          label
        )
      }
      trailing={
        granted ? (
          <Button
            size="sm-multiline"
            variant="outline"
            disabled={revoking}
            onClick={async () => {
              setRevoking(true);
              const result = await revoke({ environmentId, input: request });
              setRevoking(false);
              setRevokeFailed(!AsyncResult.isSuccess(result));
            }}
          >{gt`Stop allowing`}</Button>
        ) : null
      }
    >
      {granted && revokeFailed ? (
        <p role="alert" className="text-sm text-destructive-foreground">
          {gt`Could not revoke sign-in approval. Try again.`}
        </p>
      ) : null}
    </WorkLogRow>
  );
}

export function PreviewLoginApprovalForm({
  login,
  onAnswer,
}: {
  readonly login: PreviewAgentLoginCard;
  readonly onAnswer: (decision: PreviewAgentLoginChoice, loginId?: string) => Promise<boolean>;
}) {
  const gt = useGT();
  const titleId = useId();
  const accountId = useId();
  const [selection, setSelection] = useState<string | undefined>(
    login.logins.length === 1 ? login.logins[0]?.id : undefined,
  );
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const { origin, username } = login;
  const decide = async (decision: PreviewAgentLoginChoice) => {
    setBusy(true);
    setFailed(false);
    if (await onAnswer(decision, decision === "deny" ? undefined : selection)) return;
    setBusy(false);
    setFailed(true);
  };
  return (
    <section
      aria-labelledby={titleId}
      data-v2-item-type="preview_login"
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-border/60 bg-card p-4"
    >
      <div className="min-w-0 space-y-1">
        <p id={titleId} className="text-sm font-medium wrap-anywhere text-foreground">
          {gt`Sign in to ${{ origin }}?`}
        </p>
        <p className="text-sm wrap-anywhere text-muted-foreground">
          {username === null
            ? gt`Your agent wants to fill a saved login and sign in.`
            : gt`Your agent wants to fill the login for ${{ username }} and sign in.`}
        </p>
      </div>
      {login.logins.length > 1 ? (
        <fieldset disabled={busy} className="min-w-0">
          <legend className="mb-2 text-sm text-muted-foreground">{gt`Saved login`}</legend>
          <div className="space-y-2">
            {login.logins.map(({ id, username, label }) => (
              <label key={id} className="flex min-w-0 items-center gap-2 text-sm wrap-anywhere">
                <input
                  type="radio"
                  name={accountId}
                  value={id}
                  checked={selection === id}
                  onChange={() => setSelection(id)}
                  className="size-4 shrink-0 accent-primary"
                />
                <span>
                  {username}
                  {label ? ` · ${label}` : ""}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}
      <div className="flex flex-wrap gap-2" aria-busy={busy}>
        <Button
          size="sm-multiline"
          disabled={busy || selection === undefined}
          onClick={() => void decide("once")}
        >
          {gt`Fill and sign in`}
        </Button>
        <Button
          size="sm-multiline"
          variant="outline"
          disabled={busy || selection === undefined}
          onClick={() => void decide("thread")}
        >
          {gt`Allow for this thread`}
        </Button>
        <Button
          size="sm-multiline"
          variant="ghost"
          disabled={busy}
          onClick={() => void decide("deny")}
        >
          {gt`Don't fill`}
        </Button>
      </div>
      {failed ? (
        <p role="alert" className="text-sm text-destructive-foreground">
          {gt`Could not send your decision. Try again.`}
        </p>
      ) : null}
    </section>
  );
}
