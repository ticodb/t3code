import {
  agentRoleId,
  isManagedSettingPath,
  MAX_AGENT_ROLES,
  type AgentRole,
  type ModelSelection,
  type ServerProvider,
  type UnifiedSettings,
} from "@t3tools/contracts";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useRef, useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { mergeEnvironmentSettings } from "../../hooks/useSettings";
import { getAppModelOptionsForInstance } from "../../modelSelection";
import { providerInstanceEntriesFor, type ProviderInstanceEntry } from "../../providerInstances";
import { useEnvironmentProviders } from "../../state/environments";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import {
  changeAgentRoles,
  newAgentRole,
  roleModelLabel,
  roleModelStatus,
  scopedRoleRows,
} from "./RolesSettings.logic";
import { RoleModelNotices, RoleSettingsRow, type RoleModelNotice } from "./RoleSettingsRow";
import { planScopedSettingsPatch } from "./scopedSettings";
import { useSearchableSetting } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  scrollToSettingsTarget,
  SettingResetButton,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import {
  useClearScopedSettings,
  useRunScopedSettingsPlan,
  useScopedSettingSource,
  useScopedSettingsMixed,
  useScopedSettingsWriteAllowed,
  useUpdateScopedSettings,
} from "./useScopedSettings";
import { useScopedModelDisabledReason } from "./useScopedModelAvailability";

