import {
  IconApps,
  IconChevronRight,
  IconCircleCheck,
  IconPlug,
  IconPlus,
  IconShieldLock,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import * as React from "react";
import { useTranslation } from "react-i18next";
import { freeAppSummary } from "@/components/connections/free-apps";
import { DetailPanel } from "@/components/layout/detail-panel";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { RowMark } from "@/components/layout/row-mark";
import {
  AccessRequestsSection,
  usePendingRequestCounts,
} from "@/components/plugins/access-requests";
import { VendorMark } from "@/components/plugins/vendor-mark";
import { SettingsPage } from "@/components/settings/settings-page";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { useConnectApp } from "@/lib/connections/connect-app";
import { setupDestination, setupNeedOf } from "@/lib/connections/setup";
import { useManagePaths } from "@/lib/manage-paths";
import {
  moreAppsRow,
  moreAppsSectionDescription,
  providerVocabulary,
} from "@/lib/plugins/provider-vocabulary";
import {
  type CatalogueItem,
  connectionsQueryOptions,
  type PluginServer,
  personalConnections,
  pluginsPageQueryOptions,
  pluginsProvider,
} from "@/lib/plugins/queries";
import { toolsListError } from "@/lib/plugins/tools-error";

/**
 * What this deployment can reach: the apps that are on, with their own state, who uses them and what
 * asks for an approval, and the catalogue of what can be turned on from here.
 *
 * The page used to send every row to the vendor's own page before anything happened. A catalogue
 * app now connects in the row, through the same server route Admin › Plugins always used, and only
 * the setup a row cannot hold — a client secret, a per-vendor hostname — stays on that page. The
 * detail drawer answers the two questions the list cannot: who uses this app, and which of its
 * actions asks for an approval.
 *
 * Drawn under Admin in the team edition and under Settings in the personal one: see `manage-paths`.
 */

/** The state the DIR-NAV asks a plugin row to name, in one short label. */
type PluginState = "Connected" | "Only some" | "Disconnected" | "Off";

function stateOf(
  server: PluginServer | undefined,
  auth: CatalogueItem["auth"] | undefined,
  youConnected: boolean,
): PluginState {
  if (!server) return "Off";
  if (auth === "user-oauth" && !youConnected) return "Disconnected";
  if (server.tools.length === 0) return "Off";
  const held = server.tools.filter((tool) => tool.grantedTo.length > 0).length;
  if (held === 0) return "Off";
  if (held < server.tools.length) return "Only some";
  return "Connected";
}

const STATE_TONE: Record<PluginState, string> = {
  Connected: "text-emerald-600 dark:text-emerald-400",
  "Only some": "text-amber-600 dark:text-amber-400",
  Disconnected: "text-amber-600 dark:text-amber-400",
  Off: "text-muted-foreground",
};

/**
 * What a connected row says on the right: the current answer rather than the field's name.
 */
function summaryFor(
  server: PluginServer,
  auth: CatalogueItem["auth"] | undefined,
  youConnected: boolean,
  t: TFunction,
): string {
  if (auth === "user-oauth" && !youConnected) return t("Not connected");
  if (server.tools.length === 0) return t("No tools yet");

  const bots = new Set(server.tools.flatMap((tool) => tool.grantedTo)).size;
  const tools = t(
    server.tools.length === 1 ? "{{count}} tool" : "{{count}} tools",
    { count: server.tools.length },
  );
  if (bots === 0) return t("{{tools}} · no agents", { tools });
  return t(
    bots === 1 ? "{{tools}} · {{count}} agent" : "{{tools}} · {{count}} agents",
    { tools, count: bots },
  );
}

/**
 * `children` are sections only the team edition's Admin adds below the page's own (the admin's
 * controls for these). The personal edition's Settings renders this page with none.
 */
export function PluginsListPage({
  children,
}: {
  children?: React.ReactNode;
} = {}) {
  const paths = useManagePaths();
  const { t } = useTranslation();
  const plugins = useQuery(pluginsPageQueryOptions());
  const connections = useQuery(connectionsQueryOptions());
  const agents = useQuery(agentListQueryOptions());
  const connectApp = useConnectApp();
  /*
   * Requests waiting per app, so an administrator sees which app somebody is asking about from the
   * list, without opening each one. Every request is also listed in full above the lists.
   */
  const requestCounts = usePendingRequestCounts();
  // A NAME for the "More apps" row, which cannot be read off a row that may not exist yet.
  const provider = pluginsProvider(plugins.data);
  const moreApps = moreAppsRow(
    provider,
    plugins.data?.composioConfigured ?? false,
  );
  const [selected, setSelected] = React.useState<string | null>(null);

  /*
   * PERSONAL ONLY: a Shared app's connection is the deployment's standing account, not something
   * the signed-in admin connected themselves. Reading it into this set would mark that row "you
   * connected" on a deployment-wide list where nobody connected anything personally.
   */
  const connected = new Set(
    personalConnections(connections.data?.connections ?? []).map(
      (row) => row.serverId,
    ),
  );
  const added = new Set((plugins.data?.servers ?? []).map((s) => s.id));
  const explore = (plugins.data?.catalogue ?? []).filter(
    (entry) => !added.has(entry.key),
  );
  /** Keyed by catalogue key, which is also the server id, so a row can ask how it is reached. */
  const authByKey = new Map(
    (plugins.data?.catalogue ?? []).map((entry) => [entry.key, entry.auth]),
  );
  const serverByKey = new Map(
    (plugins.data?.servers ?? []).map((server) => [server.id, server]),
  );
  const entryByKey = new Map(
    (plugins.data?.catalogue ?? []).map((entry) => [entry.key, entry]),
  );
  /*
   * Which added apps are still waiting for a typed client or token. Read off the same rule the
   * Connections list and the app's page use, so an administrator sees "Configurar" in every place
   * the setup is actually unfinished.
   */
  const needsSetup = new Map(
    (plugins.data?.servers ?? []).map((server) => [
      server.id,
      setupNeedOf(entryByKey.get(server.id), server.hasCredential) !== "none",
    ]),
  );
  const agentNames = new Map(
    (agents.data ?? []).map((agent) => [agent.id, agent.name]),
  );

  const selectedServer = selected ? serverByKey.get(selected) : undefined;
  const selectedEntry = selected ? entryByKey.get(selected) : undefined;
  const open = selectedServer !== undefined || selectedEntry !== undefined;

  /**
   * Turn a catalogue app on, or connect the person's own account to one already on.
   *
   * A free app names no account and is only added; every other app follows the consent screen. An
   * app whose client an administrator must paste is sent to its own page by the runner once it is
   * added, because a secret does not belong in a list row.
   */
  const press = (entry: CatalogueItem) => {
    void connectApp.run(
      entry.key,
      entry.auth === "none" || entry.auth === "builtin" ? "add" : "connect",
    );
  };

  /**
   * "Configurar" on an app still waiting for a typed client or token. A key app is set up on its
   * admin page, which holds the token field; an OAuth client is pasted on the app's page, where the
   * dialog is. The runner adds the app first, so the page it opens is not one that refuses.
   */
  const configure = (key: string, need: ReturnType<typeof setupNeedOf>) => {
    if (setupDestination(need, "team") === "admin") {
      void connectApp.run(key, "setup");
      return;
    }
    void connectApp.run(key, "connect");
  };

  return (
    <DetailPanel
      detail={
        <PluginDetail
          agentNames={agentNames}
          entry={selectedEntry}
          server={selectedServer}
          youConnected={selected ? connected.has(selected) : false}
        />
      }
      onClose={() => setSelected(null)}
      open={open}
    >
      <SettingsPage
        action={
          <Button
            render={(props) => <Link to="/admin/plugins/new" {...props} />}
            size="sm"
            variant="outline"
          >
            <IconPlus />
            {t("Add a custom app")}
          </Button>
        }
        description={t(
          "Connect services for your company, then choose which agents can use each service’s tools.",
        )}
        title={t("Connections")}
      >
        {/* Pending, error, empty, rows — pending first, so no sentence asserts anything mid-fetch. */}
        {plugins.isPending ? null : plugins.error ? (
          <p className="mt-12 text-destructive text-sm" role="alert">
            {t("Couldn't load plugins. Reload the page.")}
          </p>
        ) : (
          <>
            <AccessRequestsSection />

            <PageSection
              description={t(
                "Added for everybody. Open one to set it up and choose which agents get its tools.",
              )}
              title={t("Connected")}
            >
              {plugins.data?.servers.length === 0 ? (
                <PageEmpty icon={IconPlug} title={t("Nothing connected yet")}>
                  {t("Pick one from the list below.")}
                </PageEmpty>
              ) : (
                <PageRows>
                  {plugins.data?.servers.map((server, index) => {
                    const auth = authByKey.get(server.id);
                    const state = stateOf(
                      server,
                      auth,
                      connected.has(server.id),
                    );
                    return (
                      <React.Fragment key={server.id}>
                        <Item data-testid={`plugin-${server.id}`} size="sm">
                          <RowMark>
                            <VendorMark
                              id={server.id}
                              logo={server.logo}
                              name={server.title}
                            />
                          </RowMark>
                          <ItemContent>
                            <ItemTitle>
                              <button
                                className="truncate text-left outline-none focus-visible:underline"
                                onClick={() => setSelected(server.id)}
                                type="button"
                              >
                                {server.title}
                              </button>
                            </ItemTitle>
                            {/*
                             * The vendor's last failure takes the description's place when there is
                             * one. A server with no tools and no explanation reads as a server that
                             * offers nothing, which sends somebody looking in the wrong place.
                             */}
                            <ItemDescription
                              className={
                                server.lastError
                                  ? "text-destructive"
                                  : undefined
                              }
                            >
                              {auth === "user-oauth" &&
                              !connected.has(server.id)
                                ? freeAppSummary(
                                    server.id,
                                    entryByKey.get(server.id)?.summary ??
                                      server.summary,
                                  )
                                : (toolsListError(server.lastError, {
                                    title: server.title,
                                    personal: false,
                                  }) ??
                                  freeAppSummary(
                                    server.id,
                                    entryByKey.get(server.id)?.summary ??
                                      server.summary,
                                  ))}
                            </ItemDescription>
                          </ItemContent>
                          <ItemActions>
                            <PendingRequests
                              count={requestCounts?.byApp[server.id] ?? 0}
                            />
                            <span className={`text-xs ${STATE_TONE[state]}`}>
                              {t(state)}
                            </span>
                            <span className="text-muted-foreground text-xs">
                              {auth === "user-oauth" &&
                              !connected.has(server.id)
                                ? null
                                : summaryFor(
                                    server,
                                    auth,
                                    connected.has(server.id),
                                    t,
                                  )}
                            </span>
                            {!connected.has(server.id) &&
                            needsSetup.get(server.id) === true ? (
                              <Button
                                disabled={connectApp.pending === server.id}
                                onClick={() =>
                                  configure(
                                    server.id,
                                    setupNeedOf(
                                      entryByKey.get(server.id),
                                      server.hasCredential,
                                    ),
                                  )
                                }
                                size="sm"
                                variant="secondary"
                              >
                                {t("Configure")}
                              </Button>
                            ) : auth === "user-oauth" &&
                              !connected.has(server.id) ? (
                              <Button
                                disabled={connectApp.pending === server.id}
                                onClick={() =>
                                  void connectApp.run(server.id, "connect")
                                }
                                size="sm"
                                variant="secondary"
                              >
                                {connectApp.pending === server.id
                                  ? t("Connecting…")
                                  : t("Connect")}
                              </Button>
                            ) : (
                              <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                            )}
                          </ItemActions>
                        </Item>
                        {index !== (plugins.data?.servers.length ?? 0) - 1 && (
                          <Separator />
                        )}
                      </React.Fragment>
                    );
                  })}
                </PageRows>
              )}
            </PageSection>

            <PageSection
              description={t(
                "Reviewed, first-party servers. Connect one here; the rest is set up on its page.",
              )}
              title={t("Explore plugins")}
            >
              {explore.length === 0 ? (
                <PageEmpty icon={IconCircleCheck} title={t("All connected")}>
                  {t("Every plugin in the catalogue is connected.")}
                </PageEmpty>
              ) : (
                <PageRows>
                  {explore.map((entry: CatalogueItem, index) => {
                    const need = setupNeedOf(entry, false);
                    return (
                      <React.Fragment key={entry.key}>
                        <Item data-testid={`plugin-${entry.key}`} size="sm">
                          <RowMark>
                            <VendorMark id={entry.key} name={entry.title} />
                          </RowMark>
                          <ItemContent>
                            <ItemTitle>
                              <button
                                className="truncate text-left outline-none focus-visible:underline"
                                onClick={() => setSelected(entry.key)}
                                type="button"
                              >
                                {entry.title}
                              </button>
                            </ItemTitle>
                            <ItemDescription>
                              {freeAppSummary(entry.key, entry.summary)}
                            </ItemDescription>
                          </ItemContent>
                          <ItemActions>
                            <PendingRequests
                              count={requestCounts?.byApp[entry.key] ?? 0}
                            />
                            <span className="text-muted-foreground text-xs">
                              {t("Off")}
                            </span>
                            <Button
                              disabled={connectApp.pending === entry.key}
                              onClick={() =>
                                need === "none"
                                  ? press(entry)
                                  : configure(entry.key, need)
                              }
                              size="sm"
                              variant="secondary"
                            >
                              {connectApp.pending === entry.key
                                ? t("Connecting…")
                                : need === "none"
                                  ? t("Connect")
                                  : t("Configure")}
                            </Button>
                          </ItemActions>
                        </Item>
                        {index !== explore.length - 1 && <Separator />}
                      </React.Fragment>
                    );
                  })}
                </PageRows>
              )}
            </PageSection>

            <PageSection
              description={moreAppsSectionDescription(provider)}
              title={t("More apps")}
            >
              <PageRows>
                {/*
                 * The row states the setting rather than hiding the feature. A deployment with no
                 * Composio key still says that Composio is a thing this build can do and names the
                 * variable that turns it on — a section that simply vanished would leave an
                 * administrator with nothing to search for, and nothing to tell them the handful of
                 * connectors above is not the whole story.
                 */}
                {moreApps.linked ? (
                  <Item
                    data-testid="plugin-directory"
                    /* The ACTIVE provider's own directory, by the provider rather than a path
                       written here: a hard-coded path is the lowercase spelling of a vendor name,
                       which is how this row pointed every Arcade deployment at a screen that
                       redirected it straight back. `brokerDirectory` names only routes the
                       generated route tree has, so a path no route answers does not compile. */
                    render={<Link {...paths.brokerDirectory(provider)} />}
                    size="sm"
                  >
                    <RowMark>
                      <IconApps className="size-4" />
                    </RowMark>
                    <ItemContent>
                      <ItemTitle>{t(moreApps.title)}</ItemTitle>
                      <ItemDescription>{moreApps.description}</ItemDescription>
                    </ItemContent>
                    <ItemActions>
                      <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                    </ItemActions>
                  </Item>
                ) : (
                  /* No chevron and no link: the row goes nowhere, because there is nowhere to go
                     until the key is set. */
                  <Item data-testid="plugin-directory" size="sm">
                    <RowMark>
                      <IconApps className="size-4" />
                    </RowMark>
                    <ItemContent>
                      <ItemTitle>{t(moreApps.title)}</ItemTitle>
                      <ItemDescription>
                        {t("Not set up. An administrator can configure it.")}
                        <details className="mt-2 text-xs">
                          <summary className="cursor-pointer text-primary underline-offset-2 hover:underline">
                            {t("See how to configure")}
                          </summary>
                          <p className="mt-2 text-muted-foreground">
                            {t("This is set in the server environment as")}{" "}
                            <code className="rounded bg-muted px-1 font-mono">
                              {providerVocabulary(provider).envVar}
                            </code>
                            .
                          </p>
                        </details>
                      </ItemDescription>
                    </ItemContent>
                  </Item>
                )}
              </PageRows>
            </PageSection>
          </>
        )}
        {children}
      </SettingsPage>
    </DetailPanel>
  );
}

/**
 * One app's drawer: the state, who can use it, and the actions that ask for an approval.
 *
 * The list row already names the app; this answers the two questions that do not fit a row. The
 * link to the app's own page stays, because a client, a hostname and a per-Bot grant still live
 * there.
 */
function PluginDetail({
  entry,
  server,
  youConnected,
  agentNames,
}: {
  entry: CatalogueItem | undefined;
  server: PluginServer | undefined;
  youConnected: boolean;
  agentNames: Map<string, string>;
}) {
  const { t } = useTranslation();
  const paths = useManagePaths();
  if (!entry && !server) return null;
  const title = server?.title ?? entry?.title ?? "";
  const description = server
    ? freeAppSummary(server.id, server.summary)
    : freeAppSummary(entry?.key ?? "", entry?.summary ?? "");
  const tools = server?.tools ?? [];
  const holders = [...new Set(tools.flatMap((tool) => tool.grantedTo))].map(
    (id) => agentNames.get(id) ?? id,
  );
  const writes = tools.filter((tool) => tool.effect === "write");

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-5 p-8">
      <header>
        <div className="flex items-center gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-[10px] border border-border bg-white text-zinc-900">
            <VendorMark
              id={server?.id ?? entry?.key ?? ""}
              logo={server?.logo}
              name={title}
              surface="light"
            />
          </span>
          <div>
            <h1 className="font-semibold text-xl">{title}</h1>
            <p className="text-muted-foreground text-xs">
              {entry
                ? entry.vendor === title
                  ? t("Plugin")
                  : t(entry.vendor)
                : t(server?.provenance === "custom" ? "Custom app" : "Plugin")}
            </p>
          </div>
        </div>
        <p className="mt-3 text-muted-foreground text-sm">{description}</p>
      </header>

      {!server ? (
        <p className="rounded-lg border border-border p-3 text-sm">
          {t("This app is not on yet. Connect it to make its tools available.")}
        </p>
      ) : (
        <>
          <section>
            <h2 className="font-semibold text-[15px]">{t("Who can use")}</h2>
            {holders.length === 0 ? (
              <p className="mt-2 text-muted-foreground text-sm">
                {t("No agents use this app yet.")}
              </p>
            ) : (
              <ul className="mt-2 flex flex-wrap gap-2">
                {holders.map((name) => (
                  <li
                    className="rounded-full border border-border px-2.5 py-1 text-xs"
                    key={name}
                  >
                    {name}
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-2 text-muted-foreground text-xs">
              {youConnected
                ? t("Your account is connected to this app.")
                : entry?.auth === "user-oauth"
                  ? t(
                      "Connect your own account to use this app in a conversation.",
                    )
                  : null}
            </p>
          </section>

          <section>
            <h2 className="flex items-center gap-1.5 font-semibold text-[15px]">
              <IconShieldLock className="size-4" />
              {t("What needs approval")}
            </h2>
            {writes.length === 0 ? (
              <p className="mt-2 text-muted-foreground text-sm">
                {t("Every action this app offers is read-only.")}
              </p>
            ) : (
              <ul className="mt-2 space-y-1 text-sm">
                {writes.slice(0, 6).map((tool) => (
                  <li key={tool.ref}>
                    {tool.name}
                    {tool.destructive ? (
                      <span className="ml-2 text-destructive text-xs">
                        {t("destructive")}
                      </span>
                    ) : null}
                  </li>
                ))}
                {writes.length > 6 ? (
                  <li className="text-muted-foreground text-xs">
                    {t("and {{count}} more", { count: writes.length - 6 })}
                  </li>
                ) : null}
              </ul>
            )}
          </section>
        </>
      )}

      {server ? (
        <Button
          render={(props) => <Link {...paths.plugin(server.id)} {...props} />}
          variant="secondary"
        >
          {t("Open the app page")}
        </Button>
      ) : (
        <Button
          render={(props) => (
            <Link {...paths.plugin(entry?.key ?? "")} {...props} />
          )}
          variant="secondary"
        >
          {t("Open the app page")}
        </Button>
      )}
    </div>
  );
}

/**
 * "2 requests", beside a row's summary, in the foreground colour so it is the first thing on the
 * row that reads as something to do. Nothing at zero: a count of nothing on every row is noise.
 */
function PendingRequests({ count }: { count: number }) {
  const { t } = useTranslation();
  if (count === 0) return null;
  return (
    <span className="font-medium text-foreground text-xs tabular-nums">
      {t(count === 1 ? "{{count}} request" : "{{count}} requests", { count })}
    </span>
  );
}
