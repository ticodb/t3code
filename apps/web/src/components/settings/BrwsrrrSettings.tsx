import {
  AuthSettingsWriteScope,
  isManagedSettingPath,
  type BrwsrrrStatus,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useState } from "react";

import { previewEnvironment } from "~/state/preview";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";
import { SettingsRow } from "./settingsLayout";

type SettingsEnvironment = ReturnType<typeof useSettingsScope>["environments"][number];

function BrwsrrrEnvironmentSettings({
  environment,
  readOnly,
  showEnvironment,
  searchTarget,
}: {
  readonly environment: SettingsEnvironment;
  readonly readOnly: boolean;
  readonly showEnvironment: boolean;
  readonly searchTarget: boolean;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const { environmentId, serverConfig } = environment;
  const status = serverConfig?.brwsrrrStatus ?? "unsupported";
  const statuses: Record<BrwsrrrStatus, string> = {
    paired: gt`Paired`,
    allowedOnce: gt`Allowed for now`,
    waiting: gt`Waiting for you in brwsrrr`,
    notPaired: gt`Not paired`,
    notFound: gt`brwsrrr not found`,
    unsupported: gt`Not available on this server`,
  };
  const browser =
    status === "unsupported" ? "built-in" : (serverConfig?.settings.agentBrowser ?? "brwsrrr");
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const disabled = readOnly || !canWrite || environment.connection.phase !== "connected";
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings);
  const pair = useAtomCommand(previewEnvironment.pairBrwsrrr, { reportFailure: false });
  const forget = useAtomCommand(previewEnvironment.forgetBrwsrrr, { reportFailure: false });
  const [pending, setPending] = useState<"pair" | "forget" | null>(null);

  const changePairing = async (action: "pair" | "forget") => {
    setPending(action);
    const result = await (action === "pair" ? pair : forget)({ environmentId, input: {} }).catch(
      () => null,
    );
    setPending(null);
    if (result === null || result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: action === "pair" ? gt`Could not pair with brwsrrr` : gt`Could not forget brwsrrr`,
      });
    }
  };

  return (
    <>
      <SettingsRow
        {...(searchTarget ? searchableSetting("agent-browser-engine") : { title: gt`Agents use` })}
        description={showEnvironment ? environment.label : undefined}
        settingKeys={["agentBrowser"]}
        mixed={false}
        control={
          <Select
            value={browser}
            disabled={
              disabled ||
              status === "unsupported" ||
              (serverConfig?.managedPolicy !== undefined &&
                isManagedSettingPath(serverConfig.managedPolicy, "agentBrowser"))
            }
            onValueChange={(value) => {
              if (value === "brwsrrr" || value === "built-in")
                void updateSettings({ environmentId, input: { patch: { agentBrowser: value } } });
            }}
          >
            <SelectTrigger size="sm" className="w-full sm:w-40" aria-label={gt`Agents use`}>
              <SelectValue>{browser === "brwsrrr" ? "brwsrrr" : gt`Built-in`}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              <SelectItem value="brwsrrr">brwsrrr</SelectItem>
              <SelectItem value="built-in">{gt`Built-in`}</SelectItem>
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        title="brwsrrr"
        description={<span role="status">{statuses[status]}</span>}
        control={
          status === "waiting" || pending !== null ? (
            <Spinner size="sm" aria-hidden />
          ) : status === "notPaired" ? (
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => void changePairing("pair")}
            >
              {gt`Pair with brwsrrr`}
            </Button>
          ) : status === "paired" || status === "allowedOnce" ? (
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => void changePairing("forget")}
            >
              {gt`Forget brwsrrr`}
            </Button>
          ) : null
        }
      />
    </>
  );
}

export function BrwsrrrSettings() {
  const { scope, environments } = useSettingsScope();
  return environments.map((environment, index) => (
    <BrwsrrrEnvironmentSettings
      key={environment.environmentId}
      environment={environment}
      readOnly={scope.kind === "project" || scope.kind === "checkout"}
      showEnvironment={environments.length > 1}
      searchTarget={index === 0}
    />
  ));
}
