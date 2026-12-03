import { useAtomValue } from "@effect/atom-react";
import { normalizePreviewLoginOrigin, type ScopedThreadRef } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { ActionSheetIOS, Platform, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import * as Dialog from "../../components/ui/Dialog";
import { Menu } from "../../components/ui/Menu";
import { useDeadlinePassed } from "../../lib/clock";
import { previewEnvironment } from "../../state/preview";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";

export function BrowserFillLoginButton({
  threadRef: { environmentId, threadId },
  tabId,
  url,
  loading = false,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly tabId: string;
  readonly url: string;
  readonly loading?: boolean;
}) {
  const gt = useGT();
  const origin = normalizePreviewLoginOrigin(url);
  const canFill = useAtomValue(previewEnvironment.fillLogin.permissionAtom(environmentId));
  const matching = useEnvironmentQuery(
    canFill && origin && !loading
      ? previewEnvironment.matchingLogins({ environmentId, input: { threadId, tabId, origin } })
      : null,
  );
  const fill = useAtomCommand(previewEnvironment.fillLogin);
  const [filling, setFilling] = useState(false);
  const [status, setStatus] = useState<{ text: string; expires: number } | null>(null);
  const expired = useDeadlinePassed(status?.expires ?? null);
  if (!canFill || !origin) return null;
  const host = new URL(origin).host;
  const logins = matching.data ?? [];
  const label = gt`Fill login`;

  async function fillLogin(loginId: string) {
    if (filling) return;
    setFilling(true);
    setStatus(null);
    const result = await fill({ environmentId, input: { threadId, tabId, loginId } });
    setFilling(false);
    const expires = Date.now() + 4_000;
    if (AsyncResult.isSuccess(result)) {
      setStatus({ text: result.value.submitted ? gt`Signed in` : gt`Filled`, expires });
      return;
    }
    const error =
      result._tag === "Failure" ? Option.getOrNull(Cause.findErrorOption(result.cause)) : null;
    const text =
      error?._tag === "PreviewFillLoginError" && error.reason === "originMismatch"
        ? gt`This login is for ${{ origin: error.origin ?? "" }}`
        : error?._tag === "PreviewFillLoginError" && error.reason === "noLoginForm"
          ? gt`No sign-in form found on this page`
          : error?._tag === "PreviewFillLoginError" && error.reason === "recording"
            ? gt`Stop recording before filling a login.`
            : gt`Could not fill the login. Try again.`;
    if (error?._tag === "PreviewLoginError" && error.reason === "notFound") matching.refresh();
    setStatus({ text, expires });
  }

  function press() {
    if (matching.error) {
      matching.refresh();
      return;
    }
    const first = logins[0];
    if (!first) {
      Dialog.alert(gt`No saved login for ${{ host }}. Add logins on desktop or web.`);
    } else if (logins.length === 1) {
      void fillLogin(first.id);
    } else if (Platform.OS === "ios") {
      ActionSheetIOS.showActionSheetWithOptions(
        {
          title: label,
          options: [
            ...logins.map((login) => `${login.label ?? origin}\n${login.username}`),
            gt`Cancel`,
          ],
          cancelButtonIndex: logins.length,
        },
        (index) => {
          const login = logins[index];
          if (login) void fillLogin(login.id);
        },
      );
    }
  }

  const button = (
    <ControlPill
      icon={{ ios: "key", android: "key" }}
      variant={logins.length ? "primary" : "circle"}
      iconNode={filling ? <AppActivityIndicator size="small" /> : undefined}
      disabled={loading || filling || (matching.isPending && !matching.data)}
      accessibilityLabel={label}
      onPress={Platform.OS === "ios" || logins.length < 2 ? press : undefined}
    />
  );

  return (
    <View className="relative">
      {Platform.OS !== "ios" && logins.length > 1 && !filling ? (
        <Menu
          accessible
          accessibilityRole="button"
          accessibilityLabel={label}
          actions={logins.map((login) => ({
            id: login.id,
            title: login.label ?? origin,
            subtitle: login.username,
          }))}
          onPressAction={({ nativeEvent }) => void fillLogin(nativeEvent.event)}
        >
          {button}
        </Menu>
      ) : (
        button
      )}
      {status && !expired ? (
        <AppText
          accessibilityLiveRegion="polite"
          pointerEvents="none"
          className="absolute top-full right-0 z-10 mt-1 w-44 rounded-md bg-sheet-solid px-2 py-1 text-xs text-foreground"
        >
          {status.text}
        </AppText>
      ) : null}
    </View>
  );
}
