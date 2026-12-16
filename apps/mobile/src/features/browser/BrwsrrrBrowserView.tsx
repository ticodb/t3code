import { useAtomValue } from "@effect/atom-react";
import type { BrwsrrrPreviewState, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useMessages } from "gt-react-native";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { previewEnvironment } from "../../state/preview";
import { useAtomCommand } from "../../state/use-atom-command";
import { PreviewStreamWebView } from "./PreviewStreamWebView";
import { useBrwsrrrBrowserView } from "./useBrwsrrrBrowserView";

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
  const front = useAtomCommand(previewEnvironment.frontBrwsrrr);
  const stop = useAtomCommand(previewEnvironment.stopBrwsrrr);
  const canFront = useAtomValue(previewEnvironment.frontBrwsrrr.permissionAtom(environmentId));
  const canStop = useAtomValue(previewEnvironment.stopBrwsrrr.permissionAtom(environmentId));
  const view = useBrwsrrrBrowserView({
    environmentId,
    threadId,
    tabId,
    state,
    closedByAgent,
    visible,
    mac,
    canFront,
    canStop,
    front,
    stop,
    alert: Dialog.alert,
    resolve,
  });

  return (
    <View className="flex-1" style={{ backgroundColor: background }}>
      <View className="gap-2 border-b border-secondary-border px-3 py-2">
        <AppText className="text-sm font-t3-medium text-foreground">{view.label}</AppText>
        {title ? (
          <AppText numberOfLines={1} className="text-xs text-foreground-muted">
            {title}
          </AppText>
        ) : null}
        {view.frontButton || view.stopButton ? (
          <View className="flex-row flex-wrap gap-2">
            {view.frontButton ? <Button tone="secondary" {...view.frontButton} /> : null}
            {view.stopButton ? <Button tone="secondary" {...view.stopButton} /> : null}
          </View>
        ) : null}
      </View>
      {view.status ? (
        <AppText
          accessibilityLiveRegion="polite"
          className="px-3 py-2 text-sm text-foreground-muted"
        >
          {view.status}
        </AppText>
      ) : null}
      {view.picture ? (
        <View className={state === "live" ? "flex-1" : "flex-1 opacity-50"}>
          <PreviewStreamWebView {...view.picture} background={background} />
        </View>
      ) : null}
    </View>
  );
}
