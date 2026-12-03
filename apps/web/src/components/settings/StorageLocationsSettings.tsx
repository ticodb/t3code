import type {
  EnvironmentId,
  ServerSettings,
  StorageLocationKind,
  StorageLocationsStatus,
} from "@t3tools/contracts";
import { AuthOrchestrationReadScope, storageLocationKinds } from "@t3tools/contracts";
import {
  storageLocationForVolume,
  storageLocationStatusText,
  storageVolumeSummary,
} from "@t3tools/client-runtime/storage-locations";
import { resolvePastedPath } from "@t3tools/shared/path";
import { useGT, useLocale, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

function configuredPath(settings: ServerSettings, kind: StorageLocationKind) {
  return kind === "worktrees" ? settings.worktreesDirectory : settings.storageLocations[kind];
}

function StorageLocationRow({
  kind,
  label,
  saved,
  mixed,
  environmentId,
  nativePicker,
  status,
  save,
}: {
  readonly kind: StorageLocationKind;
  readonly label: string;
  readonly saved: string;
  readonly mixed: boolean;
  readonly environmentId: EnvironmentId | null;
  readonly nativePicker: boolean;
  readonly status: StorageLocationsStatus["locations"][number] | undefined;
  readonly save: (value: string, onFailed?: () => void) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const messages = useMessages();
  const input = useRef<HTMLInputElement>(null);
  const draft = useRef("");
  const edited = useRef(false);
  const [choosing, setChoosing] = useState(false);
  const [picking, setPicking] = useState(false);
  const {
    data: volumes,
    isPending,
    error,
  } = useEnvironmentQuery(
    choosing && environmentId !== null
      ? serverEnvironment.storageVolumes({ environmentId, input: {} })
      : null,
  );
  const volume = status?.volume;
  const slow = volume?.network && (kind === "worktrees" || kind === "temp" || kind === "caches");
  const info = storageLocationStatusText(status, locale, messages);
  const handleChoose = async () => {
    const picker = nativePicker ? window.desktopBridge?.pickFolder : undefined;
    if (!picker) {
      setChoosing(true);
      return;
    }
    setPicking(true);
    try {
      const selected = await picker(saved ? { initialPath: saved } : undefined);
      if (selected) save(selected);
    } catch {
      setChoosing(true);
    }
    setPicking(false);
  };
  return (
    <SettingsRow
      serverScoped
      id={kind === "worktrees" ? "storage-worktrees-location" : undefined}
      title={label}
      mixed={mixed}
      managedPaths={[kind === "worktrees" ? "worktreesDirectory" : `storageLocations.${kind}`]}
      description={
        kind === "logs"
          ? gt`Applies after the server restarts.`
          : kind === "temp"
            ? gt`Cursor cloud agents and OpenCode 2 use their own temp folders.`
            : undefined
      }
      status={
        info || slow ? (
          <>
            {status?.available === false ? <span className="text-warning">{info}</span> : info}
            {slow ? <span className="block">{gt`Files are slower over the network.`}</span> : null}
          </>
        ) : undefined
      }
      resetAction={
        saved !== "" || mixed ? (
          <SettingResetButton
            ariaLabel={gt`Reset ${{ location: label }}`}
            onClick={() => save("")}
          />
        ) : undefined
      }
      control={
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <div className="min-w-32 flex-1">
            <Input
              key={saved}
              ref={input}
              aria-label={label}
              autoCapitalize="none"
              spellCheck={false}
              placeholder={mixed ? gt`Mixed` : gt`Default`}
              defaultValue={saved}
              onFocus={(event) => {
                draft.current = event.target.value;
              }}
              onChange={(event) => {
                edited.current = true;
                draft.current = resolvePastedPath(draft.current, event.target.value);
                event.target.value = draft.current;
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
              onBlur={(event) => {
                const value = event.currentTarget.value.trim();
                if (edited.current && (mixed || value !== saved)) {
                  save(value, () => {
                    if (input.current?.value.trim() === value) input.current.value = saved;
                  });
                }
                edited.current = false;
              }}
            />
          </div>
          <Button
            variant="outline"
            size="sm"
            disabled={environmentId === null || picking}
            aria-label={gt`Choose folder for ${{ location: label }}`}
            onClick={() => void handleChoose()}
          >
            {gt`Choose folder`}
          </Button>
          <Dialog open={choosing} onOpenChange={setChoosing}>
            <DialogPopup>
              <DialogHeader>
                <DialogTitle>{gt`Choose volume`}</DialogTitle>
                <DialogDescription>{gt`Select a volume to use a folder on that drive.`}</DialogDescription>
              </DialogHeader>
              <DialogPanel>
                <div className="grid gap-2">
                  {isPending ? <p role="status">{gt`Loading volumes`}</p> : null}
                  {error ? <p role="alert">{gt`Could not read volumes.`}</p> : null}
                  {volumes?.map((entry) => {
                    return (
                      <Button
                        key={entry.path}
                        variant="outline"
                        size="multiline"
                        onClick={() => {
                          setChoosing(false);
                          save(
                            storageLocationForVolume(kind, entry.path, status?.defaultVolumePath),
                          );
                        }}
                      >
                        <span className="min-w-0 wrap-anywhere">
                          {storageVolumeSummary(entry, locale, messages)}
                        </span>
                      </Button>
                    );
                  })}
                </div>
              </DialogPanel>
            </DialogPopup>
          </Dialog>
        </div>
      }
    />
  );
}

export function StorageLocationsSection() {
  const gt = useGT();
  const { scope, connectedEnvironments, targets } = useSettingsScope();
  const primary = usePrimaryEnvironmentId();
  const current = connectedEnvironments.length === 1 ? connectedEnvironments[0] : undefined;
  const environmentId = current?.environmentId ?? null;
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const supported =
    connectedEnvironments.length > 0 &&
    connectedEnvironments.every(
      (entry) => entry.serverConfig?.environment.capabilities.storageLocations === true,
    );
  const { data, refresh } = useEnvironmentQuery(
    supported && canRead && environmentId !== null
      ? serverEnvironment.storageLocations({ environmentId, input: {} })
      : null,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- check host drives when the window regains focus
  useEffect(() => {
    if (!supported || !canRead || environmentId === null) return;
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [supported, canRead, environmentId, refresh]);
  const settings = useScopedSettings();
  const update = useUpdateScopedSettings();
  const worktreesSupported =
    connectedEnvironments.length > 0 &&
    connectedEnvironments.every(
      (entry) => entry.serverConfig?.environment.capabilities.worktreesDirectory === true,
    );
  if ((!supported && !worktreesSupported) || scope.kind === "project" || scope.kind === "checkout")
    return null;
  const labels = {
    worktrees: gt`Worktrees`,
    scratch: gt`Scratch`,
    temp: gt`Agent temp files`,
    captures: gt`Captures`,
    logs: gt`Logs`,
    caches: gt`Caches`,
    emulators: gt`Emulators and simulators`,
  };
  const suggestion = settings.storageLocationSuggestionDismissed ? null : data?.suggestion;
  return (
    <SettingsSection id="storage-locations" title={gt`Locations`}>
      <p className="px-3 pt-3 text-sm text-muted-foreground sm:px-4">
        {gt`Changing a location doesn't move files already there.`}
      </p>
      {suggestion ? (
        <SettingsRow
          serverScoped
          settingKeys={["storageLocationSuggestionDismissed"]}
          title={gt`${{ name: suggestion.name }} has more free space than the internal disk.`}
          control={
            <Button
              variant="ghost"
              size="sm"
              onClick={() => update({ storageLocationSuggestionDismissed: true })}
            >{gt`Dismiss`}</Button>
          }
        />
      ) : null}
      {(supported ? storageLocationKinds : (["worktrees"] as const)).map((kind) => {
        const value = configuredPath(settings, kind);
        const mixed = targets.some((target) => configuredPath(target.settings, kind) !== value);
        return (
          <StorageLocationRow
            key={`${environmentId}:${kind}:${mixed}`}
            kind={kind}
            label={labels[kind]}
            saved={mixed ? "" : value}
            mixed={mixed}
            environmentId={supported && canRead ? environmentId : null}
            nativePicker={environmentId !== null && environmentId === primary}
            status={data?.locations.find((row) => row.kind === kind)}
            save={(next, onFailed) =>
              update(
                kind === "worktrees"
                  ? { worktreesDirectory: next }
                  : { storageLocations: { [kind]: next } },
                onFailed ? { onFailed } : undefined,
              )
            }
          />
        );
      })}
    </SettingsSection>
  );
}