export function RolesSettings(props: {
  readonly primaryModel: ModelSelection | null;
  readonly mixedPrimaryModel: boolean;
  readonly primaryModelNote: string | null;
  readonly settings: UnifiedSettings;
  readonly providers: readonly ServerProvider[];
  readonly entries: readonly ProviderInstanceEntry[];
}) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const { scope, target, targets, connectedEnvironments } = useSettingsScope();
  const canWrite = useScopedSettingsWriteAllowed();
  const mixed = useScopedSettingsMixed(["agentRoles"]);
  const source = useScopedSettingSource(["agentRoles"]);
  const update = useUpdateScopedSettings();
  const clear = useClearScopedSettings();
  const run = useRunScopedSettingsPlan();
  const navigate = useNavigate();
  const providersByEnvironment = useEnvironmentProviders();
  const modelDisabledReason = useScopedModelDisabledReason(props.settings, props.entries);
  const now = Date.parse(`${useNowMinute()}Z`);
  const draftNumber = useRef(0);
  const [draft, setDraft] = useState<{ role: AgentRole; key: string } | null>(null);
  const [rowIdentity, setRowIdentity] = useState<
    ReadonlyMap<string, { key: string; renamedFrom?: string }>
  >(() => new Map());

  const roles = props.settings.agentRoles;
  const rows = scopedRoleRows(roles, targets);
  const editorRows = draft ? [...rows, { id: "", role: draft.role, mixed: false }] : rows;
  const isProjectScope = scope.kind === "project" || scope.kind === "checkout";
  const roleEditingDisabled =
    !canWrite ||
    mixed ||
    connectedEnvironments.some((environment) =>
      isManagedSettingPath(environment.serverConfig?.managedPolicy, "agentRoles"),
    );
  const catalogues = targets.map((candidate) => {
    const providers = providersByEnvironment.get(candidate.environmentId) ?? EMPTY_SERVER_PROVIDERS;
    return {
      candidate,
      entries: providerInstanceEntriesFor(providers, candidate.settings, candidate.projectId),
      settings: mergeEnvironmentSettings(candidate.settings, props.settings),
    };
  });
  const mixedLabel = gt({ context: "values differ across targets" })`Mixed`;

  const save = (next: readonly AgentRole[], onFailed?: () => void) => {
    if (next === roles || roleEditingDisabled) return;
    update(
      { agentRoles: next },
      {
        ...(onFailed ? { onFailed } : {}),
        onSettled: (result) => {
          if (isProjectScope && source === "environment" && result.savedEnvironmentCount > 0) {
            toastManager.add({
              type: "success",
              title: gt`Project roles saved`,
              description: gt`Copied the environment roles into this project.`,
            });
          }
        },
      },
    );
  };

  const reset = () => {
    setDraft(null);
    setRowIdentity(new Map());
    update(
      { agentRoles: [] },
      {
        onSettled: ({ savedEnvironments }) => {
          const previous = new Map(
            savedEnvironments
              .filter(({ previous }) => previous.agentRoles.length > 0)
              .map(({ environmentId, previous }) => [environmentId, previous.agentRoles]),
          );
          if (previous.size === 0) return;
          const toastId = toastManager.add({
            type: "success",
            title: gt`Roles reset`,
            actionProps: {
              children: gt`Undo`,
              onClick: () => {
                toastManager.close(toastId);
                void run(connectedEnvironments, (environments) => {
                  const serverWrites = environments.flatMap((environment) => {
                    const agentRoles = previous.get(environment.environmentId);
                    if (!agentRoles) return [];
                    return planScopedSettingsPatch(scope, [environment], { agentRoles })
                      .serverWrites;
                  });
                  return {
                    clientPatch: {},
                    hasClientWrite: false,
                    serverWrites,
                    unavailableReason: null,
                  };
                });
              },
            },
          });
        },
      },
    );
  };

  const noticesFor = (id: string): RoleModelNotice[] =>
    catalogues.flatMap(({ candidate, entries, settings }) => {
      const role = candidate.settings.agentRoles.find((role) => agentRoleId(role.name) === id);
      if (!role) return [];
      return (
        [
          ["model", role.modelSelection],
          ["fallback", role.fallbackModelSelection],
        ] as const
      ).flatMap(([field, selection]) => {
        if (!selection) return [];
        const entry = entries.find(({ instanceId }) => instanceId === selection.instanceId);
        const turnedOffForProject =
          candidate.projectId !== null &&
          candidate.settings.projectSettingsOverrides[candidate.projectId]?.providerInstances?.[
            selection.instanceId
          ]?.enabled === false;
        const status = roleModelStatus({
          selection,
          entry,
          turnedOffForProject,
          isCustomModel:
            entry !== undefined &&
            getAppModelOptionsForInstance(settings, entry).some(
              (option) =>
                option.slug === selection.model && option.isCustom && !option.isUnavailable,
            ),
          now,
        });
        if (!status) return [];
        return [
          {
            key: JSON.stringify([candidate.environmentId, candidate.projectId, field]),
            field,
            status,
            environment: targets.length > 1 ? candidate.label : null,
            provider: entry?.displayName ?? selection.instanceId,
            model:
              entry?.models.find(({ slug }) => slug === selection.model)?.name ?? selection.model,
          },
        ];
      });
    });

  const primaryEntry = props.entries.find(
    ({ instanceId }) => instanceId === props.primaryModel?.instanceId,
  );
  const primaryLimit =
    props.primaryModel && primaryEntry?.enabled && primaryEntry.isAvailable
      ? exhaustedUsageWindow(primaryEntry.snapshot, now, props.primaryModel.model)
      : undefined;
  return (
    <SettingsSection id="roles" title={setting("roles").title} hideTitle>
      <SettingsRow
        serverScoped
        settingKeys={["agentRoles"]}
        title={setting("roles").title}
        description={gt`Set a model, effort and optional fallback for each role.`}
        status={
          mixed
            ? gt`Roles differ across the selected scopes. Select one environment or checkout to edit its roles.`
            : null
        }
        resetAction={
          rows.length > 0 ? (
            <SettingResetButton ariaLabel={gt`Reset roles to default`} onClick={reset} />
          ) : null
        }
        onResetOverride={() => {
          setDraft(null);
          setRowIdentity(new Map());
          clear(["agentRoles"]);
        }}
        control={
          <Button
            size="sm"
            variant="outline"
            disabled={
              roleEditingDisabled ||
              draft !== null ||
              props.mixedPrimaryModel ||
              roles.length >= MAX_AGENT_ROLES ||
              props.primaryModel === null
            }
            onClick={() => {
              if (!props.primaryModel) return;
              const role = newAgentRole(roles, props.primaryModel);
              if (!role) return;
              draftNumber.current += 1;
              setDraft({ role, key: `draft:${draftNumber.current}` });
            }}
          >
            <PlusIcon />
            {gt`Add role`}
          </Button>
        }
      />
      <SettingsRow
        title={
          <span className="flex flex-wrap items-baseline gap-x-2">
            {gt({ context: "project manager role" })`PM`}
            <span className="text-xs font-normal text-muted-foreground">{gt`main thread`}</span>
          </span>
        }
        description={gt`The model the main thread runs on.`}
        status={
          props.mixedPrimaryModel
            ? null
            : (props.primaryModelNote ??
              (primaryLimit && primaryEntry && props.primaryModel ? (
                <RoleModelNotices
                  timestampFormat={props.settings.timestampFormat}
                  notices={[
                    {
                      key: "pm",
                      field: "model",
                      status: { kind: "out-of-usage", resetsAt: primaryLimit.resetsAt },
                      environment: null,
                      provider: primaryEntry.displayName,
                      model:
                        primaryEntry.models.find(({ slug }) => slug === props.primaryModel?.model)
                          ?.name ?? props.primaryModel.model,
                    },
                  ]}
                />
              ) : null))
        }
        control={
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 @min-[32rem]/settings-row:justify-end">
            <span className="min-w-0 text-xs text-foreground [overflow-wrap:anywhere]">
              {props.mixedPrimaryModel
                ? mixedLabel
                : props.primaryModel
                  ? roleModelLabel(props.primaryModel, primaryEntry)
                  : gt`No providers available`}
            </span>
            <Button
              size="compact"
              variant="link"
              onClick={() => scrollToSettingsTarget("default-model")}
            >
              {gt`Change in New threads`}
            </Button>
          </div>
        }
      />
      {editorRows.length === 0 ? (
        <SettingsRow title={gt`No roles yet`} />
      ) : (
        editorRows.map(({ role, id, mixed: mixedRow }, index) => (
          <RoleSettingsRow
            key={(id === "" ? draft?.key : rowIdentity.get(id)?.key) ?? `saved:${id}`}
            role={role}
            roleId={id}
            roles={roles}
            mixed={mixedRow}
            disabled={roleEditingDisabled || (id === "" && roles.length >= MAX_AGENT_ROLES)}
            first={index === 0}
            last={index >= rows.length - 1}
            draft={id === ""}
            renamedFrom={rowIdentity.get(id)?.renamedFrom}
            notices={noticesFor(id)}
            modelPicker={{
              environmentId: target?.environmentId ?? null,
              settings: props.settings,
              entries: props.entries,
              providers: props.providers,
              modelDisabledReason,
              onOpenProviderSetup: (instanceId) => {
                if (!target) return;
                void navigate({
                  to: "/settings/providers",
                  search: { environmentId: target.environmentId, instanceId },
                });
              },
            }}
            onChange={(change) => {
              if (id === "" && draft) {
                if (change === "remove") setDraft(null);
                if (typeof change === "string") return;
                const next = { ...draft.role, ...change };
                if (change.name === undefined) {
                  setDraft({ ...draft, role: next });
                  return;
                }
                setRowIdentity((previous) =>
                  new Map(previous).set(agentRoleId(next.name), { key: draft.key }),
                );
                setDraft(null);
                save([...roles, next], () => setDraft({ ...draft, role: next }));
                return;
              }
              if (typeof change !== "string" && change.name !== undefined) {
                const nextId = agentRoleId(change.name);
                if (nextId !== id) {
                  setRowIdentity((previous) => {
                    const next = new Map(previous);
                    const key = next.get(id)?.key ?? `saved:${id}`;
                    next.delete(id);
                    next.set(nextId, { key, renamedFrom: id });
                    return next;
                  });
                }
              } else if (change === "remove") {
                setRowIdentity((previous) => {
                  const next = new Map(previous);
                  next.delete(id);
                  return next;
                });
              }
              save(changeAgentRoles(roles, id, change));
            }}
          />
        ))
      )}
    </SettingsSection>
  );
}
