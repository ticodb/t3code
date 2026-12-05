import { useAtomValue } from "@effect/atom-react";
import { brwsrrrPreviewLabels as copy } from "@t3tools/client-runtime/preview/server-browser-stream";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { BrwsrrrPreviewState, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { previewEnvironment } from "../../state/preview";
import { useAtomCommand } from "../../state/use-atom-command";
import { PreviewStreamWebView } from "./PreviewStreamWebView";

export function BrwsrrrBrowserView({
  environmentId,
  threadId,
  tabId,
  title,
  state,
  closedByAgent,
  visible,
  mac,
  background,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly tabId: string;
  readonly title: string;
  readonly state: BrwsrrrPreviewState;
  readonly closedByAgent?: boolean;
  readonly visible: boolean;
  readonly mac: boolean;
  readonly background: string;
}) {
  const resolve = useMessages();
  const [hiddenDisplay, setHiddenDisplay] = useState(false);
  const [working, setWorking] = useState(false);
  const front = useAtomCommand(previewEnvironment.frontBrwsrrr);
  const stop = useAtomCommand(previewEnvironment.stopBrwsrrr);
  const canFront = useAtomValue(previewEnvironment.frontBrwsrrr.permissionAtom(environmentId));
  const canStop = useAtomValue(previewEnvironment.stopBrwsrrr.permissionAtom(environmentId));
  const closed = state === "closed";
  const status =
    state === "live"
      ? hiddenDisplay
        ? copy.hidden
        : undefined
      : closed && !closedByAgent
        ? copy.missing
        : copy[state];

  const reportFailure = <A, E>(result: AtomCommandResult<A, E>, title: string) => {
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      Dialog.alert(title, error instanceof Error ? error.message : undefined);
    }
  };

  return (
    <View className="flex-1" style={{ backgroundColor: background }}>
      <View className="gap-2 border-b border-secondary-border px-3 py-2">
        <AppText className="text-sm font-t3-medium text-foreground">
          {resolve(copy.picture)}
        </AppText>
        {title ? (
          <AppText numberOfLines={1} className="text-xs text-foreground-muted">
            {title}
          </AppText>
        ) : null}
        {!closed && (canStop || (mac && canFront)) ? (
          <View className="flex-row flex-wrap gap-2">
            {mac && canFront ? (
              <Button
                tone="secondary"
                label={resolve(copy.show)}
                disabled={state !== "live" || working}
                onPress={async () => {
                  setWorking(true);
                  const result = await front({ environmentId, input: { threadId, tabId } });
                  if (result._tag === "Success") setHiddenDisplay(result.value === "hidden");
                  else reportFailure(result, resolve(copy.show));
                  setWorking(false);
                }}
              />
            ) : null}
            {canStop ? (
              <Button
                tone="secondary"
                label={resolve(copy.stop)}
                disabled={state !== "live" || working}
                onPress={async () => {
                  setWorking(true);
                  const result = await stop({ environmentId, input: { threadId } });
                  reportFailure(result, resolve(copy.stop));
                  setWorking(false);
                }}
              />
            ) : null}
          </View>
        ) : null}
      </View>
      {status ? (
        <AppText
          accessibilityLiveRegion="polite"
          className="px-3 py-2 text-sm text-foreground-muted"
        >
          {resolve(status)}
        </AppText>
      ) : null}
      {visible && !closed ? (
        <View className={state === "live" ? "flex-1" : "flex-1 opacity-50"}>
          <PreviewStreamWebView
            environmentId={environmentId}
            threadId={threadId}
            tabId={tabId}
            interactive={false}
            brwsrrr={state}
            background={background}
          />
        </View>
      ) : null}
    </View>
  );
}
