import { useAtomValue } from "@effect/atom-react";
import { normalizePreviewLoginOrigin, type ScopedThreadRef } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react";
import { KeyRound } from "lucide-react";
import { useState } from "react";

import { PreviewLoginDialog } from "~/components/settings/PreviewLoginsSettings";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuTrigger,
} from "~/components/ui/menu";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Spinner } from "~/components/ui/spinner";
import { useDeadlinePassed } from "~/hooks/useDeadline";
import { cn } from "~/lib/utils";
import { previewEnvironment } from "~/state/preview";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

export function PreviewFillLoginButton({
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
  const canAdd = useAtomValue(previewEnvironment.addLogin.permissionAtom(environmentId));
  const matching = useEnvironmentQuery(
    canFill && origin && !loading
      ? previewEnvironment.matchingLogins({ environmentId, input: { threadId, tabId, origin } })
      : null,
  );
  const fill = useAtomCommand(previewEnvironment.fillLogin);
  const [addWebsite, setAddWebsite] = useState<string | null>(null);
  const [filling, setFilling] = useState(false);
  const [status, setStatus] = useState<{ text: string; expires: number } | null>(null);
  const expired = useDeadlinePassed(status?.expires ?? null);
  if (!canFill || !origin) return null;
  const logins = matching.data ?? [];
  const single = logins.length === 1 ? logins[0] : undefined;
  const host = new URL(origin).host;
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

  const button = (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      aria-label={label}
      aria-busy={filling}
      disabled={loading || filling || (matching.isPending && !matching.data)}
      onClick={single ? () => void fillLogin(single.id) : undefined}
    >
      {filling ? <Spinner /> : <KeyRound className={logins.length ? "text-primary" : undefined} />}
    </Button>
  );

  return (
    <>
      <span className="relative flex shrink-0">
        {single ? (
          <SharedTooltipTrigger render={button} label={label} />
        ) : (
          <Menu>
            <SharedTooltipTrigger render={<MenuTrigger render={button} />} label={label} />
            <MenuPopup align="end">
              {matching.error ? (
                <MenuItem onClick={matching.refresh}>{gt`Retry loading saved logins`}</MenuItem>
              ) : logins.length ? (
                logins.map((login) => (
                  <MenuItem key={login.id} onClick={() => void fillLogin(login.id)}>
                    <span className="grid min-w-0">
                      <span className="truncate">{login.label ?? origin}</span>
                      <span className="truncate text-xs text-muted-foreground">
                        {login.username}
                      </span>
                    </span>
                  </MenuItem>
                ))
              ) : (
                <MenuGroup>
                  <MenuGroupLabel>{gt`No saved login for ${{ host }}`}</MenuGroupLabel>
                  {canAdd ? (
                    <MenuItem onClick={() => setAddWebsite(origin)}>{gt`Add login`}</MenuItem>
                  ) : null}
                </MenuGroup>
              )}
            </MenuPopup>
          </Menu>
        )}
        <span
          role="status"
          aria-hidden={expired || undefined}
          className={cn(
            status
              ? "pointer-events-none absolute top-full right-0 z-10 mt-1 w-max max-w-56 rounded-md border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-sm transition-opacity motion-reduce:transition-none"
              : "sr-only",
            expired && "opacity-0",
          )}
        >
          {filling ? label : (status?.text ?? null)}
        </span>
      </span>
      {addWebsite ? (
        <PreviewLoginDialog
          environmentId={environmentId}
          website={addWebsite}
          allowed={canAdd}
          onClose={() => setAddWebsite(null)}
        />
      ) : null}
    </>
  );
}
