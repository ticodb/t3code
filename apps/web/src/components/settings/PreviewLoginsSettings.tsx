import { useAtomValue } from "@effect/atom-react";
import {
  AuthProvidersManageScope,
  normalizePreviewLoginOrigin,
  type EnvironmentId,
  type PreviewLogin,
  type T3fillLoginEntry,
} from "@t3tools/contracts";
import * as Redacted from "effect/Redacted";
import { AsyncResult } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { useId, useState, type SubmitEvent } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { previewEnvironment } from "../../state/preview";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Label } from "../ui/label";
import { Spinner } from "../ui/spinner";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { T3fillImportDialog } from "./T3fillImportDialog";

export function PreviewLoginsSettings() {
  const gt = useGT();
  const { connectedEnvironments } = useSettingsScope();
  const environments = connectedEnvironments.filter((entry) => entry.serverConfig?.previewLogins);
  if (environments.length === 0) {
    return (
      <SettingsSection id="browser-logins" title={gt`Logins`}>
        <SettingsRow title={<T>Connect to an environment that supports saved logins.</T>} />
      </SettingsSection>
    );
  }
  return environments.map((environment, index) => (
    <EnvironmentLoginsSettings
      key={environment.environmentId}
      environmentId={environment.environmentId}
      supportsT3fillImport={environment.serverConfig?.previewT3fillImport === true}
      sectionId={index === 0 ? "browser-logins" : undefined}
      title={
        environments.length === 1 ? gt`Logins` : gt`Logins on ${{ environment: environment.label }}`
      }
    />
  ));
}

type LoginAction =
  | { readonly kind: "add" }
  | { readonly kind: "edit" | "remove"; readonly login: PreviewLogin }
  | { readonly kind: "import"; readonly entries: ReadonlyArray<T3fillLoginEntry> };

function EnvironmentLoginsSettings({
  environmentId,
  sectionId,
  supportsT3fillImport,
  title,
}: {
  readonly environmentId: EnvironmentId;
  readonly sectionId?: string | undefined;
  readonly supportsT3fillImport: boolean;
  readonly title: string;
}) {
  const gt = useGT();
  const [action, setAction] = useState<LoginAction | null>(null);
  const canRead = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canAdd = useAtomValue(previewEnvironment.addLogin.permissionAtom(environmentId));
  const canEdit = useAtomValue(previewEnvironment.updateLogin.permissionAtom(environmentId));
  const canRemove = useAtomValue(previewEnvironment.removeLogin.permissionAtom(environmentId));
  const canImport = useAtomValue(
    previewEnvironment.importT3fillLogins.permissionAtom(environmentId),
  );
  const logins = useEnvironmentQuery(
    canRead ? previewEnvironment.logins({ environmentId, input: {} }) : null,
  );
  const t3fill = useEnvironmentQuery(
    canRead && supportsT3fillImport
      ? previewEnvironment.t3fillLogins({ environmentId, input: {} })
      : null,
  );
  const t3fillEntries = t3fill.data?.available ? t3fill.data.entries : [];
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);

  return (
    <SettingsSection
      id={sectionId}
      title={title}
      headerAction={
        <div className="flex flex-wrap justify-end gap-2">
          {canImport && t3fillEntries.length > 0 ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setAction({ kind: "import", entries: t3fillEntries })}
            >
              <T>Import from t3fill</T>
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            disabled={!canAdd}
            onClick={() => setAction({ kind: "add" })}
          >
            <T>Add login</T>
          </Button>
        </div>
      }
    >
      {!canRead ? (
        <SettingsRow title={<T>This connection lacks permission to manage saved logins.</T>} />
      ) : logins.error !== null ? (
        <SettingsRow
          title={<T>Could not load saved logins.</T>}
          control={
            <Button size="sm" variant="outline" onClick={logins.refresh}>
              <T>Retry</T>
            </Button>
          }
        />
      ) : logins.data === null ? (
        <SettingsRow
          title={
            <span role="status">
              <T>Loading logins</T>
            </span>
          }
        />
      ) : logins.data.length === 0 ? (
        <SettingsRow
          title={<T>No saved logins yet.</T>}
          description={<T>Saved logins fill sign-in forms in the preview browser.</T>}
        />
      ) : (
        logins.data.map((login) => (
          <SettingsRow
            key={login.id}
            title={<span className="wrap-anywhere select-text">{login.label ?? login.origin}</span>}
            description={
              <span className="block wrap-anywhere select-text">
                {login.label === undefined ? null : <span className="block">{login.origin}</span>}
                <span className="block">{login.username}</span>
                <span className="block">
                  {login.lastUsedAt === null
                    ? gt`Never used`
                    : gt`Last used ${{ date: formatDateTimeTimestamp(login.lastUsedAt, timestampFormat) }}`}
                </span>
              </span>
            }
            control={
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!canEdit}
                  onClick={() => setAction({ kind: "edit", login })}
                >
                  <T>Edit</T>
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!canRemove}
                  onClick={() => setAction({ kind: "remove", login })}
                >
                  <T>Delete</T>
                </Button>
              </div>
            }
          />
        ))
      )}
      {action?.kind === "import" ? (
        <T3fillImportDialog
          environmentId={environmentId}
          entries={action.entries}
          allowed={canImport}
          onClose={() => setAction(null)}
        />
      ) : action?.kind === "remove" ? (
        <DeleteLoginDialog
          environmentId={environmentId}
          login={action.login}
          allowed={canRemove}
          onClose={() => setAction(null)}
        />
      ) : action !== null ? (
        <PreviewLoginDialog
          environmentId={environmentId}
          login={action.kind === "edit" ? action.login : undefined}
          allowed={action.kind === "add" ? canAdd : canEdit}
          onClose={() => setAction(null)}
        />
      ) : null}
    </SettingsSection>
  );
}

