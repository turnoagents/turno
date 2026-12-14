import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { VendorMark } from "@/components/plugins/vendor-mark";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { useConnectApp } from "@/lib/connections/connect-app";
import {
  setupDestination,
  setupNeedOf,
  setupVerdict,
} from "@/lib/connections/setup";
import { editionOf } from "@/lib/edition-guard";
import {
  connectionsQueryOptions,
  pluginsPageQueryOptions,
} from "@/lib/plugins/queries";

/**
 * "Apps que este agente usa": one row per app the agent uses that is not connected yet, as a section
 * of the agent page's right column. Gone when everything is connected.
 *
 * Shown right after a ready-made agent is installed (the page opens with `?connect=<keys>`). Which
 * apps are missing and where pressing takes the person is the rule the Connections list uses:
 * `setupNeedOf` / `setupVerdict` / `setupDestination`. Nothing is connected until the row is pressed.
 */
export function AgentMissingConnections({ apps }: { apps: readonly string[] }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const plugins = useQuery(pluginsPageQueryOptions());
  const connections = useQuery(connectionsQueryOptions());
  const edition = useQuery({
    queryKey: ["agent-missing-connections", "edition"],
    queryFn: () => editionOf(queryClient),
  });
  const connectApp = useConnectApp();

  // While the answers are still loading every app would look unconnected: draw nothing instead.
  if (apps.length === 0 || plugins.isPending || connections.isPending) {
    return null;
  }
  const catalogue = plugins.data?.catalogue ?? [];
  const servers = plugins.data?.servers ?? [];
  const mine = (connections.data?.connections ?? []).filter(
    (row) => row.holder !== "deployment",
  );

  const missing = apps.flatMap((key) => {
    const entry = catalogue.find((item) => item.key === key);
    const connected = mine.some(
      (row) => row.serverId === key && row.revoked !== true,
    );
    const need = setupNeedOf(
      entry,
      servers.find((server) => server.id === key)?.hasCredential === true,
    );
    const verdict = setupVerdict({ connected, need, canConfigure: true });
    if (verdict === "connected") return [];
    return [{ key, title: entry?.title ?? key, need }];
  });

  if (missing.length === 0) return null;

  const personal = edition.data === "personal";
  return (
    <PageSection title={t("Apps this agent uses")}>
      <PageRows>
        {missing.map(({ key, title, need }) => (
          <Item key={key} size="sm">
            <ItemMedia variant="icon">
              <VendorMark id={key} name={title} className="size-5" />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{title}</ItemTitle>
              <ItemDescription>{t("Not connected yet.")}</ItemDescription>
            </ItemContent>
            <ItemActions>
              <Button
                onClick={() =>
                  void connectApp.run(
                    key,
                    setupDestination(need, personal ? "personal" : "team") ===
                      "admin"
                      ? "setup"
                      : "connect",
                  )
                }
                size="sm"
                variant="outline"
              >
                {t("Connect {{app}}", { app: title })}
              </Button>
            </ItemActions>
          </Item>
        ))}
      </PageRows>
      {connectApp.error ? (
        <p className="mt-2 text-destructive text-sm" role="alert">
          {connectApp.error}
        </p>
      ) : null}
    </PageSection>
  );
}
