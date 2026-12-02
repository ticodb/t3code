import {
  agentRoleId,
  DEFAULT_SERVER_SETTINGS,
  MAX_AGENT_ROLES,
  ProviderDriverKind,
  ProviderInstanceId,
  type AgentRole,
  type ServerProvider,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { describe, expect, it } from "vite-plus/test";

import { deriveProviderInstanceEntries } from "../../providerInstances";
import {
  changeAgentRoles,
  newAgentRole,
  roleModelStatus,
  roleNameError,
  scopedRoleRows,
} from "./RolesSettings.logic";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = createModelSelection(instanceId, "gpt-6.2-sol", [
  { id: "reasoningEffort", value: "high" },
]);
const coder: AgentRole = {
  name: "Coder",
  description: "Implement changes",
  modelSelection,
  fallbackModelSelection: null,
};
const reviewer = { ...coder, name: "Reviewer" };

describe("editing roles", () => {
  it("starts an unnamed role draft with the PM selection and no fallback, up to the cap", () => {
    const added = newAgentRole([coder, reviewer], modelSelection);
    expect(added).toEqual({
      name: "",
      description: "",
      modelSelection,
      fallbackModelSelection: null,
    });
    const full = Array.from({ length: MAX_AGENT_ROLES }, (_, index) => ({
      ...coder,
      name: `Role ${index + 1}`,
    }));
    expect(newAgentRole(full, modelSelection)).toBeNull();
  });

  it("rejects empty and duplicate derived ids while allowing a spelling change to the same id", () => {
    const roleId = agentRoleId(coder.name);
    expect(roleNameError([coder, reviewer], roleId, "!!!")).toBe("empty-id");
    expect(roleNameError([coder, reviewer], roleId, " REVIEWER! ")).toBe("duplicate-id");
    expect(roleNameError([coder, reviewer], roleId, "CODER")).toBeNull();
    expect(roleNameError([coder, reviewer], roleId, "Coder & Reviewer")).toBeNull();
  });

  it("moves, changes and removes only the requested role", () => {
    const roles = [coder, reviewer];
    expect(changeAgentRoles(roles, "coder", "up")).toBe(roles);
    const moved = changeAgentRoles(roles, "reviewer", "up");
    expect(moved).toEqual([reviewer, coder]);
    const changed = changeAgentRoles(moved, "coder", { name: "Builder" });
    expect(changed).toEqual([reviewer, { ...coder, name: "Builder" }]);
    expect(changeAgentRoles(changed, "builder", "remove")).toEqual([reviewer]);
    expect(changeAgentRoles(changed, "coder", "remove")).toBe(changed);
  });

  it("shows which roles differ or appear on only some selected targets", () => {
    const roles = [coder, reviewer];
    const planner = { ...coder, name: "Planner" };
    const settings = (agentRoles: AgentRole[]) => ({
      settings: { ...DEFAULT_SERVER_SETTINGS, agentRoles },
    });
    expect(
      scopedRoleRows(roles, [
        settings(roles),
        settings([{ ...coder }, { ...reviewer, description: "Inspect the diff" }, planner]),
      ]).map(({ id, mixed }) => ({ id, mixed })),
    ).toEqual([
      { id: "coder", mixed: false },
      { id: "reviewer", mixed: true },
      { id: "planner", mixed: true },
    ]);
  });
});

describe("role model status", () => {
  const listed: ServerProvider = {
    instanceId,
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [
      { slug: modelSelection.model, name: modelSelection.model, isCustom: false, capabilities: {} },
    ],
    slashCommands: [],
    skills: [],
  };
  const entry = deriveProviderInstanceEntries([listed])[0]!;
  const check = (overrides: Partial<Parameters<typeof roleModelStatus>[0]>) =>
    roleModelStatus({
      selection: modelSelection,
      entry,
      turnedOffForProject: false,
      isCustomModel: false,
      now: Date.parse(listed.checkedAt),
      ...overrides,
    });

  it("distinguishes a removed model, a disabled project provider and a missing environment provider", () => {
    expect(check({})).toBeNull();
    expect(check({ entry: { ...entry, models: [] } })).toEqual({ kind: "model-missing" });
    expect(check({ entry: { ...entry, models: [] }, isCustomModel: true })).toBeNull();
    expect(check({ turnedOffForProject: true })).toEqual({ kind: "project-disabled" });
    expect(check({ entry: undefined })).toEqual({ kind: "provider-unavailable" });
  });

  it("shows a reported usage limit only until its reset", () => {
    const resetsAt = "2026-01-02T00:00:00.000Z";
    const limited = {
      ...entry,
      snapshot: {
        ...listed,
        usageLimits: {
          windows: [
            { id: "primary", kind: "weekly" as const, label: "Weekly", usedPercent: 100, resetsAt },
          ],
          checkedAt: listed.checkedAt,
        },
      },
    };
    expect(check({ entry: limited })).toEqual({ kind: "out-of-usage", resetsAt });
    expect(check({ entry: limited, now: Date.parse(resetsAt) })).toBeNull();
  });
});
