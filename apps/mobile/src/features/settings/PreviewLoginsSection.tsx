import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";

import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { previewEnvironment } from "../../state/preview";
import { useEnvironmentQuery } from "../../state/query";
import { SettingsSection } from "./components/SettingsSection";

export function PreviewLoginsSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const logins = useEnvironmentQuery(previewEnvironment.logins({ environmentId, input: {} }));
  return (
    <SettingsSection title={gt`Logins`}>
      {logins.error !== null ? (
        <ListRowLayout label={gt`Could not load saved logins.`} />
      ) : logins.data === null ? (
        <ListRowLayout label={gt`Loading logins`} />
      ) : logins.data.length === 0 ? (
        <ListRowLayout label={gt`No logins yet. Add them on desktop or web`} />
      ) : (
        logins.data.map((login) => (
          <ListRowLayout
            key={login.id}
            label={login.label ?? login.origin}
            description={login.username}
          />
        ))
      )}
    </SettingsSection>
  );
}
