import {
  agentRoleId,
  type AgentRole,
  type EnvironmentId,
  type ModelSelection,
  type ProviderInstanceId,
  type ServerProvider,
  type TimestampFormat,
  type UnifiedSettings,
} from "@t3tools/contracts";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { useGT } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, Trash2Icon, TriangleAlertIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { getCustomModelOptionsByInstance } from "../../modelSelection";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { cn } from "../../lib/utils";
import { resolveModelPickerSelectedModel } from "../chat/ModelPickerContent";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { roleNameError, type roleModelStatus } from "./RolesSettings.logic";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME, SettingsRow } from "./settingsLayout";

const rolePickerTriggerClassName = cn(SETTINGS_PICKER_TRIGGER_CLASSNAME, "max-w-full");

interface RoleModelPickerContext {
  readonly environmentId: EnvironmentId | null;
  readonly settings: UnifiedSettings;
  readonly providers: readonly ServerProvider[];
  readonly entries: readonly ProviderInstanceEntry[];
  readonly modelDisabledReason: (instanceId: ProviderInstanceId, model: string) => string | null;
  readonly onOpenProviderSetup: (instanceId: ProviderInstanceId) => void;
}

export interface RoleModelNotice {
  readonly key: string;
  readonly field: "model" | "fallback";
  readonly status: NonNullable<ReturnType<typeof roleModelStatus>>;
  readonly environment: string | null;
  readonly provider: string;
  readonly model: string;
}

