import {
  IconAppsOff,
  IconArrowUpRight,
  IconCheck,
  IconChevronDown,
  IconCopy,
  IconExternalLink,
  IconPlugOff,
  IconUsers,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useParams } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AppPageHeader } from "@/components/connections/app-page-header";
import { EmailAppPasswordConnectionPage } from "@/components/connections/email-app-password-connection-page";
import { freeAppSummary } from "@/components/connections/free-apps";
import { IdentityConnectionPage } from "@/components/connections/identity-connection-page";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { parentLink } from "@/components/layout/parent-place";
import { PluginPage } from "@/components/manage/plugin-page";
import {
  BrokeredAccountRow,
  useBrokeredAccount,
} from "@/components/plugins/brokered-account-row";
import { GrantList } from "@/components/plugins/grant-list";
import { VendorMark } from "@/components/plugins/vendor-mark";
import { RoutinesConnectionPage } from "@/components/routines/routines-connection-page";
import { SettingsPage } from "@/components/settings/settings-page";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import i18n from "@/i18n";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { client } from "@/lib/client";
import { githubOAuthAppUrl } from "@/lib/connections/oauth-app";
import { ALWAYS_ON_APP } from "@/lib/connections/rows";
import {
  appIsConnectable,
  connectingCase,
  setupNeedOf,
  setupVerdict,
} from "@/lib/connections/setup";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { appConfig } from "@/lib/generated/application-config";
import { identityProvidersQueryOptions } from "@/lib/identity/queries";
import { useManagePaths } from "@/lib/manage-paths";
import { useConnectionEnding } from "@/lib/plugins/connection-ending";
import {
  ConnectSetupRequiredError,
  connectAccountMutationOptions,
  disconnectOwnConnectionMutationOptions,
  type OwnDisconnection,
  registerOAuthClientMutationOptions,
} from "@/lib/plugins/mutations";
import {
  brokeredProvenance,
  disconnectSiblingsNotice,
} from "@/lib/plugins/provider-vocabulary";
import {
  connectionSiblingsQueryOptions,
  connectionsQueryOptions,
  type PluginServer,
  personalConnections,
  pluginsPageQueryOptions,
  pluginsProvider,
} from "@/lib/plugins/queries";
import { searchTextEntry } from "@/lib/search-text";

/**
 * Whether this server is reached through Composio AS THIS PERSON.
 *
 * A Shared app is also `provenance === "composio"` — it is still Composio that holds the account —
 * but there is no "your account" here to confirm: the one account is the deployment's, and every
 * Bot holding a grant acts as it regardless of who is asking. Exported so the test for this file can
 * pin the distinction without rendering the page.
 */
export function brokeredFor(server: PluginServer | undefined): boolean {
  /*
   * A FILTER, so it asks whether the row came through a broker at all and needs no vendor name: one
   * provider holds rows at a time (spec D3). Naming the vendor on this page is a different question
   * and reads the active provider, below.
   */
  return (
    server !== undefined &&
    brokeredProvenance(server.provenance) &&
    server.accountMode !== "shared"
  );
}

/** The longest action name this page will repeat back. Real ones are far shorter. */
const MAX_LANDED_ACTION = 200;

/**
 * The action the verifier's redirect says was just authorized, or null.
 *
 * A TRIMMED, BOUNDED NAME AND NOTHING ELSE: it is read off a query string, which anybody can write
 * on this origin, so it is only ever drawn as a quoted name inside this page's own sentence and
 * never as a sentence of its own.
 */
export function landedActionFrom(action: string | undefined): string | null {
  const trimmed = (action ?? "").trim();
  return trimmed.length > 0 && trimmed.length <= MAX_LANDED_ACTION
    ? trimmed
    : null;
}

/** What the landing says about the action somebody has just come back from authorizing. */
export function landedActionNotice(action: string): string {
  return i18n.t("You just authorized {{action}}.", { action });
}

/**
 * One service, and whether a Bot may read it as you.
 *
 * Its own page rather than a switch on the list, because what a connector needs from a person is not
 * fixed. Drive needs one consent and nothing else; a vendor that scopes access per workspace, or per
 * folder, or asks which of several accounts to use, needs somewhere to ask. This is that somewhere,
 * before there is anything to put in it.
 */
export const Route = createFileRoute("/_authed/_app/connections/$key")({
  component: RouteComponent,
  /*
   * `?linked=` is how the GitHub account-link callback reports back to GitHub's page: `github` on
   * success, `github-taken` when that account belongs to another OpenBot user, `failed` otherwise.
   *
   * `?action=` is the verifier's redirect saying WHICH action the consent just completed was for,
   * so an app's page can land on it rather than on the app.
   *
   * Each key is omitted when absent rather than set to undefined, which would make `search` a
   * required prop on every Link to this route. Read as text whatever the router parsed it into
   * (`searchText`): an action name made of digits or shaped like JSON arrives as a number or an
   * object, and a `typeof` guard would land the page on the app as though the verifier had never
   * said which action it was.
   */
  validateSearch: (
    search: Record<string, unknown>,
  ): { linked?: string; action?: string; connect?: true } => ({
    ...searchTextEntry("linked", search.linked),
    ...searchTextEntry("action", search.action),
    /*
     * `?connect=true` is Browse apps sending somebody here to finish adding an app that takes a
     * key: the page opens with the key form. Read once and dropped, so a reload does not reopen it.
     */
    ...(search.connect === true || search.connect === "true"
      ? { connect: true as const }
      : {}),
  }),
});

/**
 * GitHub and Slack are accounts this deployment links to a person, not apps an administrator
 * enabled, so they have a page of their own; every other key is an app.
 */
