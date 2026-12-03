import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  OrchestrationV2ProjectedTurnItem,
  PreviewAgentLoginCard,
  PreviewAgentLoginChoice,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { previewEnvironment } from "../../state/preview";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";

export function PreviewLoginCard({
  projectedItem,
  environmentId,
}: {
  readonly projectedItem: OrchestrationV2ProjectedTurnItem;
  readonly environmentId: EnvironmentId;
}) {
  const { item, visibility } = projectedItem;
  if (item.type !== "preview_login") return null;
  return <LoginCard item={item} local={visibility === "local"} environmentId={environmentId} />;
}

function LoginCard({
  item,
  local,
  environmentId,
}: {
  readonly item: Extract<OrchestrationV2ProjectedTurnItem["item"], { type: "preview_login" }>;
  readonly local: boolean;
  readonly environmentId: EnvironmentId;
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
  const stopAllowing = async () => {
    setRevoking(true);
    const result = await revoke({ environmentId, input: request });
    setRevoking(false);
    setRevokeFailed(!AsyncResult.isSuccess(result));
  };
  return (
    <View className="mb-3 gap-1 px-1">
      <Text className="font-sans text-sm text-foreground-muted">{label}</Text>
      {granted && username !== null ? (
        <>
          <Text className="font-sans text-sm text-foreground-muted">{gt`Allowed in this thread as ${{ username }}`}</Text>
          <Button
            size="compact"
            label={gt`Stop allowing`}
            disabled={revoking}
            onPress={() => void stopAllowing()}
          />
        </>
      ) : null}
      {granted && revokeFailed ? (
        <Text accessibilityRole="alert" className="font-sans text-sm text-danger-foreground">
          {gt`Could not revoke sign-in approval. Try again.`}
        </Text>
      ) : null}
    </View>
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
    <View className="mb-3 gap-3 rounded-xl border border-line bg-card p-4">
      <View className="gap-1">
        <Text accessibilityRole="header" className="font-t3-medium text-sm text-foreground">
          {gt`Sign in to ${{ origin }}?`}
        </Text>
        <Text className="font-sans text-sm text-foreground-muted">
          {username === null
            ? gt`Your agent wants to fill a saved login and sign in.`
            : gt`Your agent wants to fill the login for ${{ username }} and sign in.`}
        </Text>
      </View>
      {login.logins.length > 1 ? (
        <View accessibilityRole="radiogroup" accessibilityLabel={gt`Saved login`}>
          {login.logins.map(({ id, username, label }) => (
            <Pressable
              key={id}
              accessibilityRole="radio"
              accessibilityState={{ checked: selection === id, disabled: busy }}
              className="min-h-[44px] flex-row items-center gap-2 py-2"
              disabled={busy}
              onPress={() => setSelection(id)}
            >
              <View className="size-4 shrink-0 items-center justify-center rounded-full border border-foreground-muted">
                {selection === id ? <View className="size-2 rounded-full bg-foreground" /> : null}
              </View>
              <Text className="min-w-0 flex-1 font-sans text-sm text-foreground">
                {username}
                {label ? ` · ${label}` : ""}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      <View className="gap-2" accessibilityState={{ busy }}>
        <Button
          fullWidth
          tone="primary"
          label={gt`Fill and sign in`}
          disabled={busy || selection === undefined}
          onPress={() => void decide("once")}
        />
        <Button
          fullWidth
          label={gt`Allow for this thread`}
          disabled={busy || selection === undefined}
          onPress={() => void decide("thread")}
        />
        <Button
          fullWidth
          tone="text"
          label={gt`Don't fill`}
          disabled={busy}
          onPress={() => void decide("deny")}
        />
      </View>
      {failed ? (
        <Text accessibilityRole="alert" className="font-sans text-sm text-danger-foreground">
          {gt`Could not send your decision. Try again.`}
        </Text>
      ) : null}
    </View>
  );
}
