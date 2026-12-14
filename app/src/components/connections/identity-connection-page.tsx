import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { parentLink } from "@/components/layout/parent-place";
import { VendorMark } from "@/components/plugins/vendor-mark";
import { GithubRepositories } from "@/components/settings/github-repositories";
import { GithubSources } from "@/components/settings/github-sources";
import {
  type LinkableProvider,
  LinkedAccountSection,
  linkableProviderTitle,
} from "@/components/settings/linked-accounts";
import {
  linkedNotice,
  visibleLinkedNotice,
} from "@/components/settings/linked-notice";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { IDENTITY_SUMMARIES, isBrokeredGithub } from "@/lib/connections/rows";
import { appConfig } from "@/lib/generated/application-config";
import {
  identityProvidersQueryOptions,
  linkedAccountsQueryOptions,
} from "@/lib/identity/queries";
import {
  connectionsQueryOptions,
  personalConnections,
  pluginsPageQueryOptions,
} from "@/lib/plugins/queries";

/**
 * GitHub's or Slack's page under Connections: the person's own account there, and for GitHub what
 * hangs off it.
 *
 * These used to be a "Linked accounts" section and a "GitHub events" section on the Connections
 * page itself, beside the apps, so a person had to know a link was a different kind of thing from an
 * app before they could find it. Now each is a row like any app, and this is the row's page.
 *
 * `linked` is what the GitHub callback sends back, `?linked=github` and its failures. It is said
 * once and then dropped from the address, so a reload does not repeat the news.
 */
export function IdentityConnectionPage({
  linked,
  provider,
}: {
  linked: string | undefined;
  provider: LinkableProvider;
}) {
  const { t } = useTranslation();
  const title = linkableProviderTitle(provider);
  const [arrival] = useState(() => linkedNotice(linked));
  const links = useQuery(linkedAccountsQueryOptions());
  const notice = visibleLinkedNotice(arrival, links.data);
  const navigate = useNavigate();
  useEffect(() => {
    if (linked !== undefined) {
      navigate({
        to: ".",
        search: (previous: Record<string, unknown>) => {
          const { linked: _linked, ...rest } = previous;
          return rest;
        },
        replace: true,
      });
    }
  }, [linked, navigate]);

  return (
    <PageShell
      backButton={{
        label: t("Connections"),
        linkProps: parentLink("/connections"),
      }}
      description={IDENTITY_SUMMARIES[provider]}
      title={title}
    >
      {notice ? (
        <p
          className={
            notice.tone === "error"
              ? "mt-4 text-destructive text-sm"
              : "mt-4 text-muted-foreground text-sm"
          }
          role={notice.tone === "error" ? "alert" : "status"}
        >
          {notice.text}
        </p>
      ) : null}
      <LinkedAccountSection provider={provider} />
      {provider === "github" ? (
        <>
          {/* What the app reaches, right under the account: approvaring it and installing it are
              different acts, and this is the only place that says so. */}
          <GithubRepositories appName={appConfig.brand.productName} />
          <GithubSources />
          <GithubTools />
        </>
      ) : null}
    </PageShell>
  );
}

/**
 * GitHub's apps for Bots, where one is enabled: the first-party GitHub MCP app when it is added,
 * otherwise the brokered one. It is a separate connection — tools that read and change repositories
 * as the person — and the Connections list leaves its row out so GitHub is listed once, which makes
 * this the way to it.
 */
function GithubTools() {
  const { t } = useTranslation();
  const plugins = useQuery(pluginsPageQueryOptions());
  const connections = useQuery(connectionsQueryOptions());
  const providers = useQuery(identityProvidersQueryOptions());
  const links = useQuery(linkedAccountsQueryOptions());
  /*
   * The first-party app comes first, because it is the one the GitHub page itself names; a brokered
   * app remains the fallback for a deployment that enabled that instead.
   */
  const mcp = plugins.data?.servers.find(
    (server) => server.id === "github-mcp",
  );
  const brokered = plugins.data?.composioConfigured
    ? plugins.data.servers.find(
        (server) => isBrokeredGithub(server) && server.accountMode !== "shared",
      )
    : undefined;
  const app = mcp ?? brokered;
  if (!app) return null;
  /*
   * ONE CONNECTION DOES BOTH (CEO, 16/11). The TurnoGit link above already gives the person the
   * repositories and the agent tools; the `github-mcp` row reports that same link and never asks for
   * a second connect. Without TurnoGit, the app keeps its own connection and button.
   */
  const turnogit = providers.data?.github === true;
  const oneConnection = app.id === "github-mcp" && turnogit;
  const githubLinked =
    links.data?.some(
      (link) => link.provider === "github" && link.status === "active",
    ) ?? false;
  const connected = oneConnection
    ? githubLinked
    : personalConnections(connections.data?.connections ?? []).some(
        (row) => row.serverId === app.id,
      );
  return (
    <PageSection
      description={t(
        "Lets your agents read and change your repositories as you, through the same GitHub connection as your account above.",
      )}
      title={t("Tools")}
    >
      <PageRows>
        <Item size="sm">
          <ItemMedia variant="icon">
            <VendorMark id="github" name="GitHub" className="size-5" />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{t("GitHub tools")}</ItemTitle>
            <ItemDescription>
              {oneConnection
                ? githubLinked
                  ? t("Connected")
                  : t("Connect your GitHub account above")
                : connected
                  ? t("Connected")
                  : t("Not connected")}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            {oneConnection ? null : (
              <Button
                render={(props) => (
                  <Link
                    params={{ key: app.id }}
                    to="/connections/$key"
                    {...props}
                  />
                )}
                size="sm"
                variant={connected ? "outline" : "secondary"}
              >
                {connected ? t("Manage") : t("Connect")}
              </Button>
            )}
          </ItemActions>
        </Item>
      </PageRows>
    </PageSection>
  );
}
