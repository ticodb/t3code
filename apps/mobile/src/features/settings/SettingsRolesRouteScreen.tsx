import {
  agentRoleId,
  type ModelSelection,
  type ServerConfig,
  type ServerProvider,
} from "@t3tools/contracts";
import { resolveModelShortName } from "@t3tools/client-runtime/provider-clients";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import * as Equal from "effect/Equal";
import { T, useGT } from "gt-react-native";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import {
  buildModelOptions,
  resolveDefaultableModelSelection,
  resolveNewTaskModelSelection,
} from "../../lib/modelOptions";
import { useServerConfigs } from "../../state/entities";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";
import {
  resolveMobileSettingsTargets,
  type ScopedMobileSettingsTarget,
} from "./settings-scoped-server";

function modelLabel(providers: readonly ServerProvider[], selection: ModelSelection) {
  const provider = providers.find(({ instanceId }) => instanceId === selection.instanceId);
  const model = provider?.models.find(({ slug }) => slug === selection.model);
  return [
    provider ? resolveProviderInstanceDisplayName(provider) : selection.instanceId,
    model ? (resolveModelShortName(model, provider?.driver) ?? model.name) : selection.model,
  ].join(" · ");
}

function resolveRoleList(target: ScopedMobileSettingsTarget, config: ServerConfig | undefined) {
  const projectDefaultSelection = resolveDefaultableModelSelection(
    config,
    target.settings.defaultModelSelection,
    target.projectId,
  );
  const primary =
    projectDefaultSelection ??
    resolveNewTaskModelSelection({
      draftSelection: null,
      projectDefaultSelection: null,
      stickySelection: null,
      modelOptions: buildModelOptions(config, null, undefined, target.projectId),
    });
  const providers = config?.providers ?? [];
  return {
    primary: primary ? modelLabel(providers, primary) : null,
    roles: target.settings.agentRoles.map((role) => ({
      id: agentRoleId(role.name),
      name: role.name,
      model: modelLabel(providers, role.modelSelection),
    })),
  };
}

export function SettingsRolesRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets, projectGroups, selectedProjectKey } = useSettingsEnvironmentFilter();
  const configs = useServerConfigs();
  const project = projectGroups.find((group) => group.key === selectedProjectKey);
  const members =
    selectedProjectKey === null ? null : (project?.members.map((member) => member.project) ?? []);
  const targets = resolveMobileSettingsTargets(selectedTargets, members);
  const lists = targets.map((target) => ({
    target,
    list: resolveRoleList(target, configs.get(target.environment.environmentId)),
  }));
  const first = lists[0];
  const mixed = first !== undefined && lists.some(({ list }) => !Equal.equals(list, first.list));
  const shown = mixed ? lists : lists.slice(0, 1);

  return (
    <SettingsScreen title={gt`Roles`} menus={[environmentMenu]}>
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {shown.map(({ target, list }) => {
          const { environment, projectId } = target;
          const repeated =
            targets.filter(
              (candidate) => candidate.environment.environmentId === environment.environmentId,
            ).length > 1;
          const workspace = repeated
            ? members?.find(
                (member) =>
                  member.environmentId === environment.environmentId && member.id === projectId,
              )?.workspaceRoot
            : undefined;
          const title = mixed
            ? [environment.label, workspace].filter(Boolean).join(" · ")
            : undefined;
          return (
            <SettingsSection key={`${environment.environmentId}:${projectId}`} title={title}>
              <ListRowLayout
                label={gt({ context: "project manager role" })`PM`}
                description={list.primary ?? gt`No providers available`}
              />
              {list.roles.map((role) => (
                <View key={role.id} className="border-t border-separator">
                  <ListRowLayout label={role.name} description={role.model} />
                </View>
              ))}
            </SettingsSection>
          );
        })}
        {first === undefined ? (
          <Text className="px-2 text-base text-foreground-muted">
            {selectedProjectKey !== null
              ? gt`Select a project with a checkout on a connected environment.`
              : gt`Use the filter above to select a connected environment.`}
          </Text>
        ) : null}
        <Text textRole="footnote" className="px-2 text-foreground-muted">
          <T>Edit roles on desktop or web.</T>
        </Text>
      </ScreenScrollView>
    </SettingsScreen>
  );
}