function RoleModelControl(props: {
  readonly label: string;
  readonly roleName: string;
  readonly selection: ModelSelection | null;
  readonly anchor: ModelSelection;
  readonly fallback?: boolean;
  readonly disabled: boolean;
  readonly context: RoleModelPickerContext;
  readonly onChange: (value: ModelSelection | null) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const { selection, anchor, context } = props;
  const shown = selection ?? anchor;
  const entry = context.entries.find(({ instanceId }) => instanceId === shown.instanceId);
  const modelLabel =
    props.roleName.trim() === ""
      ? props.label
      : props.fallback
        ? gt`Fallback model for ${{ role: props.roleName }}`
        : gt`Model for ${{ role: props.roleName }}`;
  const none = gt({ context: "no fallback model" })`None`;
  const modelOptions = getCustomModelOptionsByInstance(
    context.settings,
    context.providers,
    shown.instanceId,
    shown.model,
  );
  const selectedOption = resolveModelPickerSelectedModel({
    driverKind: entry?.driverKind,
    model: shown.model,
    options: modelOptions.get(shown.instanceId) ?? [],
  });
  const triggerLabel =
    selection === null
      ? none
      : selectedOption === undefined
        ? (entry?.models.find(({ slug }) => slug === shown.model)?.name ?? shown.model)
        : undefined;

  return (
    <div className="min-w-0 space-y-1.5">
      <span className="text-xs font-medium text-foreground">{props.label}</span>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <ProviderModelPicker
          environmentId={context.environmentId}
          activeInstanceId={shown.instanceId}
          model={shown.model}
          lockedProvider={null}
          instanceEntries={context.entries}
          modelOptionsByInstance={modelOptions}
          triggerClassName={rolePickerTriggerClassName}
          triggerAriaLabel={modelLabel}
          {...(triggerLabel === undefined ? {} : { triggerLabel })}
          disabled={props.disabled}
          open={open}
          onOpenChange={setOpen}
          getModelDisabledReason={context.modelDisabledReason}
          onOpenProviderSetup={context.onOpenProviderSetup}
          onInstanceModelChange={(instanceId, model) => {
            if (context.modelDisabledReason(instanceId, model) === null) {
              props.onChange(pickModelSelection(selection, instanceId, model));
            }
          }}
          footer={
            props.fallback ? (
              <div className="border-t border-border p-2">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={selection === null}
                  onClick={() => {
                    props.onChange(null);
                    setOpen(false);
                  }}
                >
                  {none}
                </Button>
              </div>
            ) : null
          }
        />
        {selection &&
        entry &&
        !props.disabled &&
        context.modelDisabledReason(selection.instanceId, selection.model) === null ? (
          <TraitsPicker
            provider={entry.driverKind}
            models={entry.models}
            model={selection.model}
            modelOptions={selection.options ?? []}
            allowPromptInjectedEffort={false}
            triggerClassName={rolePickerTriggerClassName}
            onModelOptionsChange={(options) =>
              props.onChange(createModelSelection(selection.instanceId, selection.model, options))
            }
          />
        ) : null}
      </div>
    </div>
  );
}

export function RoleModelNotices({
  notices,
  timestampFormat,
}: {
  readonly notices: readonly RoleModelNotice[];
  readonly timestampFormat: TimestampFormat;
}) {
  const gt = useGT();
  return notices.map(({ key, field, status, provider, model, environment }) => {
    const resetTime =
      status.kind === "out-of-usage" && status.resetsAt
        ? formatDateTimeTimestamp(status.resetsAt, timestampFormat)
        : null;
    const message =
      status.kind === "model-missing"
        ? gt`${{ model }} is no longer offered by ${{ provider }}. Pick another model.`
        : status.kind === "project-disabled"
          ? gt`${{ provider }} is turned off for this project.`
          : status.kind === "provider-unavailable"
            ? gt`${{ provider }} is not available on this environment.`
            : resetTime
              ? gt`${{ model }} is out of usage until ${{ resetTime }}.`
              : gt`${{ model }} is out of usage.`;
    const label = [environment, field === "fallback" ? gt`Fallback model` : null]
      .filter(Boolean)
      .join(" · ");
    return (
      <p
        key={key}
        className={status.kind === "model-missing" ? "text-destructive" : "text-warning-foreground"}
      >
        {label ? <span className="me-2 font-medium">{label}</span> : null}
        {message}
      </p>
    );
  });
}

export function RoleSettingsRow(props: {
  readonly role: AgentRole;
  readonly roleId: string;
  readonly roles: readonly AgentRole[];
  readonly mixed: boolean;
  readonly disabled: boolean;
  readonly first: boolean;
  readonly last: boolean;
  readonly draft: boolean;
  readonly renamedFrom: string | undefined;
  readonly notices: readonly RoleModelNotice[];
  readonly modelPicker: RoleModelPickerContext;
  readonly onChange: (change: Partial<AgentRole> | "up" | "down" | "remove") => void;
}) {
  const gt = useGT();
  const nameStatusId = useId();
  const descriptionId = useId();
  const removeButton = useRef<HTMLButtonElement>(null);
  const focusedName = useRef(false);
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const [descriptionDraft, setDescriptionDraft] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const { role, roleId } = props;
  const name = nameDraft ?? role.name;
  const draftId = agentRoleId(name);
  const nameError = roleNameError(props.roles, roleId, name);
  const needsName = props.draft && name.trim() === "";
  const invalidName = !needsName && nameError !== null;
  const previousId = draftId && draftId !== roleId ? roleId : props.renamedFrom;
  const nameStatus = needsName
    ? gt`Name the role to save it.`
    : nameError === "empty-id"
      ? gt`Enter a name with at least one letter A–Z or digit.`
      : nameError === "duplicate-id"
        ? gt`A role already uses the ID ${{ id: draftId }}.`
        : previousId
          ? gt`Agents that name ${{ id: previousId }} after the rename get the list of current roles.`
          : null;

  return (
    <SettingsRow
      title={
        <span className="flex flex-wrap items-center gap-2">
          <span className="w-64 min-w-0 max-w-full">
            <Input
              nativeInput
              size="compact"
              value={name}
              placeholder={gt`Role name, such as Reviewer`}
              aria-label={gt`Role name`}
              aria-invalid={invalidName}
              aria-describedby={nameStatus ? nameStatusId : undefined}
              disabled={props.disabled}
              ref={(input) => {
                if (input && props.draft && !focusedName.current && !props.disabled) {
                  focusedName.current = true;
                  input.focus();
                  input.select();
                }
              }}
              onChange={(event) => setNameDraft(event.currentTarget.value)}
              onBlur={(event) => {
                const value = event.currentTarget.value.trim();
                if (props.disabled || roleNameError(props.roles, roleId, value)) return;
                setNameDraft(null);
                if (props.draft || value !== role.name) props.onChange({ name: value });
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter") event.currentTarget.blur();
                if (event.key === "Escape") setNameDraft(null);
              }}
            />
          </span>
          {draftId ? (
            <code className="min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere]">
              {draftId}
            </code>
          ) : null}
        </span>
      }
      control={
        <div className="flex items-center gap-1">
          {props.mixed ? (
            <span className="me-1 text-xs text-muted-foreground">{gt({
              context: "values differ across targets",
            })`Mixed`}</span>
          ) : null}
          {!props.draft ? (
            <>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={gt`Move ${{ role: role.name }} up`}
                disabled={props.disabled || props.first}
                onClick={() => props.onChange("up")}
              >
                <ArrowUpIcon />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={gt`Move ${{ role: role.name }} down`}
                disabled={props.disabled || props.last}
                onClick={() => props.onChange("down")}
              >
                <ArrowDownIcon />
              </Button>
            </>
          ) : null}
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={props.draft ? gt`Discard role draft` : gt`Remove ${{ role: role.name }}`}
            aria-expanded={props.draft ? undefined : confirmRemove}
            ref={removeButton}
            disabled={!props.draft && props.disabled}
            onClick={() => {
              if (props.draft) props.onChange("remove");
              else setConfirmRemove(true);
            }}
          >
            <Trash2Icon />
          </Button>
        </div>
      }
    >
      <div className="space-y-3 py-3">
        <div className="space-y-1.5">
          <label
            htmlFor={descriptionId}
            className="text-xs font-medium text-foreground"
          >{gt`When to use`}</label>
          <Input
            nativeInput
            size="compact"
            id={descriptionId}
            value={descriptionDraft ?? role.description}
            placeholder={gt`When should an agent use this role?`}
            disabled={props.disabled}
            onChange={(event) => setDescriptionDraft(event.currentTarget.value)}
            onBlur={(event) => {
              const description = event.currentTarget.value
                .replace(/[\r\n\u2028\u2029]+/g, " ")
                .trim();
              setDescriptionDraft(null);
              if (!props.disabled && description !== role.description)
                props.onChange({ description });
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter") event.currentTarget.blur();
              if (event.key === "Escape") setDescriptionDraft(null);
            }}
          />
        </div>
        <div className="grid grid-cols-1 gap-3 @min-[32rem]/settings-row:grid-cols-2">
          <RoleModelControl
            label={gt`Model`}
            roleName={name}
            selection={role.modelSelection}
            anchor={role.modelSelection}
            context={props.modelPicker}
            disabled={props.disabled}
            onChange={(modelSelection) => {
              if (modelSelection) props.onChange({ modelSelection });
            }}
          />
          <RoleModelControl
            label={gt`Fallback`}
            roleName={name}
            selection={role.fallbackModelSelection}
            anchor={role.modelSelection}
            fallback
            context={props.modelPicker}
            disabled={props.disabled}
            onChange={(fallbackModelSelection) => props.onChange({ fallbackModelSelection })}
          />
        </div>
        {nameStatus || props.notices.length > 0 ? (
          <div className="space-y-1 text-xs [overflow-wrap:anywhere]" role="status">
            {nameStatus ? (
              <p
                id={nameStatusId}
                className={
                  invalidName
                    ? "text-destructive"
                    : needsName
                      ? "text-muted-foreground"
                      : "text-warning-foreground"
                }
              >
                {nameStatus}
              </p>
            ) : null}
            <RoleModelNotices
              notices={props.notices}
              timestampFormat={props.modelPicker.settings.timestampFormat}
            />
          </div>
        ) : null}
        {confirmRemove && !props.disabled ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/30 bg-warning-surface p-2">
            <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-warning-foreground">
              <TriangleAlertIcon className="size-3.5 shrink-0" aria-hidden />
              <p className="min-w-0 [overflow-wrap:anywhere]">
                {gt`Remove ${{ role: role.name }}? Agents that name it get the list of current roles.`}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="sm"
                variant="outline"
                ref={(button) => button?.focus()}
                onClick={() => {
                  removeButton.current?.focus();
                  setConfirmRemove(false);
                }}
              >
                {gt`Keep role`}
              </Button>
              <Button size="sm" variant="destructive" onClick={() => props.onChange("remove")}>
                {gt`Remove role`}
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </SettingsRow>
  );
}