function RouteComponent() {
  const { key } = Route.useParams();
  const { linked, connect } = Route.useSearch();
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const providers = useQuery(identityProvidersQueryOptions());
  // Held for this visit, keyed on the app, and dropped from the address below.
  const [arrival] = useState(() => ({ key, connect: connect === true }));
  const startConnect = arrival.key === key && arrival.connect;
  const navigate = Route.useNavigate();
  useEffect(() => {
    if (connect === undefined) return;
    navigate({ search: ({ connect: _c, ...rest }) => rest, replace: true });
  }, [connect, navigate]);
  if (key === "github" || key === "slack") {
    return <IdentityConnectionPage linked={linked} provider={key} />;
  }
  /*
   * The GitHub MCP app is the same vendor. With the deployment's GitHub App configured, the person
   * connects through the identity page and the MCP server uses that same user token; the OAuth
   * client dialog would be a second setup for one account.
   */
  if (key === "github-mcp" && providers.data?.github) {
    return <IdentityConnectionPage linked={linked} provider="github" />;
  }
  // Routines has nothing to connect or switch: its page says what it is and leads to the routines.
  if (key === ALWAYS_ON_APP) return <RoutinesConnectionPage />;
  if (key === "email-app-password") return <EmailAppPasswordConnectionPage />;
  /*
   * The personal edition's app page is the whole app: turning it on, your account, its tools and
   * which Bots use them, because one person makes all of those decisions. A per-action
   * authorization (`?action=`) keeps its own page, which is what that flow comes back to.
   */
  /*
   * The personal edition's app page is the same page as the team one: one person connects the
   * account, and the management only the old PluginPage had comes as one section at the bottom.
   */
  return <AppConnectionPage personal={personal} startConnect={startConnect} />;
}

