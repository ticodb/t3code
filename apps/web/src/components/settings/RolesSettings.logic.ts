import {
  agentRoleId,
  MAX_AGENT_ROLES,
  type AgentRole,
  type ModelSelection,
} from "@t3tools/contracts";
import { resolveModelShortName } from "@t3tools/client-runtime/provider-clients";
import { isReasoningControl } from "@t3tools/client-runtime/model-traits";
import { getProviderOptionCurrentLabel, getProviderOptionDescriptors } from "@t3tools/shared/model";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import * as Equal from "effect/Equal";

import type { ProviderInstanceEntry } from "../../providerInstances";
import type { ScopedSettingsTarget } from "./scopedSettings";

export function roleNameError(roles: readonly AgentRole[], id: string, name: string) {
  const nextId = agentRoleId(name);
  if (!nextId) return "empty-id";
  if (nextId !== id && roles.some((role) => agentRoleId(role.name) === nextId))
    return "duplicate-id";
  return null;
}

export function newAgentRole(
  roles: readonly AgentRole[],
  modelSelection: ModelSelection,
): AgentRole | null {
  if (roles.length >= MAX_AGENT_ROLES) return null;
  return { name: "", description: "", modelSelection, fallbackModelSelection: null };
}

export function changeAgentRoles(
  roles: readonly AgentRole[],
  id: string,
  change: Partial<AgentRole> | "up" | "down" | "remove",
): readonly AgentRole[] {
  const index = roles.findIndex((role) => agentRoleId(role.name) === id);
  const role = roles[index];
  if (!role) return roles;
  if (change === "remove") return roles.filter((_, current) => current !== index);
  if (change === "up" || change === "down") {
    const destination = index + (change === "up" ? -1 : 1);
    const neighbor = roles[destination];
    if (!neighbor) return roles;
    const next = [...roles];
    next[index] = neighbor;
    next[destination] = role;
    return next;
  }
  const next = { ...role, ...change };
  if (Equal.equals(next, role)) return roles;
  return roles.map((current, position) => (position === index ? next : current));
}

export function scopedRoleRows(
  roles: readonly AgentRole[],
  targets: readonly Pick<ScopedSettingsTarget, "settings">[],
) {
  const lists = targets.map(
    ({ settings }) => new Map(settings.agentRoles.map((role) => [agentRoleId(role.name), role])),
  );
  const byId = new Map(roles.map((role) => [agentRoleId(role.name), role]));
  for (const list of lists) {
    for (const [id, role] of list) {
      if (!byId.has(id)) byId.set(id, role);
    }
  }
  return [...byId].map(([id, role]) => ({
    id,
    role,
    mixed: lists.some((list) => !Equal.equals(list.get(id), role)),
  }));
}

export function roleModelLabel(
  selection: ModelSelection,
  entry: ProviderInstanceEntry | undefined,
) {
  const model = entry?.models.find(({ slug }) => slug === selection.model);
  const descriptors = model?.capabilities
    ? getProviderOptionDescriptors({ caps: model.capabilities, selections: selection.options })
    : [];
  const effort = descriptors.find(isReasoningControl);
  return [
    entry?.displayName ?? selection.instanceId,
    model ? (resolveModelShortName(model, entry?.driverKind) ?? model.name) : selection.model,
    effort ? getProviderOptionCurrentLabel(effort, selection) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function roleModelStatus(input: {
  readonly selection: ModelSelection;
  readonly entry: ProviderInstanceEntry | undefined;
  readonly turnedOffForProject: boolean;
  readonly isCustomModel: boolean;
  readonly now: number;
}) {
  const { selection, entry } = input;
  if (input.turnedOffForProject) return { kind: "project-disabled" } as const;
  if (
    !entry?.enabled ||
    !entry.installed ||
    !entry.isAvailable ||
    entry.snapshot.auth.status === "unauthenticated"
  ) {
    return { kind: "provider-unavailable" } as const;
  }
  if (
    !input.isCustomModel &&
    !entry.models.some((model) => model.slug === selection.model && !model.isCustom)
  ) {
    return { kind: "model-missing" } as const;
  }
  const exhausted = exhaustedUsageWindow(entry.snapshot, input.now, selection.model);
  return exhausted ? ({ kind: "out-of-usage", resetsAt: exhausted.resetsAt } as const) : null;
}