const sensitiveCommandOptions = { reportFailure: false, reportDefect: false };

export function PreviewLoginDialog({
  environmentId,
  login,
  website,
  allowed,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly login?: PreviewLogin | undefined;
  readonly website?: string;
  readonly allowed: boolean;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const id = useId();
  const [showPassword, setShowPassword] = useState(false);
  const [invalidWebsite, setInvalidWebsite] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const add = useAtomCommand(previewEnvironment.addLogin, sensitiveCommandOptions);
  const update = useAtomCommand(previewEnvironment.updateLogin, sensitiveCommandOptions);

  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !allowed) return;
    setError(null);
    const form = event.currentTarget;
    const values = new FormData(form);
    const origin = normalizePreviewLoginOrigin(String(values.get("website") ?? ""));
    if (origin === null) {
      setInvalidWebsite(true);
      const website = form.elements.namedItem("website");
      if (website instanceof HTMLInputElement) website.focus();
      return;
    }
    const username = String(values.get("username") ?? "").trim();
    if (!username) {
      setError(gt`Enter a username.`);
      return;
    }
    const password = String(values.get("password") ?? "");
    const label = String(values.get("label") ?? "").trim();
    const matchSubdomains = values.has("matchSubdomains");
    setBusy(true);
    setShowPassword(false);
    const result = login
      ? await update({
          environmentId,
          input: {
            id: login.id,
            origin,
            username,
            matchSubdomains,
            label: label || null,
            ...(password ? { password: Redacted.make(password) } : {}),
          },
        })
      : await add({
          environmentId,
          input: {
            origin,
            username,
            matchSubdomains,
            password: Redacted.make(password),
            ...(label ? { label } : {}),
          },
        });
    if (AsyncResult.isSuccess(result)) {
      onClose();
    } else {
      setBusy(false);
      setError(gt`Could not save the login. Try again.`);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup showCloseButton={false}>
        <form onSubmit={save} autoComplete="off" className="flex min-h-0 flex-col">
          <DialogHeader>
            <DialogTitle>{login ? gt`Edit login` : gt`Add login`}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-website`}>
                <T>Website</T>
              </Label>
              <Input
                id={`${id}-website`}
                name="website"
                inputMode="url"
                placeholder="https://app.example.com"
                defaultValue={login?.origin ?? website}
                aria-required="true"
                aria-invalid={invalidWebsite}
                aria-describedby={invalidWebsite ? `${id}-website-error` : undefined}
                onChange={() => setInvalidWebsite(false)}
              />
              {invalidWebsite ? (
                <p id={`${id}-website-error`} role="alert" className="text-sm text-destructive">
                  <T>Enter a full address like https://app.example.com</T>
                </p>
              ) : null}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-username`}>
                <T>Username</T>
              </Label>
              <Input
                id={`${id}-username`}
                name="username"
                defaultValue={login?.username}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-password`}>
                <T>Password</T>
              </Label>
              <InputGroup>
                <InputGroupInput
                  id={`${id}-password`}
                  name="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="new-password"
                  spellCheck={false}
                  autoCapitalize="none"
                  aria-describedby={login ? `${id}-password-hint` : undefined}
                  required={!login}
                />
                <InputGroupAddon align="inline-end">
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => setShowPassword((value) => !value)}
                  >
                    {showPassword ? gt`Hide password` : gt`Show password`}
                  </Button>
                </InputGroupAddon>
              </InputGroup>
              {login ? (
                <p id={`${id}-password-hint`} className="text-sm text-muted-foreground">
                  <T>Leave empty to keep the current password</T>
                </p>
              ) : null}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-label`}>
                <T>Label (optional)</T>
              </Label>
              <Input id={`${id}-label`} name="label" defaultValue={login?.label} />
            </div>
            <div className="flex items-center gap-2">
              <Checkbox
                id={`${id}-subdomains`}
                name="matchSubdomains"
                aria-labelledby={`${id}-subdomains-label`}
                defaultChecked={login?.matchSubdomains ?? false}
              />
              <Label id={`${id}-subdomains-label`} htmlFor={`${id}-subdomains`}>
                <T>Also match subdomains</T>
              </Label>
            </div>
            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={!allowed || busy}>
              {busy ? <Spinner /> : null}
              <T>Save login</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

function DeleteLoginDialog({
  environmentId,
  login,
  allowed,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly login: PreviewLogin;
  readonly allowed: boolean;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const remove = useAtomCommand(previewEnvironment.removeLogin, sensitiveCommandOptions);

  async function deleteLogin() {
    if (busy || !allowed) return;
    setFailed(false);
    setBusy(true);
    const result = await remove({ environmentId, input: { id: login.id } });
    setBusy(false);
    if (AsyncResult.isSuccess(result)) onClose();
    else setFailed(true);
  }

  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            <T>Delete login?</T>
          </AlertDialogTitle>
          <AlertDialogDescription>
            {gt`The saved login for ${{ username: login.username }} on ${{ website: login.origin }} will be deleted.`}
          </AlertDialogDescription>
          {failed ? (
            <p role="alert" className="text-sm text-destructive">
              <T>Could not delete the login. Try again.</T>
            </p>
          ) : null}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button variant="destructive" disabled={!allowed || busy} onClick={deleteLogin}>
            {busy ? <Spinner /> : null}
            <T>Delete login</T>
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