function AppConnectionPage({
  startConnect,
  personal,
}: {
  startConnect: boolean;
  personal: boolean;
}) {
  const { t } = useTranslation();
  const { key } = useParams({
    from: "/_authed/_app/connections/$key",
  });
  const { action } = Route.useSearch();
  const paths = useManagePaths();
  /*
   * `?action=` IS READ ONCE HERE AND DROPPED FROM THE URL BELOW, BUT IT FEEDS TWO THINGS.
   *
   * Its only sender is the per-action verifier's redirect (`server/src/plugins/routes.ts`), so it is
   * a report of a consent that has just completed — news exactly once. Left in the address bar it is
   * read again on every reload and back-navigation, and "You just authorized X" is redrawn about a
   * consent that may be hours old. That is the omission the Connections list closed for its own
   * three report parameters.
   *
   * It is NOT only the notice, though: the same value marks the matching row of the grant list with
   * `data-landed`, and that list draws only once its own read answers — which can be well after the
   * strip has landed. So the strip is safe only because BOTH readers draw from this snapshot, never
   * from the live search: read live, the notice would vanish with the parameter and the grant list
   * would come up with nothing marked. The mark is the same news as the notice, so it is right for
   * both to outlive the URL for this visit and for both to be gone on a reload.
   *
   * KEYED ON THE APP, so a snapshot taken on one app's page is never repeated on another's should the
   * router keep this component mounted across a change of `$key`.
   */
  const [arrival] = useState(() => ({
    key,
    landedAction: landedActionFrom(action),
  }));
  const navigate = Route.useNavigate();
  /*
   * ONE NAVIGATE, the same shape as the Connections list's: `search` replaces the whole object, so
   * a strip is written as dropping its keys from what is there and keeping the rest, never as a
   * rebuilt object. `linked` belongs to GitHub's page, which is not this one, so `action` is the
   * only one dropped.
   */
  useEffect(() => {
    if (action === undefined) return;
    navigate({ search: ({ action: _a, ...rest }) => rest, replace: true });
  }, [action, navigate]);
  const plugins = useQuery(pluginsPageQueryOptions());
  const connections = useQuery(connectionsQueryOptions());
  const [notice, setNotice] = useState<string | null>(null);
  /* What a successful disconnect answered, kept as data rather than a sentence so the vendor's
     own access page can be a real link. */
  const [disconnected, setDisconnected] = useState<OwnDisconnection | null>(
    null,
  );
  const queryClient = useQueryClient();

  const connect = useMutation({
    ...connectAccountMutationOptions(),
    onError: (thrown: Error) =>
      setNotice(
        thrown instanceof ConnectSetupRequiredError
          ? t("This app isn't set up yet. Finish its setup before connecting.")
          : thrown.message,
      ),
    /*
     * A full page navigation, not a fetch. The consent screen is the vendor's own and has to be shown
     * to you in your own browser; there is deliberately nothing here that could complete it for you.
     */
    onSuccess: (start) => {
      /*
       * A 200 with no url on it is not a url to follow. Every press that reaches here is on a
       * `user-oauth` catalogue entry, whose half of that route always mints one or refuses — so
       * this is the server having answered something this page does not understand, and saying so
       * is the only honest thing left. Assigning it navigated to a page called `undefined` on this
       * deployment's own origin. See `connectAccountMutationOptions`.
       *
       * `{ connected: true }` is a brokered app's answer and never this half's, so it is the same
       * not-understood answer here.
       */
      const authorizationUrl =
        start !== null && "authorizationUrl" in start
          ? start.authorizationUrl
          : null;
      if (authorizationUrl === null) {
        setNotice(
          t(
            "Couldn't start connecting, so nothing was connected. Try again, or ask an admin if it keeps happening.",
          ),
        );
        return;
      }
      window.location.href = authorizationUrl;
    },
  });

  const disconnectOwn = useMutation({
    ...disconnectOwnConnectionMutationOptions(queryClient),
    onSuccess: (answer) => {
      setNotice(null);
      setDisconnected(answer);
    },
    onError: (thrown: Error) => setNotice(thrown.message),
  });

  const entry = plugins.data?.catalogue.find((item) => item.key === key);
  const server = (plugins.data?.servers ?? []).find((s) => s.id === key);
  /*
   * WHETHER THIS APP CAN BE CONNECTED HERE, which is not the same as whether its row exists (#373).
   * The server says, per app, whether the person pressing Connect may have it added without an
   * administrator (`selfEnable`): an app that registers its own OAuth client, so the row holds no
   * secret of anybody's. `appIsConnectable` reads that answer rather than re-deriving the rule, so
   * this page and the route that actually adds the row cannot disagree.
   */
  const enabled = appIsConnectable({
    added: server !== undefined,
    selfEnable: entry?.selfEnable,
  });
  /*
   * READ THROUGH `personalConnections`, never the raw list: a Shared app's row is the deployment's
   * one standing account, not this person's, and `find` over the unfiltered rows would have handed
   * it to this page as if it were.
   */
  const heldConnection = personalConnections(
    connections.data?.connections ?? [],
  ).find((row) => row.serverId === key);
  const connection = heldConnection?.revoked ? undefined : heldConnection;
  /*
   * Asked of the row rather than the catalogue, because a brokered app has no catalogue entry at
   * all: the deployment recorded how it is reached when the app was enabled, and that record is the
   * only thing here that knows.
   */
  const brokered = brokeredFor(server);
  /*
   * THE VENDOR'S NAME, from the active provider and never from a row: a deployment with the key set
   * and nothing enabled has no row, and a row cannot say which broker holds the account.
   */
  const provider = pluginsProvider(plugins.data);
  /*
   * WHAT A DISCONNECT WOULD ALSO END, asked only while there is an account for it to end. The query
   * is gated on the connection and its answer is read only through the same gate, so a cached answer
   * from before a disconnect is never drawn beside "Connect".
   */
  const ending = useConnectionEnding(key);
  const siblings = useQuery({
    ...connectionSiblingsQueryOptions(key),
    enabled: brokered && connection !== undefined && !ending,
  });
  const siblingsNotice =
    brokered && connection !== undefined && siblings.data
      ? disconnectSiblingsNotice(siblings.data)
      : null;
  /* From the snapshot above and never from the live search, which is stripped. */
  const landedAction = arrival.key === key ? arrival.landedAction : null;
  /*
   * THE GRANT LIST IS DRAWN WHERE THE BROKER AUTHORIZES PER ACTION, read off the declared
   * capability and never off the vendor's name. The server computes `authorizesPerAction` from the
   * same expression `/servers/:id/authorize` behind the Authorize button gates on, so the list this
   * screen draws and the route its buttons call cannot key on different facts. `provider ===
   * "arcade"` keyed on a different one: the day a broker named arcade is reached with that flow
   * absent, this drew the list and every press 503'd. False on Composio — whose auth config fixes
   * one state for the whole toolkit — so every Composio render is unchanged.
   */
  const perActionGrants = plugins.data?.authorizesPerAction ?? false;
  /* Who is asking only matters to a Shared app's Authorize, so it is not read for anything else. */
  const sharedHere = server?.accountMode === "shared";
  const me = useQuery({
    ...currentUserQueryOptions(),
    enabled: perActionGrants && sharedHere,
  }).data;
  const isAdmin = me?.role === "admin";
  const appNames = [key, server?.title ?? key];

  /* Everything the brokered row below reads and does. See `brokered-account-row.tsx`. */
  const brokeredAccount = useBrokeredAccount({
    authScheme: server?.authScheme ?? null,
    /* The same capability the grant list below is drawn on: a broker that approves per action takes
       a consent over the connection that stands. */
    reconnectsInPlace: perActionGrants,
    brokered,
    configured: plugins.data?.composioConfigured ?? false,
    recorded: connection !== undefined,
    report: setNotice,
    returnTo: "settings",
    serverId: key,
    /*
     * Off the same row `recorded` is read from, and absent where you have never connected this app:
     * with no row there is nothing that could have been checked, which is what the server's own
     * columns default to. The three are optional on the type because that endpoint concatenates two
     * reads and only a brokered row carries them.
     */
    verified: connection?.verified ?? false,
    verifiedAt: connection?.verifiedAt ?? null,
    /*
     * PASSED THROUGH UNFLATTENED, unlike the two above. Their fallbacks are the server's own column
     * defaults, so an absent field and a recorded one mean the same thing; this one's null is the
     * server saying the last check of this key spent nothing, which is a different fact from having
     * been told nothing. Collapsing the two would hand the row a verdict on every page load that
     * has no record behind it.
     */
    probe: connection?.probe,
    /*
     * AND THIS ONE IS FLATTENED AGAIN, because it is a gate and not a verdict. `probe` is the
     * record of what the last check spent and this is whether the app has anything to check with
     * today — two questions, which is why they are two fields: gating the Re-check button on the
     * record left a key nothing was ever spent on unable to ever have anything spent on it. A
     * missing gate and a closed gate are the same gate, so absent collapses to false here where a
     * missing verdict above may not collapse to a null one.
     */
    checkable: connection?.checkable ?? false,
  });

  /*
   * The header's setup state. These hooks sit above every early return, as hooks must: the page
   * branches below decide what to draw, not which hooks exist.
   */
  const currentUser = useQuery(currentUserQueryOptions()).data;
  const [clientDialog, setClientDialog] = useState(false);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [copied, setCopied] = useState(false);
  const [copiedRedirect, setCopiedRedirect] = useState(false);
  const registerClient = useMutation(
    registerOAuthClientMutationOptions(queryClient),
  );
  const requestAccess = useMutation({
    mutationFn: () =>
      client("/api/plugins/access-requests", {
        method: "POST",
        body: { app: key },
        fallback: "That request could not be sent.",
      }),
  });

  /*
   * BOTH READS ARE WAITED FOR, BECAUSE EVERY FACT THE BROKERED ROW BELOW DRAWS COMES FROM THE SECOND
   * ONE. `recorded`, `verified`, `verifiedAt`, `probe` and `checkable` are all off `connection`,
   * and this gated on `plugins` alone — so a connections read still in flight drew the row with the
   * whole of its state defaulted to "you have never connected this".
   */
  if (plugins.isPending || connections.isPending) {
    return <PageShell title={t("Account")}>{null}</PageShell>;
  }

  const back = {
    label: t("Connections"),
    linkProps: parentLink("/connections"),
  };

  /*
   * AND A CONNECTIONS READ THAT FAILED IS SAID RATHER THAN DEFAULTED, WHICH IS WHAT THIS PAGE DID
   * WITH IT.
   *
   * Nothing read `connections.error`, so a 500 from `/api/plugins/connections` left `connection`
   * undefined and the row was handed `recorded: false, verified: false, probe: undefined,
   * checkable: false` — a connection nobody has made. For a brokered key app whose last check did
   * not come back clean, that is the exact state this whole feature exists to keep visible: the page
   * dropped the sentence, hid Disconnect AND Re-check, and drew Connect instead. Pressing it opens
   * the form and the route refuses the submission — "you already have an account, disconnect it
   * first" — so the only two controls that could end the state are the two the page just withdrew,
   * and no error text appears anywhere, because `connect.onError` is this route's only error branch.
   *
   * SAID BEFORE THE ROW RATHER THAN INSTEAD OF IT, and the row is not drawn at all: a row whose
   * entire content is connection state has nothing honest to say when that state could not be read.
   */
  if (connections.error) {
    return (
      <PageShell backButton={back} title={server?.title ?? key}>
        <p className="mt-12 text-destructive text-sm" role="alert">
          {t(
            "Couldn't load this connection. Reload the page, or ask an admin if it keeps happening.",
          )}
        </p>
      </PageShell>
    );
  }

  /*
   * The same for the plugin list. Every branch below decides what this connector is from it, and
   * without it they concluded there is none: "This is not a service you connect for yourself",
   * about a connector this person may hold right now.
   */
  if (!plugins.data) {
    return (
      <PageShell backButton={back} title={key}>
        <p className="mt-12 text-destructive text-sm" role="alert">
          {t(
            "Couldn't load this app. Reload the page, or ask an admin if it keeps happening.",
          )}
        </p>
      </PageShell>
    );
  }

  /*
   * A SERVER ADDED BY ITS ADDRESS HAS NO CATALOGUE ENTRY (#559). Every branch below decides from
   * `entry`, the catalogue's record; with none, it concluded "App not found" about a server that is
   * listed, has tools and can be removed. Its page is the server's own record: name, address and
   * the same management section the catalogue apps get.
   */
  if (!entry && server && server.provenance === "custom") {
    return (
      <PageShell backButton={back} title={server.title}>
        <AppPageHeader
          description={server.summary || server.url}
          mark={
            <VendorMark
              id={server.id}
              logo={server.logo}
              name={server.title}
              surface="light"
            />
          }
          name={server.title}
        />
        <PluginPage embedded pluginKey={key} />
      </PageShell>
    );
  }

  /*
   * A COMPOSIO APP ON A DEPLOYMENT WITH NO COMPOSIO KEY, BEFORE EITHER BRANCH BELOW DRAWS A ROW.
   *
   * The list on the way in no longer offers one, but a link from elsewhere still lands here, and the
   * brokered row's own sentence for this case names an environment variable — an instruction for
   * whoever runs the deployment, read by somebody who cannot act on it.
   */
  if (server?.provenance === "composio" && !plugins.data.composioConfigured) {
    return (
      <PageShell backButton={back} title={server.title}>
        <AppPageHeader
          description={t("This app is not available in this deployment yet.")}
          mark={
            <VendorMark
              id={server.id}
              logo={server.logo}
              name={server.title}
              surface="light"
            />
          }
          name={server.title}
        />
        <PageEmpty icon={IconPlugOff} title={t("Not set up yet")}>
          An admin has to turn on {server.title} before anyone can connect it.
        </PageEmpty>
      </PageShell>
    );
  }

  /*
   * A SHARED APP, BEFORE THE BROKERED BRANCH BELOW GETS A LOOK AT IT.
   *
   * `brokered` above already reads false for one of these — `brokeredFor` is what pulls a Shared
   * app out of that branch — so without one of its own here it would fall all the way to the
   * `user-oauth` branch and draw "Your account" with a Connect button over an account that is not
   * this person's to connect, confirm or disconnect. There is nothing to decide: the account is the
   * deployment's, every Bot holding a grant already acts as it, and this page says so and stops.
   */
  if (server?.accountMode === "shared") {
    return (
      <PageShell backButton={back} title={server.title}>
        <AppPageHeader
          description={t(
            "Shared by your organisation. Agents act as the team account.",
          )}
          mark={
            <VendorMark
              id={server.id}
              logo={server.logo}
              name={server.title}
              surface="light"
            />
          }
          name={server.title}
        />
        {/*
         * THE LANDING NOTICE BELONGS HERE TOO, because a Shared app's account is the deployment's
         * and the verifier lands BOTH holders on this page. Without it the one flow whose Authorize
         * is admin-only completed a consent at the vendor and came back to a screen that named
         * nothing — the grant list's mark alone, several rows down a search box, is not the page
         * saying what just happened.
         */}
        {landedAction ? (
          <p
            className="text-sm"
            data-landed-action={landedAction}
            role="status"
          >
            {landedActionNotice(landedAction)}
          </p>
        ) : null}

        {/* One fact, so no heading and no actions: there is nothing here for this person to do. */}
        <PageSection>
          <PageRows className="mt-0">
            <Item size="sm">
              <ItemContent>
                <ItemTitle>{t("Team account")}</ItemTitle>
                <ItemDescription>
                  {t(
                    "Shared by your organisation. Agents act as the team account.",
                  )}
                </ItemDescription>
              </ItemContent>
            </Item>
          </PageRows>
        </PageSection>

        {/* State is shown to everyone; minting a consent is the administrator's act. */}
        {perActionGrants ? (
          <GrantList
            appNames={appNames}
            canAuthorize={isAdmin}
            landedAction={landedAction}
            returnTo="settings"
            serverId={key}
          />
        ) : null}
      </PageShell>
    );
  }

  /*
   * A brokered app, before the catalogue is consulted at all.
   *
   * It has no catalogue entry, so the branch below would find no `entry`, decide the deployment has
   * no connector by that name, and say so under the raw id — about the one connector the list on the
   * way in demonstrably drew a row for. Falling through to the `user-oauth` branch instead is no
   * better: its title and summary are the catalogue's, and there is none.
   */
  /*
   * AN APP THAT CAN ONLY HOLD A SHARED ACCOUNT, NOT YET MADE SHARED. It signs in with this
   * deployment's own client, so there is no account here that is this person's: the server refuses
   * a personal Connect, and this page draws none. Read off the listing's `sharedOnly`, never off the
   * app's name. The list on the way in leaves it out; a link from elsewhere still lands here.
   */
  if (brokered && server?.sharedOnly) {
    return (
      <PageShell backButton={back} title={server.title}>
        <AppPageHeader
          description={t("You don't connect this app yourself.")}
          mark={
            <VendorMark
              id={server.id}
              logo={server.logo}
              name={server.title}
              surface="light"
            />
          }
          name={server.title}
        />
        <PageEmpty icon={IconUsers} title={t("Shared account only")}>
          {t(
            "An admin connects {{title}} once as a shared account and gives it to agents.",
            { title: server.title },
          )}
        </PageEmpty>
      </PageShell>
    );
  }

  if (brokered && server) {
    /* Bound once because the row below is told it twice — once inside the whole disconnected
       sentence and once on its own — and two copies of it would drift. */
    const reassurance = t("No agent can use this as you.");
    /* Where the next step is. Connect asks for the whole app on every broker. Where the broker also
       approves one action at a time, the action list underneath is the other way in, and the
       sentence names both. */
    const trip = perActionGrants
      ? t(
          "Connecting takes you to {{title}} to approve access. You can also authorize only the actions you want below.",
          { title: server.title },
        )
      : t("Connecting takes you to {{title}} to approve access.", {
          title: server.title,
        });

    return (
      <PageShell backButton={back} title={server.title}>
        <AppPageHeader
          description={t(
            "Agents use this as you, and see only what you can see.",
          )}
          mark={
            <VendorMark
              id={server.id}
              logo={server.logo}
              name={server.title}
              surface="light"
            />
          }
          name={server.title}
        />
        {notice ? (
          <p className="break-words text-destructive text-sm" role="alert">
            {notice}
          </p>
        ) : null}

        {landedAction ? (
          <p
            className="text-sm"
            data-landed-action={landedAction}
            role="status"
          >
            {landedActionNotice(landedAction)}
          </p>
        ) : null}

        {/* One decision, so no heading: it would only repeat the row's own title. */}
        <PageSection>
          <PageRows className="mt-0">
            <BrokeredAccountRow
              account={brokeredAccount}
              edition={paths.edition}
              reader="person"
              startConnect={startConnect}
              /* Said beside the button rather than after it: disconnecting ends the account at
                 Composio, so what it undoes is not the row here but the grant on your own mailbox,
                 and connecting again is a fresh consent. */
              connectedDescription={t(
                "Agents you allow use your {{title}} as you. Disconnecting removes their access everywhere.",
                { title: server.title },
              )}
              disconnectedDescription={`${reassurance} ${trip}`}
              /* What is true either way. The trip to Composio is not — an app whose key somebody
                 types never leaves this page — but which Bots can read this person's mail is the
                 whole point of the screen and holds for both kinds. */
              disconnectedReassurance={reassurance}
              notice={siblingsNotice ?? undefined}
              provider={provider}
              title={server.title}
            />
          </PageRows>
        </PageSection>

        {perActionGrants ? (
          <GrantList
            appNames={appNames}
            canAuthorize
            landedAction={landedAction}
            returnTo="settings"
            serverId={key}
          />
        ) : null}
      </PageShell>
    );
  }

  /*
   * A free app with nothing to connect: search, or Routines. It is on for every Bot once an admin
   * enables it, so the page says which state it is in rather than drawing an account it does not have.
   */
  if (entry && (entry.auth === "none" || entry.auth === "builtin")) {
    return (
      <PageShell backButton={back} title={entry.title}>
        <AppPageHeader
          description={
            entry ? t(freeAppSummary(entry.key, entry.summary)) : undefined
          }
          mark={
            <VendorMark id={entry.key} name={entry.title} surface="light" />
          }
          name={entry.title}
        />
        <PageEmpty
          icon={enabled ? IconCheck : IconPlugOff}
          title={enabled ? t("On") : t("Not active yet")}
        >
          {enabled
            ? t("Every agent can use this today.")
            : t("An admin has to turn this on before anyone can use it.")}
        </PageEmpty>
      </PageShell>
    );
  }

  /*
   * A vendor that is not reached as a person has nothing here for anybody to decide, and one an
   * administrator has not enabled cannot be consented to — there is no OAuth client behind it. Both
   * say which it is rather than drawing a switch that cannot work.
   */
  /*
   * A KEY APP IS THE TEAM EDITION'S SHARED ACCOUNT, and the personal edition's own token. In Solo
   * the one person adds the app and pastes its key on this page, so falling on "Conta
   * compartilhada" here was a dead end: the list's "Configurar" led to a screen with nothing to
   * configure. The team edition has nothing for a member to do with a deployment token.
   */
  /* An administrator is the one who can finish a key app's setup, and in the team edition that
     happens on the admin's own page. */
  const canAdminConfigure = personal || currentUser?.role === "admin";
  if (
    entry?.auth !== "user-oauth" &&
    !(personal && entry?.auth === "deployment-bearer")
  ) {
    return (
      <PageShell backButton={back} title={entry?.title ?? key}>
        <AppPageHeader
          description={t("You don't connect this app yourself.")}
          mark={
            entry ? (
              <VendorMark id={entry.key} name={entry.title} surface="light" />
            ) : undefined
          }
          name={entry?.title ?? key}
        />
        <PageEmpty
          action={
            entry && canAdminConfigure ? (
              <Button
                render={(props) => (
                  <Link
                    params={{ key: entry.key }}
                    to="/admin/plugins/$key"
                    {...props}
                  />
                )}
              >
                {t("Configure")}
                <IconArrowUpRight />
              </Button>
            ) : undefined
          }
          icon={entry ? IconUsers : IconAppsOff}
          title={entry ? t("Shared account") : t("App not found")}
        >
          {entry
            ? t(
                "Agents use one shared account for this app, the same for everybody.",
              )
            : t("Turno has no app by that name.")}
        </PageEmpty>
      </PageShell>
    );
  }

  const hasClient = server?.hasCredential === true;
  /* The same rule the lists read: what is missing, and who can type it. */
  const need = setupNeedOf(entry, hasClient);
  const needsClient = need === "oauth-client" && connection === undefined;
  /*
   * WHICH OF THE THREE SENTENCES THE CARD DRAWS (#373 review): the app is connectable here, or it is
   * not and what is missing is this deployment's client, a key somebody types, or nothing at all.
   */
  const caseKind = connectingCase({
    connectable: enabled,
    needsClient,
    needsKey: need === "credential",
  });
  const canConfigure = personal || currentUser?.role === "admin";
  const redirectUri = connections.data?.redirectUri ?? null;
  /*
   * GitHub's own app form accepts the callback as a query parameter; every other vendor gets its
   * setup page. The callback is shown beside the link either way, because a copied address is what
   * works if the vendor changes the form.
   */
  const appSetupUrl =
    entry.key === "github-mcp"
      ? redirectUri
        ? githubOAuthAppUrl({
            callbackUrl: redirectUri,
            name: appConfig.brand.productName,
          })
        : "https://github.com/settings/applications/new"
      : (entry.clientSetupUrl ?? entry.docsUrl);
  const verdict = setupVerdict({
    connected: connection !== undefined,
    need,
    canConfigure,
  });
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2_000);
    } catch {
      // A browser that refuses the clipboard leaves the address in the address bar.
    }
  };
  const copyRedirect = async () => {
    if (!redirectUri) return;
    try {
      await navigator.clipboard.writeText(redirectUri);
      setCopiedRedirect(true);
      window.setTimeout(() => setCopiedRedirect(false), 2_000);
    } catch {
      // The address is shown beside the button; selecting it by hand still works.
    }
  };
  const saveClient = async () => {
    await registerClient.mutateAsync({
      serverId: key,
      clientId: clientId.trim(),
      clientSecret: clientSecret.trim(),
    });
    setClientDialog(false);
    setClientId("");
    setClientSecret("");
    connect.mutate(key);
  };
  const connectLabel =
    verdict === "configure"
      ? t("Configure")
      : verdict === "ask-admin"
        ? t("Ask the administrator")
        : heldConnection?.revoked
          ? t("Reconnect")
          : t("Connect");
  /*
   * THE BADGE'S THREE WORDS (#373 review): "Connected", "Not connected", and — for an app this page
   * cannot connect — "Not available". "Not active" described a switch in the deployment's settings;
   * what is true for the person is that this app is not available to connect here. All three not-on
   * states share the same muted pill: the colour must not promise that one is closer than another.
   */
  const stateLabel = connection
    ? t("Connected")
    : enabled
      ? t("Not connected")
      : t("Not available");
  const AppMark = () => (
    <VendorMark
      id={entry.key}
      name={entry.title}
      className="size-7"
      surface="light"
    />
  );

  /*
   * THE PAGE NAMED ITSELF NOWHERE ON SCREEN. `PageShell` keeps its title for a screen reader only, and
   * this page was passing it a mark and a description nothing drew: somebody arriving from the list saw
   * a trail, a status badge and a table, with no statement of which app they were on — and on a phone,
   * where the trail is one level, not even the name (#378, Atlas). The header below draws the app's own
   * mark, its name and its one sentence, and the control that matters beside them.
   *
   * THE STATE IS SAID ONCE. It used to appear three times on this page: as a badge in the page bar, as
   * the connection row's title, and again over the date. The header carries the one statement; the rows
   * below say what the account is and when it was connected, and no longer repeat the word.
   */
  return (
    <SettingsPage backButton={back} title={entry.title} width="standard">
      <AppPageHeader
        action={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              onClick={() => void copyLink()}
              size="sm"
              type="button"
              variant="outline"
            >
              <IconCopy />
              {copied ? t("Link copied") : t("Copy link")}
            </Button>
            {!personal && !connection && enabled ? (
              <Button
                disabled={
                  connect.isPending ||
                  requestAccess.isPending ||
                  registerClient.isPending
                }
                onClick={() => {
                  if (needsClient) {
                    if (canConfigure) setClientDialog(true);
                    else requestAccess.mutate();
                    return;
                  }
                  setNotice(null);
                  connect.mutate(key);
                }}
                size="sm"
                type="button"
              >
                {requestAccess.isSuccess ? t("Request sent") : connectLabel}
                {needsClient && !canConfigure ? null : <IconArrowUpRight />}
              </Button>
            ) : null}
          </div>
        }
        description={t(entry.summary)}
        mark={<AppMark />}
        name={entry.title}
        state={{ label: stateLabel, connected: connection !== undefined }}
      />
      {notice ? (
        <p className="break-words text-destructive text-sm" role="alert">
          {notice}
        </p>
      ) : null}
      {requestAccess.error ? (
        <p className="break-words text-destructive text-sm" role="alert">
          {requestAccess.error.message}
        </p>
      ) : null}

      {disconnected ? (
        <p className="text-sm" role="status">
          {t("Disconnected here.")}{" "}
          {disconnected.manageAccessUrl ? (
            <>
              {t(
                "To remove access in {{app}} too, open the app's own access page.",
                { app: entry.vendor },
              )}{" "}
              <a
                className="underline underline-offset-2"
                href={disconnected.manageAccessUrl}
                rel="noreferrer"
                target="_blank"
              >
                {t("Open {{app}} access page", { app: entry.vendor })}
              </a>
              .
            </>
          ) : null}
        </p>
      ) : null}

      {entry.examplePrompts && entry.examplePrompts.length > 0 ? (
        <PageSection
          className="mt-8"
          description={t(
            "These open a new conversation with the request already written.",
          )}
          title={t("Try asking")}
        >
          <div className="mt-3 grid gap-2 sm:grid-cols-3">
            {entry.examplePrompts.slice(0, 3).map((prompt) => (
              <Link
                className="flex items-start gap-2.5 rounded-xl border border-border bg-card p-3 text-left text-sm leading-snug transition-colors hover:bg-muted/60"
                key={prompt}
                search={{ ask: t(prompt), connection: entry.key }}
                to="/"
              >
                <VendorMark
                  className="mt-0.5 size-5 shrink-0"
                  id={entry.key}
                  name={entry.title}
                />
                <span className="line-clamp-3">{t(prompt)}</span>
              </Link>
            ))}
          </div>
        </PageSection>
      ) : null}

      {/*
       * The personal edition's connection rows come from the app's own setup block below: the OAuth
       * client row, the token row and the account row are the same components the admin's page
       * draws, so Solo and Equipes cannot drift apart in a sentence.
       */}
      {personal ? null : (
        <PageSection className="mt-8" title={t("Connection")}>
          <PageRows>
            <Item size="sm">
              <ItemContent>
                {/*
                  THE CARD NAMES THE THING, NOT THE STATE (#378b). The header's badge already says
                  "Not connected", and the card title repeated it a line lower — the same two words
                  twice, which is what made this page feel like it was telling somebody off. The card
                  is about their account, whether or not there is one yet.
                */}
                <ItemTitle>{t("Your account")}</ItemTitle>
                <ItemDescription>
                  {/*
                    ONE SENTENCE PER SITUATION, AND THE APP'S NAME IN EACH (#373 review). The old
                    text talked about an OAuth client and about "turning this on" — the deployment's
                    own machinery — and the blocked case promised an administrator who may not exist.
                    The link that finishes the setup, for whoever can finish it, is beside this row.
                  */}
                  {needsClient
                    ? t(
                        "{{app}} isn't available to connect in {{product}} yet.",
                        {
                          app: entry.title,
                          product: appConfig.brand.productName,
                        },
                      )
                    : !enabled && caseKind === "needs-key"
                      ? t("To connect {{app}}, paste your API key.", {
                          app: entry.title,
                        })
                      : !enabled
                        ? t("{{app}} has no account to connect here.", {
                            app: entry.title,
                          })
                        : connection
                          ? t(
                              "Agents you allow use this as you, and see only what you can see.",
                            )
                          : t(
                              "No agent can use this as you. Connecting takes you to {{vendor}} to approve access.",
                              { vendor: entry.vendor },
                            )}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                {connection ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button size="sm" type="button" variant="outline">
                          <span
                            aria-hidden="true"
                            className="size-1.5 rounded-full bg-emerald-500"
                          />
                          {t("Manage")}
                          <IconChevronDown />
                        </Button>
                      }
                    />
                    <DropdownMenuContent align="end" className="w-auto">
                      <DropdownMenuItem
                        className="whitespace-nowrap"
                        disabled={disconnectOwn.isPending}
                        onClick={() => {
                          setDisconnected(null);
                          disconnectOwn.mutate(key);
                        }}
                        variant="destructive"
                      >
                        {t("Disconnect your {{title}} account", {
                          title: entry.title,
                        })}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : enabled && needsClient && !canConfigure ? (
                  <span className="text-muted-foreground text-xs">
                    {t("Ask an administrator")}
                  </span>
                ) : null}
              </ItemActions>
            </Item>
            {connection ? (
              <>
                <Separator />
                <Item size="sm">
                  <ItemContent>
                    <ItemTitle>{t("Allowed")}</ItemTitle>
                    <ItemDescription className="line-clamp-none">
                      {connection.scope ||
                        t("{{app}} did not say which permissions it grants.", {
                          app: entry.vendor,
                        })}
                    </ItemDescription>
                  </ItemContent>
                </Item>
                <Item size="sm">
                  <ItemContent>
                    <ItemTitle>{t("Connected on")}</ItemTitle>
                  </ItemContent>
                  <ItemActions>
                    <span className="text-muted-foreground text-xs">
                      {new Date(connection.connectedAt).toLocaleString(
                        i18n.language,
                      )}
                    </span>
                  </ItemActions>
                </Item>
              </>
            ) : null}
          </PageRows>
        </PageSection>
      )}

      {personal ? <PluginPage embedded pluginKey={key} /> : null}

      <PageSection className="mt-8" title={t("Information")}>
        {/*
         * NO DESCRIPTION HERE (#378b). The header above already says what the app does, in the same
         * words — the paragraph that stood here repeated it a few hundred pixels lower, which reads as
         * two different statements of one thing. What belongs here is what the header does not carry:
         * who makes it, what it is filed under, and the links out.
         *
         * A list of two columns, not one card per fact: a label and its value on one 36px line, so
         * seven facts read as a table of the app rather than seven boxes down the page.
         */}
        <dl className="mt-3 divide-y divide-border overflow-hidden rounded-lg border border-border bg-card text-sm dark:border-transparent">
          <InfoRow
            label={t("Developer")}
            value={entry.developer ?? entry.vendor}
          />
          {entry.category ? (
            <InfoRow label={t("Category")} value={t(entry.category)} />
          ) : null}
          {entry.version ? (
            <InfoRow label={t("Version")} value={entry.version} />
          ) : null}
          {entry.websiteUrl ? (
            <InfoLink label={t("Website")} href={entry.websiteUrl} />
          ) : null}
          {entry.privacyUrl ? (
            <InfoLink href={entry.privacyUrl} label={t("Privacy policy")} />
          ) : null}
          {entry.termsUrl ? (
            <InfoLink href={entry.termsUrl} label={t("Terms of service")} />
          ) : null}
          {entry.docsUrl ? (
            <InfoLink href={entry.docsUrl} label={t("Documentation")} />
          ) : null}
        </dl>
      </PageSection>

      <Dialog open={clientDialog} onOpenChange={setClientDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t("Connect {{title}}", { title: entry.title })}
            </DialogTitle>
            <DialogDescription>
              {t(
                "Create the app in {{vendor}}, then paste its two keys here. It takes about two minutes.",
                { vendor: entry.vendor },
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-4">
            <div className="space-y-2">
              <p className="text-sm font-medium">{t("1. Create the app")}</p>
              <p className="text-muted-foreground text-xs">
                {entry.key === "github-mcp"
                  ? t(
                      "Open GitHub's app page; the return address is already filled.",
                    )
                  : t("Open {{vendor}}'s instructions for creating the app.", {
                      vendor: entry.vendor,
                    })}{" "}
                {appSetupUrl ? (
                  <a
                    className="inline-flex items-center gap-1 underline underline-offset-2"
                    href={appSetupUrl}
                    rel="noreferrer"
                    target="_blank"
                  >
                    {entry.key === "github-mcp"
                      ? t("Open GitHub's app page")
                      : t("Open {{vendor}}'s instructions", {
                          vendor: entry.vendor,
                        })}
                    <IconArrowUpRight aria-hidden="true" className="size-3" />
                  </a>
                ) : null}
              </p>
              {redirectUri ? (
                <div className="space-y-1">
                  <p className="text-muted-foreground text-xs">
                    {t("Return address to paste in the app:")}
                  </p>
                  <div className="flex items-start gap-2">
                    <code className="min-w-0 flex-1 break-all rounded-md bg-muted px-2 py-1.5 font-mono text-xs">
                      {redirectUri}
                    </code>
                    <Button
                      onClick={() => void copyRedirect()}
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      {copiedRedirect ? <IconCheck /> : <IconCopy />}
                      {copiedRedirect ? t("Copied") : t("Copy")}
                    </Button>
                  </div>
                </div>
              ) : (
                <p className="text-destructive text-xs" role="alert">
                  {t("Set the deployment's public address before connecting.")}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <p className="text-sm font-medium">{t("2. Paste the keys")}</p>
              <label className="block text-sm" htmlFor="app-client-id">
                {t("App ID")}
                <Input
                  id="app-client-id"
                  onChange={(event) => setClientId(event.target.value)}
                  value={clientId}
                />
              </label>
              <label className="block text-sm" htmlFor="app-client-secret">
                {t("App secret")}
                <Input
                  id="app-client-secret"
                  onChange={(event) => setClientSecret(event.target.value)}
                  type="password"
                  value={clientSecret}
                />
              </label>
              <p className="text-muted-foreground text-xs">
                {t("The secret is stored in the vault and never shown again.")}
              </p>
            </div>
            {registerClient.error ? (
              <p className="text-destructive text-sm" role="alert">
                {registerClient.error.message}
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button onClick={() => setClientDialog(false)} variant="outline">
              {t("Cancel")}
            </Button>
            <Button
              disabled={
                registerClient.isPending ||
                !clientId.trim() ||
                !clientSecret.trim() ||
                !redirectUri
              }
              onClick={() => void saveClient()}
            >
              {registerClient.isPending ? t("Testing…") : t("Test and connect")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SettingsPage>
  );
}

/** One fact in the Information list: the label on the left, the value on the right. */
function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-h-9 items-center justify-between gap-6 px-4 py-1.5">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right">{value}</dd>
    </div>
  );
}

function InfoLink({ href, label }: { href: string; label: string }) {
  return (
    <div className="flex min-h-9 items-center justify-between gap-6 px-4 py-1.5">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right">
        <a
          /*
           * A LINK THAT STOOD 20px TALL ON A PHONE (#378b, D12). `min-h-11 md:min-h-0` gives it a
           * finger-sized target there and leaves the row on a pointer screen exactly as it was.
           */
          className="inline-flex min-h-11 items-center gap-1 underline underline-offset-2 md:min-h-0"
          href={href}
          rel="noreferrer"
          target="_blank"
        >
          {new URL(href).hostname}
          <IconExternalLink aria-hidden="true" className="size-3.5" />
        </a>
      </dd>
    </div>
  );
}
