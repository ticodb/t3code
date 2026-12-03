import {
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  isManagedSettingPath,
  storageLocationKinds,
  type EnvironmentId,
  type ServerSettings,
  type ServerSettingsPatch,
  type StorageLocationKind,
  type StorageLocationsStatus,
} from "@t3tools/contracts";
import {
  storageLocationForVolume,
  storageLocationStatusText,
  storageVolumeSummary,
} from "@t3tools/client-runtime/storage-locations";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useGT, useLocale, useMessages } from "gt-react-native";
import { useEffect, useState } from "react";
import { AppState, Modal, Text, TextInput, View } from "react-native";

import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { IconButton } from "../../components/ui/IconButton";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "./components/SettingsSection";

function LocationRow({
  kind,
  label,
  value,
  status,
  writable,
  environmentId,
  save,
}: {
  readonly kind: StorageLocationKind;
  readonly label: string;
  readonly value: string;
  readonly status: StorageLocationsStatus["locations"][number] | undefined;
  readonly writable: boolean;
  readonly environmentId: EnvironmentId;
  readonly save: (value: string) => Promise<void>;
}) {
  const gt = useGT();
  const locale = useLocale();
  const messages = useMessages();
  const [choosing, setChoosing] = useState(false);
  const volumes = useEnvironmentQuery(
    choosing ? serverEnvironment.storageVolumes({ environmentId, input: {} }) : null,
  );
  const volume = status?.volume;
  const info = storageLocationStatusText(status, locale, messages);
  return (
    <View className="gap-2 px-4 py-3">
      <View className="flex-row items-center gap-2">
        <Text className="shrink text-base font-t3-medium text-foreground">{label}</Text>
        {value !== "" ? (
          <IconButton
            icon="arrow.uturn.backward"
            accessibilityLabel={gt`Reset ${{ location: label }}`}
            disabled={!writable}
            onPress={() => {
              void save("");
            }}
          />
        ) : null}
      </View>
      <TextInput
        accessibilityLabel={label}
        className="min-h-11 rounded-lg border border-divider px-3 text-base text-foreground"
        autoCapitalize="none"
        autoCorrect={false}
        editable={writable}
        key={value}
        defaultValue={value}
        placeholder={gt`Default`}
        returnKeyType="done"
        onEndEditing={(event) => {
          const next = event.nativeEvent.text.trim();
          if (next !== value) void save(next);
        }}
      />
      {info ? (
        <Text
          className={
            status?.available === false
              ? "text-sm text-warning-foreground"
              : "text-sm text-foreground-muted"
          }
        >
          {info}
        </Text>
      ) : null}
      {kind === "logs" ? (
        <Text className="text-sm text-foreground-muted">{gt`Applies after the server restarts.`}</Text>
      ) : null}
      {kind === "temp" ? (
        <Text className="text-sm text-foreground-muted">{gt`Cursor cloud agents and OpenCode 2 use their own temp folders.`}</Text>
      ) : null}
      {volume?.network && (kind === "worktrees" || kind === "temp" || kind === "caches") ? (
        <Text className="text-sm text-foreground-muted">{gt`Files are slower over the network.`}</Text>
      ) : null}
      <Button
        size="compact"
        label={gt`Choose volume`}
        accessibilityLabel={gt`Choose volume for ${{ location: label }}`}
        disabled={!writable}
        onPress={() => setChoosing(true)}
      />
      <Modal
        animationType="slide"
        presentationStyle="pageSheet"
        visible={choosing}
        onRequestClose={() => setChoosing(false)}
      >
        <ScreenScrollView
          className="flex-1 bg-screen"
          contentContainerClassName="gap-3 p-5"
          contentInsetAdjustmentBehavior="automatic"
        >
          <Text
            accessibilityRole="header"
            className="text-lg font-t3-semibold text-foreground"
          >{gt`Choose volume`}</Text>
          <Text className="text-sm text-foreground-muted">{gt`Select a volume to use a folder on that drive.`}</Text>
          {volumes.isPending ? (
            <Text className="text-foreground">{gt`Loading volumes`}</Text>
          ) : null}
          {volumes.error ? (
            <Text
              accessibilityRole="alert"
              className="text-foreground"
            >{gt`Could not read volumes.`}</Text>
          ) : null}
          {volumes.data?.map((entry) => {
            return (
              <Button
                key={entry.path}
                fullWidth
                label={storageVolumeSummary(entry, locale, messages)}
                onPress={() => {
                  setChoosing(false);
                  void save(storageLocationForVolume(kind, entry.path, status?.defaultVolumePath));
                }}
              />
            );
          })}
          <Button tone="text" label={gt`Cancel`} onPress={() => setChoosing(false)} />
        </ScreenScrollView>
      </Modal>
    </View>
  );
}

export function StorageLocationsSection({
  environmentId,
  settings,
  managedPolicy,
}: {
  readonly environmentId: EnvironmentId;
  readonly settings: ServerSettings;
  readonly managedPolicy: Parameters<typeof isManagedSettingPath>[0];
}) {
  const gt = useGT();
  const messages = useMessages();
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const writable = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const { data, refresh } = useEnvironmentQuery(
    canRead ? serverEnvironment.storageLocations({ environmentId, input: {} }) : null,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- check the server's drives when the app resumes
  useEffect(() => {
    if (!canRead) return;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") refresh();
    });
    return () => subscription.remove();
  }, [canRead, refresh]);
  const update = useAtomCommand(serverEnvironment.updateSettings);
  const save = async (patch: ServerSettingsPatch) => {
    const result = await update({ environmentId, input: { patch } });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        gt`Could not save settings`,
        errorDisplayMessage(error, messages) ?? String(error),
      );
    }
  };
  if (!canRead) return null;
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
    <SettingsSection
      title={gt`Locations`}
      footer={gt`Changing a location doesn't move files already there.`}
    >
      {suggestion ? (
        <View className="gap-2 px-4 py-3">
          <Text className="text-base text-foreground">{gt`${{ name: suggestion.name }} has more free space than the internal disk.`}</Text>
          <Button
            size="compact"
            label={gt`Dismiss`}
            disabled={
              !writable || isManagedSettingPath(managedPolicy, "storageLocationSuggestionDismissed")
            }
            onPress={() => {
              void save({ storageLocationSuggestionDismissed: true });
            }}
          />
        </View>
      ) : null}
      {storageLocationKinds.map((kind) => (
        <LocationRow
          key={kind}
          kind={kind}
          label={labels[kind]}
          environmentId={environmentId}
          writable={
            writable &&
            !isManagedSettingPath(
              managedPolicy,
              kind === "worktrees" ? "worktreesDirectory" : `storageLocations.${kind}`,
            )
          }
          value={
            kind === "worktrees" ? settings.worktreesDirectory : settings.storageLocations[kind]
          }
          status={data?.locations.find((status) => status.kind === kind)}
          save={(value) =>
            save(
              kind === "worktrees"
                ? { worktreesDirectory: value }
                : { storageLocations: { [kind]: value } },
            )
          }
        />
      ))}
    </SettingsSection>
  );
}
