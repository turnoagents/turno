import { createFileRoute, useSearch } from "@tanstack/react-router";
import { resolveLegacySettingsRedirect } from "@/components/settings/settings-pages";
import { SettingsRedirect } from "@/components/settings/settings-redirect";

/** Legacy /settings/credentials now redirects to /settings/passwords (+ #chaves or #empresa). */
function LegacyCredentialsRedirect() {
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const target = resolveLegacySettingsRedirect("/settings/credentials", search);
  return (
    <SettingsRedirect
      hash={target?.hash}
      search={target?.search}
      to={target?.to ?? "/settings/passwords"}
    />
  );
}

export const Route = createFileRoute("/_authed/settings/credentials")({
  component: LegacyCredentialsRedirect,
});
