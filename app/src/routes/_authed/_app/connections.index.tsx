import {
  IconAlertTriangle,
  IconApps,
  IconCheck,
  IconChevronRight,
  IconDots,
  IconKey,
  IconLock,
  IconPlug,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconServer2,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import * as React from "react";
import { useTranslation } from "react-i18next";
import { AddServerColumn } from "@/components/connections/add-server-page";
import { AppColumn } from "@/components/connections/app-column";
import { ConnectWithAgentsDialog } from "@/components/connections/connect-with-agents-dialog";
import {
  ConnectionCategory,
  ConnectionSegment,
} from "@/components/connections/connection-segments";
import { ConnectionsMessages } from "@/components/connections/connections-messages";
import { ConnectionsTabs } from "@/components/connections/connections-tabs";
import { freeAppSummary } from "@/components/connections/free-apps";
import { PasswordsAndKeysDialog } from "@/components/connections/passwords-and-keys-dialog";
import { DetailPanel, PANEL_WIDTH } from "@/components/layout/detail-panel";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { BrandMark } from "@/components/marks/brand-mark";
import { AppInitial } from "@/components/plugins/plugin-logo";
import { VendorMark } from "@/components/plugins/vendor-mark";
import { providerIcon } from "@/components/settings/linked-accounts";
import {
  linkedNotice,
  visibleLinkedNotice,
} from "@/components/settings/linked-notice";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Separator } from "@/components/ui/separator";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useConnectApp } from "@/lib/connections/connect-app";
import {
  type ConnectionRow,
  connectionRows,
  personalAppsNeedingSetup,
  personalConnectionRows,
} from "@/lib/connections/rows";
import {
  appKeyOf,
  groupBySegment,
  PERSONAL_FIRST_SEGMENTS,
  segmentIndex,
} from "@/lib/connections/segments";
import {
  cataloguePress,
  type SetupNeed,
  type SetupVerdict,
  setupDestination,
  setupNeedOf,
  setupVerdict,
} from "@/lib/connections/setup";
import {
  groupVariantCards,
  type VariantCardGroup,
} from "@/lib/connections/variants";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { icons } from "@/lib/icons";
import {
  identityProvidersQueryOptions,
  linkedAccountsQueryOptions,
} from "@/lib/identity/queries";
import { keyedLookup } from "@/lib/lookup";
import { useManagePaths } from "@/lib/manage-paths";
import { markFor } from "@/lib/marks";
import { schemeNeedsKey } from "@/lib/plugins/enablement-notes";
import {
  addedByUrlListedOn,
  brokeredAccountsListedOn,
  serversListedFor,
  sharedAccountsListedOn,
} from "@/lib/plugins/listed";
import { moreAppsRow } from "@/lib/plugins/provider-vocabulary";
import {
  type CatalogueItem as CatalogueApp,
  connectionsQueryOptions,
  type PluginsPage,
  personalConnections,
  pluginsPageQueryOptions,
  pluginsProvider,
} from "@/lib/plugins/queries";
import { searchTextEntry } from "@/lib/search-text";
import { cn } from "@/lib/utils";

/** Phone (Figma 3/3c): "+ Conectar" is an outlined button on the page colour, not a grey fill. */
const CONNECT_PHONE =
  "max-md:border max-md:border-border max-md:bg-background max-md:hover:bg-muted";
/**
 * The services a Bot reads as you.
 *
 * Yours, not the deployment's. An administrator decides which vendors this deployment may reach at
 * all; this is the other half of that decision, and it is one nobody can make for you — there is no
 * endpoint for an administrator to connect an account on somebody's behalf. A Bot calling one of
 * these runs on your own grant, so it sees exactly what you can see and nothing else.
 */
export const Route = createFileRoute("/_authed/_app/connections/")({
  component: RouteComponent,
  /*
   * `?connected=` is how the OAuth callback reports back, carrying a server key on success and
   * `failed` otherwise. `?linked=` is the same for the GitHub account-link callback: `github` on
   * success, `github-taken` when that GitHub account belongs to another OpenBot user, `failed`
   * otherwise (see linked-notice.ts). Each is the only channel available: the callback is a
   * redirect from another company's server, so there is no response body to read.
   *
   * The key is omitted rather than set to undefined. Present-but-undefined makes `search` a required
   * prop on every Link to this route, which is a lot of ripple for a parameter only the callback sets.
   *
   * EACH IS READ AS TEXT WHATEVER THE ROUTER PARSED IT INTO (`searchText`): the router JSON-parses
   * search values, so a server key or reason code that happens to be digits or JSON-shaped arrives
   * as a number or an object, and a `typeof` guard would quietly turn the callback's report into
   * no report at all.
   */
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    connected?: string;
    authorized?: string;
    linked?: string;
    q?: string;
    shelf?: string;
    setup?: boolean;
    tab?: "messages";
    scope?: "company";
  } => ({
    ...searchTextEntry("connected", search.connected),
    /*
     * A CHANNEL OF ITS OWN, BESIDE `?connected=` AND NEVER FOLDED INTO IT. That one is the Composio
     * OAuth callback's and carries a server key or `failed`; this one is the brokered per-action
     * verifier's and carries a reason code. Two senders answering different questions on one
     * parameter is how a notice comes to be drawn for the wrong thing.
     */
    ...searchTextEntry("authorized", search.authorized),
    ...searchTextEntry("linked", search.linked),
    /*
     * THE LIST'S OWN STATE, IN THE ADDRESS (#374). It lived in `useState`, so leaving the page for
     * an app and coming back through the trail returned to the whole catalogue: the search somebody
     * typed, the shelf they opened and the setup apps they revealed were all gone. Every one of
     * those is a view of this list, and an address can carry it.
     *
     * `q` is the search box, capped because it comes from a URL; `shelf` is the one segment opened
     * by "View all"; `setup` reveals the apps that need a key or a client typed first.
     */
    ...searchTextEntry("q", search.q),
    ...searchTextEntry("shelf", search.shelf),
    ...(search.setup === true || search.setup === "true"
      ? { setup: true }
      : {}),
    ...(search.tab === "messages" ? { tab: "messages" as const } : {}),
    ...(search.scope === "company" ? { scope: "company" as const } : {}),
  }),
});

/**
 * WHAT THE VERIFIER REFUSED, IN WORDS — AND THE WORDS LIVE HERE AND NOWHERE ELSE.
 *
 * THE SENTENCE NEVER TRAVELS IN THE URL. A message rendered from a query string is a message
 * anybody can author on this deployment's own origin: a link could be sent around carrying whatever
 * sentence its author liked, shown in this page's own voice under this deployment's own address.
 * What travels is an opaque code the server chose from a closed set, and this map is the only place
 * it becomes something a person reads — which is also what keeps one sentence from being maintained
 * in two places that drift apart.
 *
 * AN UNRECOGNISED CODE DRAWS NOTHING, deliberately. A code this build does not know is either
 * somebody probing the parameter or a deployment mid-upgrade, and a generic "something went wrong"
 * for both would be a sentence that tells a person nothing and an invitation to keep trying.
 *
 * A MAP, NOT AN OBJECT, BECAUSE THE KEY COMES OUT OF A URL. An object literal inherits from
 * `Object.prototype`, so an object lookup answers `toString`, `constructor` and `__proto__` with
 * members nobody put here — none of them nullish, so no `?? null` turns them back into "draws
 * nothing", and `Record<string, string>` says they cannot happen so the compiler never asks. What
 * reached the page was a function (an alert with nothing in it) or, for `__proto__`, an object,
 * which React refuses to draw: "Objects are not valid as a React child" took the whole Connected
 * accounts screen down for whoever opened the link. A `Map` holds only what was put in it, so the
 * unrecognised code and the borrowed member are once again the same case, by construction rather
 * than by a list of names to keep out.
 */
export const AUTHORIZATION_NOTICES: ReadonlyMap<string, string> = new Map([
  [
    "no-broker",
    "Connecting apps isn't set up yet, so nothing was recorded. Ask an admin to set it up.",
  ],
  [
    "not-supported",
    "Apps here connect once, with Connect on the app's page. They aren't authorized one action at a time.",
  ],
  [
    "missing-handle",
    "That link doesn't say which authorization it finishes, so nothing was done. Start again from the app's page.",
  ],
  [
    "no-attempt",
    "There's no authorization in progress for you to finish. It may have expired, or started in another session. Start again from the app's page.",
  ],
  [
    "vendor-unavailable",
    "The app didn't answer when Turno tried to finish that authorization, so nothing was recorded. Try the link again in a moment.",
  ],
  [
    "not-your-authorization",
    "That link doesn't match the authorization you have in progress, so nothing was recorded. Finish it in the tab you started it in, or start again from the app's page.",
  ],
  [
    "not-finished",
    "That authorization hasn't finished yet, so nothing was recorded. Finish it at the app, then open the link again.",
  ],
  [
    "authorization-failed",
    "The app didn't complete that authorization, so nothing was recorded. Start again from the app's page.",
  ],
  [
    "context-changed",
    "That app's account changed while the authorization was open, so nothing was recorded. Access given to the old account was removed. Start again from the app's page.",
  ],
  [
    "name-changed",
    "That authorization was started before an update changed how Turno signs you in to the app, so nothing was recorded. Press Connect on the app's page to start again.",
  ],
  [
    "not-permitted",
    "You can't connect that app's account anymore, so nothing was recorded. Your access or the app's setup changed while the authorization was open. Ask an admin if you expected to finish it.",
  ],
  [
    "cancelled",
    "That authorization was cancelled while it was being finished, so nothing was recorded. The access it gave was removed.",
  ],
  [
    "cancelled-left-live",
    "That authorization was cancelled while it was being finished, so nothing was recorded. The access it gave couldn't be removed, so the app may still allow the action you cancelled. To remove it, disconnect the app from its page, then connect again and authorize only what you want.",
  ],
  [
    "not-recorded",
    "Couldn't record that authorization, so nothing was saved. Start again from the app's page, or ask an admin if it keeps happening.",
  ],
]);

/**
 * The personal edition's words for the codes whose team sentence sends somebody to an admin. It has
 * one person and no admin: they set connecting apps up themselves (Settings, Setup), and nobody else
 * changes what they can reach. Every other code reads the same in both editions.
 */
export const PERSONAL_AUTHORIZATION_NOTICES: ReadonlyMap<string, string> =
  new Map([
    [
      "no-broker",
      "Connecting apps isn't set up yet, so nothing was recorded. Set it up in Settings under Setup.",
    ],
    [
      "not-permitted",
      "You can't connect that app's account anymore, so nothing was recorded. The app's setup changed while the authorization was open. Start again from the app's page.",
    ],
    [
      "not-recorded",
      "Couldn't record that authorization, so nothing was saved. Start again from the app's page, or check Turno's logs if it keeps happening.",
    ],
  ]);

/** The sentence for a code the verifier sent back, or null for one this build does not know. */
export function authorizationNoticeFor(
  authorized: string | undefined,
  edition: "team" | "personal" = "team",
): string | null {
  if (!authorized) return null;
  const team = keyedLookup(AUTHORIZATION_NOTICES, authorized) ?? null;
  if (team === null || edition !== "personal") return team;
  return keyedLookup(PERSONAL_AUTHORIZATION_NOTICES, authorized) ?? team;
}

function RouteComponent() {
  const { t } = useTranslation();
  const {
    connected: outcome,
    authorized,
    linked,
    q,
    shelf,
    setup,
    tab,
    scope,
  } = Route.useSearch();
  const navigate = Route.useNavigate();
  /*
   * THE LIST'S OWN STATE IS THE ADDRESS (#374), for the same reason the notice snapshot below is
   * taken once: what a person was looking at has to survive leaving the page and coming back. It
   * was three `useState` values, so the trail's "Connections" returned to the whole catalogue —
   * the search, the open shelf and the revealed setup apps all gone.
   *
   * EVERY WRITE REPLACES, so typing does not put a history entry per keystroke and Back still
   * leaves the page rather than walking the search backwards.
   */
  const search = q ?? "";
  const [passwordsOpen, setPasswordsOpen] = React.useState(false);
  /* Figma 200:334335: the custom app is added in the right column, the list still beside it. */
  const [adding, setAdding] = React.useState(false);
  /* Figma 200:332277: a connected app opens in the same column, the list still beside it. */
  const [openApp, setOpenApp] = React.useState<ConnectionRow | null>(null);
  const columnOpen = adding || openApp !== null;
  const closeColumn = () => {
    setAdding(false);
    setOpenApp(null);
  };
  const [columnWidth, setColumnWidth] = React.useState(PANEL_WIDTH);
  /* The Figma bar's Todas · Conectadas · Atenção (200:331072): what the shelves below show. */
  const [show, setShow] = React.useState<ConnectionsShow>("all");
  const showSetup = setup === true;
  const expandedCategory = shelf ?? null;
  const setSearch = (value: string) =>
    void navigate({
      replace: true,
      search: (previous) => ({
        ...previous,
        q: value.trim() === "" ? undefined : value,
      }),
    });
  const setShowSetup = (value: boolean) =>
    void navigate({
      replace: true,
      search: (previous) => ({ ...previous, setup: value || undefined }),
    });
  const setExpandedCategory = (value: string | null) =>
    void navigate({
      replace: true,
      search: (previous) => ({ ...previous, shelf: value ?? undefined }),
    });
  /*
   * ALL THREE READ ONCE HERE, AND ALL THREE DROPPED FROM THE URL BELOW — not just `?linked=`.
   *
   * Every parameter this screen accepts is a report of something that has already happened: the
   * Composio callback's `?connected=`, the brokered verifier's `?authorized=` and the GitHub
   * account-link callback's `?linked=`. A report is news exactly once. Left in the address bar it
   * is read again on every reload and on every back-navigation, so a failure that is minutes old
   * is redrawn as though it had just happened — somebody is told again that their account could
   * not be connected, or that there is no authorization in progress, about an attempt they have
   * since finished successfully. Only `?linked=` was ever cleaned, which is how the other two came
   * to replay.
   *
   * THE SNAPSHOT IS WHAT THE PAGE DRAWS FROM, and it is why the strip can be unconditional. Read
   * live off the search, the notice would vanish the instant the parameter did; held here, the
   * sentence outlives the URL it arrived in. That is what `?linked=` was already doing, and the
   * other two now do it for the same reason rather than by accident.
   */
  /*
   * The verifier's CODE is what is held, not its sentence: the sentence depends on the edition, and
   * the edition may not have been read yet on the first render.
   */
  const [arrival] = React.useState(() => ({
    outcome,
    authorized,
    linked: linkedNotice(linked),
  }));
  /* The same cached list the Linked accounts section reads, so a Disconnect there retracts a success here. */
  const links = useQuery(linkedAccountsQueryOptions());
  const providers = useQuery(identityProvidersQueryOptions());
  /*
   * When the deployment's own GitHub app is configured, the GitHub row is the identity one; the
   * `github-mcp` catalogue app would be the same vendor asking for a second setup. It stays when
   * there is a connection to disconnect, and when no GitHub app is configured.
   */
  const identityGithub = providers.data?.github === true;
  const notice = visibleLinkedNotice(arrival.linked, links.data);
  /*
   * ONE NAVIGATE FOR ALL THREE, never one per parameter. `search` replaces the whole object, so two
   * effects each dropping their own key race: whichever lands second rebuilds from a snapshot taken
   * before the first, and puts the key the first had just removed back.
   */
  React.useEffect(() => {
    if (
      outcome === undefined &&
      authorized === undefined &&
      linked === undefined
    ) {
      return;
    }
    navigate({
      search: ({ connected: _c, authorized: _a, linked: _l, ...rest }) => rest,
      replace: true,
    });
  }, [outcome, authorized, linked, navigate]);
  const plugins = useQuery(pluginsPageQueryOptions());
  const connections = useQuery(connectionsQueryOptions());

  /*
   * ONLY THE PERSON'S OWN. A Shared app's row is the deployment's, not this person's, and the
   * "Connected" badge this set feeds would otherwise tell them they hold an account they don't.
   */
  const connected = new Set(
    personalConnections(connections.data?.connections ?? [])
      .filter((row) => !row.revoked)
      .map((row) => row.serverId),
  );
  const admin = useQuery(currentUserQueryOptions()).data?.role === "admin";
  const added = new Set((plugins.data?.servers ?? []).map((s) => s.id));

  /*
   * Only vendors reached as a person, and only ones an administrator has enabled.
   *
   * A vendor with a shared token has nothing for you to decide: it answers the same for everybody,
   * so listing it here would offer a choice you do not have. And a vendor nobody has enabled cannot
   * be connected at all, because there is no OAuth client to consent against.
   */
  const yours = (plugins.data?.catalogue ?? []).filter(
    (entry) => entry.auth === "user-oauth" && added.has(entry.key),
  );

  /*
   * Brokered apps belong here for the same reason the OAuth ones do: they answer as you.
   *
   * The filter above names the catalogue's `user-oauth` kind, which a brokered row cannot have
   * because it has no catalogue entry at all — so the one connector that is nothing but per-person
   * accounts was the one this page never listed.
   *
   * EXCEPT THE ONES THAT NEED NO ACCOUNT, WHICH IS THE SAME RULE THE `user-oauth` FILTER ABOVE IS.
   * That one keeps out a vendor with a shared token because it "has nothing for you to decide"; a
   * Composio `NO_AUTH` app has exactly as little, one layer further in. There is no account to make:
   * `/servers/:id/connect` refuses to create one and the call gate lets it through with no row, so
   * a row for it here can never turn green. What an admin enabling Hacker News put on every
   * person's page was a permanently grey "Not connected" that reads as an unfinished task, opening
   * a page that says the app needs no account and draws no button — the list and the page it opens
   * contradicting each other, with the list the more believable of the two.
   *
   * ASKED OF THE RECORDED SCHEME, which this read already carries and the detail route already
   * consumes. Anything that is not the vendor's `NO_AUTH` is an app somebody connects, an
   * unrecorded scheme included: a row whose column was never written is far likelier to be a key or
   * consent app, and dropping it here would hide a connection somebody does have.
   */
  const listed = plugins.data ? serversListedFor(plugins.data) : [];
  /*
   * THE PERSONAL EDITION LISTS EVERY APP HERE, added or not, because the one person is the one who
   * adds it: a tile's press adds the app and connects it in one go (`useConnectApp`).
   */
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const connectApp = useConnectApp();
  const paths = useManagePaths();
  /*
   * ONE RULE FOR THE TWO HALVES AND FOR THE APP'S OWN PAGE. `setupNeedOf` says what is still
   * missing; `setupVerdict` says who can finish it; `setupDestination` says which screen owns the
   * field. The same functions are read by `CatalogueItem` below and by `connections.$key`.
   */
  const entryByKey = new Map(
    (plugins.data?.catalogue ?? []).map((entry) => [entry.key, entry]),
  );
  const serverByKey = new Map(
    (plugins.data?.servers ?? []).map((server) => [server.id, server]),
  );
  // The app whose "Connect" window is open, asking which agents may use it.
  const [connecting, setConnecting] = React.useState<{
    key: string;
    title: string;
    summary?: string;
  } | null>(null);
  const credentialByKey = new Map(
    (plugins.data?.servers ?? []).map((server) => [
      server.id,
      server.hasCredential === true,
    ]),
  );
  /*
   * The runner the list's cards press. A first "Connect" to an account opens the window that asks
   * which agents may use it (Figma Conexões 5/5c); reconnecting, adding and setup go straight on, as
   * does an app the deployment shares, which has no per-person agents to choose.
   */
  const choosingRunner: typeof connectApp = {
    ...connectApp,
    run: async (key, action, oauth, agentIds) => {
      const server = serverByKey.get(key);
      if (
        action === "connect" &&
        oauth === undefined &&
        agentIds === undefined &&
        server?.accountMode !== "shared" &&
        server?.sharedOnly !== true
      ) {
        const entry = entryByKey.get(key);
        setConnecting({
          key,
          title: entry?.title ?? server?.title ?? key,
          summary: freeAppSummary(key, entry?.summary ?? server?.summary ?? ""),
        });
        return;
      }
      return connectApp.run(key, action, oauth, agentIds);
    },
  };
  const canConfigure = personal || admin;
  const pressConfigure = (key: string, need: SetupNeed) => {
    const destination = setupDestination(need, personal ? "personal" : "team");
    void connectApp.run(key, destination === "admin" ? "setup" : "connect");
  };
  const controlFor = (row: ConnectionRow): RowPress => {
    const need = setupNeedOf(
      entryByKey.get(row.key),
      credentialByKey.get(row.key) === true,
    );
    const verdict = setupVerdict({
      connected: row.state === "connected" || row.state === "team",
      need,
      canConfigure,
    });
    if (verdict === "ask-admin") {
      return { verdict, press: () => void connectApp.request(row.key) };
    }
    if (verdict === "configure") {
      return { verdict, press: () => pressConfigure(row.key, need) };
    }
    /*
     * AN APP ALREADY ADDED BUT NOT SIGNED IN (its row has no `action`): the window's sign-in added it
     * and the person left before finishing. Its "Connect" was only a label then, so a second try did
     * nothing; it opens the same window again, unless the app asks for a key, whose page takes it.
     */
    const addedSignIn =
      row.action === undefined &&
      row.notConnected === true &&
      !schemeNeedsKey(serverByKey.get(row.key)?.authScheme ?? null);
    if (addedSignIn && verdict === "press" && row.state === "available") {
      const server = serverByKey.get(row.key);
      if (server?.accountMode !== "shared" && server?.sharedOnly !== true)
        return {
          verdict,
          action: "connect",
          press: () =>
            setConnecting({
              key: row.key,
              title: row.title,
              summary: freeAppSummary(row.key, row.summary),
            }),
        };
    }
    if (
      verdict === "press" &&
      row.state === "available" &&
      (row.action === "connect" || row.action === "add")
    ) {
      return {
        verdict,
        action: row.action,
        press: () => {
          /*
           * Signing in to an account first asks which agents may use it (Figma Conexões 5/5c). An
           * app the deployment shares has no per-person agents to choose, so it goes straight on.
           */
          const server = serverByKey.get(row.key);
          if (
            row.action === "connect" &&
            server?.accountMode !== "shared" &&
            server?.sharedOnly !== true
          ) {
            setConnecting({
              key: row.key,
              title: row.title,
              summary: freeAppSummary(row.key, row.summary),
            });
            return;
          }
          void connectApp.run(row.key, row.action as "connect" | "add");
        },
      };
    }
    return { verdict };
  };
  // The broker's directory of more apps, as one more tile, where a broker is set up.
  const provider = pluginsProvider(plugins.data);
  const moreApps = moreAppsRow(
    provider,
    plugins.data?.composioConfigured ?? false,
    paths.edition,
  );
  const browse = personal && moreApps.linked ? moreApps : null;
  const authorizationNotice = authorizationNoticeFor(
    arrival.authorized,
    paths.edition,
  );
  /*
   * Apps that need a key or an OAuth client typed first stay out of the personal grid until asked
   * for, or searched for by name. See `personalConnectionRows`.
   *
   * `showSetup` and `expandedCategory` come from the address, above, so a return through the trail
   * finds the list as it was left (#374).
   */
  const query = search.trim().toLocaleLowerCase();
  /*
   * WHATSAPP IS NOT AN APP HERE. It is a number the person brings for their own agent, and it lives
   * in Settings › Personal WhatsApp. Searching "whatsapp" in Connections answered "No app matches"
   * to somebody who was looking exactly where such a thing should be (#69), so the search says where
   * it is instead of saying there is nothing.
   */
  const messaging = /whats|telegram|mensag|message/.test(query);
  /* Servers that hold their credential, so a key app without its token is not counted as on. */
  const credentialed = new Set(
    (plugins.data?.servers ?? [])
      .filter((server) => server.hasCredential)
      .map((server) => server.id),
  );
  const needingSetup = personal
    ? personalAppsNeedingSetup({
        catalogue: plugins.data?.catalogue ?? [],
        added,
        connected,
        credentialed,
      })
    : 0;
  const rows = personal
    ? personalConnectionRows({
        everything: showSetup || query !== "",
        catalogue: plugins.data?.catalogue ?? [],
        added,
        credentialed,
        brokered: brokeredAccountsListedOn(listed),
        byUrl: addedByUrlListedOn(listed),
        connected,
        links: links.data ?? [],
        providers: providers.data,
      })
    : connectionRows({
        catalogue: yours,
        brokered: brokeredAccountsListedOn(listed),
        shared: sharedAccountsListedOn(listed),
        byUrl: addedByUrlListedOn(listed),
        connected,
        links: links.data ?? [],
        providers: providers.data,
      });
  const needsReconnect = new Set(
    personalConnections(connections.data?.connections ?? [])
      .filter((row) => row.revoked)
      .map((row) => row.serverId),
  );
  /*
   * AN APP IS DRAWN ONCE. `rows` already holds every app a person has added (and, in the personal
   * edition, every app that needs nothing typed), while the catalogue half exists for the ones
   * neither list has reached. Without this filter an app that was added and not yet connected
   * appeared twice: once as its row, with Connect, and again in its category, with the same
   * Connect. The keys are compared, not the titles, because the title is translated.
   */
  const drawn = new Set(rows.map((row) => row.key));
  /*
   * THE SHELF EACH APP SITS ON, for the rows that carry no catalogue entry of their own. A
   * brokered row is `composio-gmail` and knows nothing about groups; the catalogue knows the app as
   * `gmail-mcp` and publishes one. Indexed by the app's own key, so both spellings meet.
   */
  const segmentCategories = segmentIndex(plugins.data?.catalogue ?? []);
  /*
   * The personal edition draws every app as its own tile, already deduplicated and with the
   * "needs setup" button deciding which ones wait. A catalogue half there would draw the waiting
   * apps anyway and make that button meaningless. The team edition has no such list, so it reads
   * the catalogue itself.
   */
  const catalogue = personal
    ? []
    : catalogueEntries(plugins.data, connected, t("Routines"))
        .filter((entry) => !drawn.has(entry.key))
        .filter(
          (entry) =>
            !(
              identityGithub &&
              entry.key === "github-mcp" &&
              !connected.has("github-mcp")
            ),
        );
  /*
   * ONE CARD PER VENDOR'S TWO WAYS IN, AND THE SEARCH FINDS THE CARD, NOT ONE HALF. The pairing
   * happens before the query is applied: the halves can sit in different halves of the screen — the
   * free app somebody already added is an account row while its keyed form, nobody having added it,
   * is still in the catalogue — and searching "API key" must not draw the keyed half alone, as a
   * second card for a vendor already on screen. Each half keeps the press it already had; see
   * `ConnectionPairCard`.
   */
  const allCards = groupVariantCards<CardItem>([
    ...rows.map((row) => ({
      key: row.key,
      category: segmentCategories.get(appKeyOf(row.key)) ?? null,
      member: {
        kind: "row" as const,
        row:
          needsReconnect.has(row.key) && row.mark.kind !== "provider"
            ? { ...row, state: "needs_reconnect" as const }
            : row,
      },
    })),
    ...catalogue.map((entry) => ({
      key: entry.key,
      category: entry.category,
      member: { kind: "catalogue" as const, entry },
    })),
  ]);
  const shownBy = (state: ConnectionsShow) =>
    allCards.filter((card) => cardShows(card, state));
  const counts = {
    all: allCards.length,
    connected: shownBy("connected").length,
    attention: shownBy("attention").length,
  };
  const cards = allCards.filter(
    (card) =>
      cardShows(card, show) &&
      cardText(card, t).toLocaleLowerCase().includes(query),
  ); /*
   * The press each half already had, drawn apart from its row so a pair card can carry both without
   * a second copy of any rule. `pressLabel` renames a press only — never a state.
   */
  const actionOf = (member: CardMember, pressLabel?: string) =>
    member.kind === "row" ? (
      <ConnectionAction
        control={controlFor(member.row)}
        pending={connectApp.pending === member.row.key}
        pressLabel={pressLabel}
        row={member.row}
      />
    ) : (
      <CatalogueAction
        canConfigure={canConfigure}
        connectApp={choosingRunner}
        entry={member.entry}
        hasCredential={credentialByKey.get(member.entry.key) === true}
        onConfigure={pressConfigure}
        pressLabel={pressLabel}
      />
    );
  const rowOf = (member: CardMember) =>
    member.kind === "row" ? (
      <ConnectionItem
        control={controlFor(member.row)}
        onOpen={
          OPENS_IN_COLUMN.includes(member.row.state)
            ? () => {
                setAdding(false);
                setOpenApp(member.row);
              }
            : undefined
        }
        pending={connectApp.pending === member.row.key}
        row={member.row}
      />
    ) : (
      <CatalogueItem
        canConfigure={canConfigure}
        connectApp={choosingRunner}
        entry={member.entry}
        hasCredential={credentialByKey.get(member.entry.key) === true}
        onConfigure={pressConfigure}
      />
    );
  const nodeOf = (card: VariantCardGroup<CardItem>) => {
    if (card.kind === "single") return rowOf(card.item.member);
    const { plain, keyed } = card;
    const plainTitle =
      plain.member.kind === "row"
        ? plain.member.row.title
        : plain.member.entry.title;
    const plainSummary =
      plain.member.kind === "row"
        ? t(plain.member.row.summary)
        : plain.member.entry.summary;
    return (
      <ConnectionPairCard
        actions={[
          { key: "plain", node: actionOf(plain.member) },
          { key: "keyed", node: actionOf(keyed.member, t("Use key")) },
        ]}
        family={card.key}
        mark={
          plain.member.kind === "row" ? (
            <ConnectionMark
              appKey={plain.member.row.key}
              mark={plain.member.row.mark}
              name={plainTitle}
            />
          ) : (
            <CatalogueMark entry={plain.member.entry} />
          )
        }
        mayCost={
          COSTS_EXTRA.includes(plain.key) || COSTS_EXTRA.includes(keyed.key)
        }
        summary={plainSummary}
        /*
         * The card answers to the name the plain half had: it is the same app on the same shelf,
         * and a test or a link that knew it before still finds it.
         */
        testid={
          plain.member.kind === "row"
            ? `account-${plain.key}`
            : `catalog-${plain.key}`
        }
        title={plainTitle}
      />
    );
  };
  /*
   * The apps decide whether there is a list at all, and the account links only add to it: a failed
   * links read costs the GitHub and Slack rows and says so, not the whole page.
   */
  const loading =
    plugins.isPending ||
    connections.isPending ||
    links.isPending ||
    providers.isPending;

  if (tab === "messages") {
    return <ConnectionsMessages scope={scope ?? "you"} />;
  }

  return (
    <DetailPanel
      backOnMobile
      actions={
        openApp ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  aria-label={t("More")}
                  size="icon-sm"
                  type="button"
                  variant="ghost"
                >
                  <IconDots />
                </Button>
              }
            />
            <DropdownMenuContent align="end" className="w-auto">
              <DropdownMenuItem
                className="whitespace-nowrap"
                onClick={() =>
                  void navigate({
                    to: "/connections/$key",
                    params: { key: openApp.key },
                  })
                }
              >
                {t("Open the full page")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null
      }
      detail={
        adding ? (
          <div className="p-5">
            <AddServerColumn onClose={closeColumn} />
          </div>
        ) : openApp ? (
          <AppColumn
            key={openApp.key}
            onClose={closeColumn}
            onReconnect={() => void connectApp.run(openApp.key, "connect")}
            reconnecting={connectApp.pending === openApp.key}
            serverKey={openApp.key}
            title={openApp.title}
          />
        ) : null
      }
      detailWidth={columnWidth}
      maxDetailWidth={720}
      minDetailWidth={320}
      onClose={closeColumn}
      onDetailWidthChange={setColumnWidth}
      open={columnOpen}
      resizeLabel={t("Resize the column")}
      splitCards
      title={
        openApp && !adding ? (
          <span className="flex min-w-0 items-center gap-2">
            <span className="grid size-6 shrink-0 place-items-center rounded-[6px] border border-border bg-white text-zinc-900 [&_img]:size-4 [&_svg]:size-4">
              {addedByUrlListedOn(listed).some(
                (server) => server.id === openApp.key && !server.logo,
              ) ? (
                /* Figma 479:483355: a server with no logo of its own carries the server icon. */
                <IconServer2 />
              ) : (
                <ConnectionMark
                  appKey={openApp.key}
                  mark={openApp.mark}
                  name={openApp.title}
                />
              )}
            </span>
            <span className="truncate font-medium text-(--text-strong) text-[14px]">
              {openApp.title}
            </span>
          </span>
        ) : (
          <span className="flex min-w-0 items-center gap-2">
            <IconPlug aria-hidden="true" className="size-4 shrink-0" />
            <span className="truncate font-medium text-(--text-strong) text-[14px]">
              {t("Add a custom app")}
            </span>
          </span>
        )
      }
    >
      <PageShell
        /*
         * The page's one verb: an MCP server OpenBot doesn't list, added by its address. Its own
         * screen, because it takes a name, an address and sometimes a key. It used to lead an admin
         * to the Plugins page and everyone else nowhere; the form is the same in both editions.
         */
        action={
          <div className="flex items-center gap-2">
            <Button
              aria-label={t("Passwords and keys")}
              className={columnOpen ? "hidden" : undefined}
              onClick={() => setPasswordsOpen(true)}
              size="sm"
              variant="outline"
            >
              <IconKey />
              {/* On a phone both buttons are their icon alone, so the search keeps its width. */}
              <span className="max-sm:hidden">{t("Passwords and keys")}</span>
            </Button>
            <Button
              aria-label={t("Add a custom app")}
              aria-pressed={adding}
              onClick={() => {
                setOpenApp(null);
                setAdding(true);
              }}
              size="sm"
            >
              <IconPlus />
              <span className="max-sm:hidden">{t("Add a custom app")}</span>
            </Button>
            <PasswordsAndKeysDialog
              onOpenChange={setPasswordsOpen}
              open={passwordsOpen}
            />
          </div>
        }
        className="@container"
        phoneAction={{
          label: t("Add a custom app"),
          onClick: () => setAdding(true),
        }}
        width="standard"
        description={t("Connect the tools and services your agents work with.")}
        title={t("Connections")}
        titleIcon={icons.navigation.connections}
        toolbar={
          <div className="flex min-w-0 items-center gap-4 max-md:w-full">
            <ConnectionsTabs bar current="apps" />
            <InputGroup className="h-8 w-[220px] shrink-0 border-border bg-muted/40 shadow-none max-md:hidden">
              <InputGroupAddon>
                <IconSearch aria-hidden="true" className="size-4" />
              </InputGroupAddon>
              <InputGroupInput
                aria-label={
                  expandedCategory
                    ? t("Search this category")
                    : t("Search connections")
                }
                placeholder={
                  expandedCategory
                    ? t("Search this category")
                    : t("Search connections")
                }
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </InputGroup>
            {loading || columnOpen ? null : (
              <SegmentedControl
                aria-label={t("Show connections")}
                className="shrink-0 max-md:hidden"
                onValueChange={setShow}
                options={[
                  {
                    id: "all",
                    label: t("All", { context: "connections" }),
                    count: counts.all,
                  },
                  {
                    id: "connected",
                    label: t("Connected", { context: "filter" }),
                    count: counts.connected,
                  },
                  {
                    id: "attention",
                    label: t("Attention"),
                    count: counts.attention,
                    ...(counts.attention > 0
                      ? { countTone: "danger" as const }
                      : {}),
                  },
                ]}
                value={show}
              />
            )}
          </div>
        }
      >
        {/*
         * For `?connected=` only the failure is worth saying. A success needs no sentence: the row it
         * came back to now reads "Connected", which is the same news told by the thing it is news
         * about. `?linked=` is different and says both outcomes, through `linkedNotice` below.
         */}
        {arrival.outcome === "failed" ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {t("Couldn't connect that account. Nothing was saved. Try again.")}
          </p>
        ) : null}
        {notice ? (
          notice.tone === "error" ? (
            <p className="mt-4 text-destructive text-sm" role="alert">
              {t(notice.text)}
            </p>
          ) : (
            <p className="mt-4 text-sm text-muted-foreground" role="status">
              {t(notice.text)}
            </p>
          )
        ) : null}
        {/*
         * The brokered per-action verifier's own channel. It lands here rather than on an app's page
         * because three of its refusals have no app to name, and a notice that sometimes appears one
         * level in and sometimes here would be a notice people learn to look for in two places.
         */}
        {authorizationNotice ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {t(authorizationNotice)}
          </p>
        ) : null}
        {connectApp.error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {connectApp.error}
          </p>
        ) : null}
        {connecting ? (
          <ConnectWithAgentsDialog
            appKey={connecting.key}
            catalogue={entryByKey.get(connecting.key)}
            key={connecting.key}
            onOpenChange={(next) => {
              if (!next) setConnecting(null);
            }}
            open
            prepare={() => connectApp.prepare(connecting.key)}
            server={serverByKey.get(connecting.key)}
            summary={connecting.summary}
            title={connecting.title}
          />
        ) : null}
        {/*
         * One section, so it carries no heading of its own: "Your connections" under "Connections"
         * said the same thing twice, 48px apart, and the description now sits under the page title.
         */}
        <PageSection compact>
          {loading || adding ? null : (
            <AttentionStrip
              onReconnect={(row) => void connectApp.run(row.key, "connect")}
              pending={connectApp.pending}
              rows={allCards.flatMap((card) => {
                const members =
                  card.kind === "single"
                    ? [card.item.member]
                    : [card.plain.member, card.keyed.member];
                return members.flatMap((member) =>
                  member.kind === "row" &&
                  member.row.state === "needs_reconnect"
                    ? [member.row]
                    : [],
                );
              })}
            />
          )}
          {/*
           * BOTH APP READS DECIDE THIS. A `/api/plugins` that succeeded beside a
           * `/api/plugins/connections` that failed would leave the `connected` set empty and every row
           * asserting "Connect" over accounts somebody already has, so either failure is one sentence:
           * nothing is listed rather than a list that may be wrong.
           */}
          {loading ? null : plugins.error || connections.error ? (
            <p className="mt-4 text-destructive text-sm" role="alert">
              {t(
                "Couldn't load your connections. Reload the page, or ask an admin if it keeps happening.",
              )}
            </p>
          ) : rows.length === 0 && catalogue.length === 0 ? (
            <PageEmpty icon={IconPlug} title={t("No accounts connected yet")}>
              {personal
                ? t("Add an app below to get started.")
                : t("The free apps below are ready to activate.")}
            </PageEmpty>
          ) : (
            <>
              {cards.length === 0 && messaging ? (
                <div className="mt-8 rounded-xl border border-dashed p-8 text-center">
                  <p className="text-sm" role="status">
                    {t(
                      "WhatsApp and Telegram are a number you bring, not an app to connect here.",
                    )}
                  </p>
                  <p className="mt-1 text-muted-foreground text-xs">
                    {t("Connect your own number in Connections › Messages.")}
                  </p>
                  <Button
                    className="mt-4"
                    render={(props) => (
                      <Link
                        search={{ tab: "messages" }}
                        to="/connections"
                        {...props}
                      />
                    )}
                    size="sm"
                    variant="outline"
                  >
                    {t("Open Messages")}
                  </Button>
                </div>
              ) : cards.length === 0 && !query && show !== "all" ? (
                <div className="mt-8 rounded-xl border border-dashed p-8 text-center">
                  <p className="text-sm text-muted-foreground" role="status">
                    {show === "attention"
                      ? t("No connection needs your attention.")
                      : t("No app connected yet.")}
                  </p>
                </div>
              ) : cards.length === 0 ? (
                <div className="mt-8 rounded-xl border border-dashed p-8 text-center">
                  <p className="text-sm text-muted-foreground" role="status">
                    {t("No app matches “{{search}}”.", {
                      search: search.trim(),
                    })}
                  </p>
                  <p className="mt-1 text-muted-foreground text-xs">
                    {t("Add a custom app to connect something else.")}
                  </p>
                </div>
              ) : query && !expandedCategory ? (
                <div className="mt-4 grid grid-cols-1 gap-x-9 gap-y-1 @min-[44rem]:grid-cols-2">
                  {cards.map((card) => (
                    <React.Fragment key={card.key}>
                      {nodeOf(card)}
                    </React.Fragment>
                  ))}
                </div>
              ) : (
                <div className="mt-2">
                  {/*
                   * ONE GROUPING: BY WHAT THE APP IS FOR. Connected and unconnected apps sit on the
                   * same shelf, in the same row shape, with the state said on the row itself — so an
                   * app never jumps to another section the moment it is connected, and the page does
                   * not answer "what have I got?" twice at the cost of "what else is there?".
                   */}
                  {(() => {
                    const groups = groupBySegment(
                      cards.map((card) => ({
                        key: card.key,
                        category:
                          card.kind === "pair"
                            ? card.plain.category
                            : card.item.category,
                        node: nodeOf(card),
                      })),
                      personal ? PERSONAL_FIRST_SEGMENTS : [],
                    );
                    const open = expandedCategory
                      ? groups.find((group) => group.key === expandedCategory)
                      : undefined;
                    if (open)
                      return (
                        <ConnectionCategory
                          entries={open.apps.map(({ key, node }) => ({
                            key,
                            node,
                          }))}
                          onAdd={() => setAdding(true)}
                          onBack={() => setExpandedCategory(null)}
                          title={open.key}
                        />
                      );
                    return groups.map((group) => (
                      <ConnectionSegment
                        entries={group.apps.map(({ key, node }) => ({
                          key,
                          node,
                        }))}
                        expanded={expandedCategory === group.key}
                        key={group.key}
                        onToggle={() =>
                          setExpandedCategory(
                            expandedCategory === group.key ? null : group.key,
                          )
                        }
                        title={group.key}
                      />
                    ));
                  })()}
                  {browse ? (
                    <Item
                      className="min-h-[58px] min-w-0 flex-nowrap gap-3 px-2 py-1.5 hover:bg-muted/60"
                      data-testid="account-browse"
                      render={<Link {...paths.brokerDirectory(provider)} />}
                      size="sm"
                    >
                      <ItemMedia>
                        <span className="grid size-10 shrink-0 place-items-center rounded-[10px] border border-border bg-white text-muted-foreground">
                          <IconApps className="size-4" />
                        </span>
                      </ItemMedia>
                      <ItemContent className="min-w-0 gap-0.5">
                        <ItemTitle className="block w-auto truncate text-[14.5px]">
                          {browse.title}
                        </ItemTitle>
                        <ItemDescription className="line-clamp-1 text-xs">
                          {browse.description}
                        </ItemDescription>
                      </ItemContent>
                    </Item>
                  ) : null}
                </div>
              )}
              {needingSetup > 0 && !showSetup && query === "" ? (
                <Button
                  className="mt-3"
                  onClick={() => setShowSetup(true)}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  {needingSetup === 1
                    ? t("Show 1 app that needs setup")
                    : t("Show {{count}} apps that need setup", {
                        count: needingSetup,
                      })}
                </Button>
              ) : null}
            </>
          )}
          {links.error || providers.error ? (
            <p className="mt-4 text-destructive text-sm" role="alert">
              {t(
                "Couldn't load GitHub and Slack, so they aren't listed. Reload the page.",
              )}
            </p>
          ) : null}
        </PageSection>
        {/*
         * The rest of what a Bot signs in with. Saved logins and keys live under Settings; these rows
         * are a way in from beside the apps that use them, in the personal edition.
         */}
        {personal ? (
          <PageSection title={t("Sign-ins and keys")}>
            <PageRows>
              <Item render={<Link to="/settings/passwords" />} size="sm">
                <ItemMedia variant="icon">
                  <IconLock />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{t("Saved logins")}</ItemTitle>
                  <ItemDescription>
                    {t("Website logins you saved when signing an agent in.")}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                </ItemActions>
              </Item>
              <Separator />
              <Item render={<Link {...paths.credentials()} />} size="sm">
                <ItemMedia variant="icon">
                  <IconKey />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{t("Keys")}</ItemTitle>
                  <ItemDescription>
                    {t("API keys and tokens your apps and models use.")}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                </ItemActions>
              </Item>
            </PageRows>
          </PageSection>
        ) : null}
      </PageShell>
    </DetailPanel>
  );
}

/**
 * What a row's button does, as one value the row draws: the state it is in, or the one press that
 * is left. Built from the same `setupVerdict` the app's page reads, so "Configurar" here and
 * "Configurar" there can never disagree.
 */
type RowPress = {
  verdict: SetupVerdict;
  action?: "connect" | "add";
  press?: () => void;
};

/** One half of a Connections card: a row from the person's own list, or a catalogue entry. */
type ConnectionsShow = "all" | "connected" | "attention";

function memberShows(member: CardMember, show: ConnectionsShow) {
  if (show === "all") return true;
  if (member.kind !== "row") return false;
  const { state } = member.row;
  return show === "connected"
    ? state === "connected" || state === "team"
    : state === "needs_reconnect";
}

/** A pair card counts once, as connected or needing attention when either half is. */
function cardShows(card: VariantCardGroup<CardItem>, show: ConnectionsShow) {
  return card.kind === "single"
    ? memberShows(card.item.member, show)
    : memberShows(card.plain.member, show) ||
        memberShows(card.keyed.member, show);
}

type CardMember =
  | { kind: "row"; row: ConnectionRow }
  | { kind: "catalogue"; entry: CatalogueEntry };

/** A card as the screen builds it: its two halves where they belong, and the shelf it sits on. */
type CardItem = {
  key: string;
  category: string | null;
  member: CardMember;
};

/** A card's own text, for the search box: both ways in, so "API key" finds the vendor's card. */
function cardText(
  card: VariantCardGroup<CardItem>,
  t: (key: string) => string,
): string {
  const members =
    card.kind === "pair"
      ? [card.plain.member, card.keyed.member]
      : [card.item.member];
  return members
    .map((member) =>
      member.kind === "row"
        ? `${member.row.title} ${t(member.row.summary)}`
        : `${member.entry.title} ${member.entry.summary}`,
    )
    .join(" ");
}

/**
 * One connection: its mark, its name, one line, and where it stands. Opens its own page; the button
 * beside it is the one press that is left, and never the whole row.
 */
function ConnectionItem({
  row,
  control,
  onOpen,
  pending = false,
}: {
  row: ConnectionRow;
  control: RowPress;
  /** A connected app opens in the column beside the list (Figma 200:332277). */
  onOpen?: () => void;
  pending?: boolean;
}) {
  const { t } = useTranslation();
  /*
   * The catalogue's summary is an English KEY, translated where it is drawn — the same rule as
   * every label. A brokered row's summary is already a sentence, and `t` returns an unknown key
   * unchanged, so both kinds pass through here.
   */
  const summary = row.summary ? t(row.summary) : "";

  return (
    <AppRow
      appKey={row.key}
      mayCost={COSTS_EXTRA.includes(row.key)}
      mark={
        <ConnectionMark appKey={row.key} mark={row.mark} name={row.title} />
      }
      onOpen={onOpen}
      summary={summary}
      testid={`account-${row.key}`}
      title={row.title}
    >
      <ConnectionAction control={control} pending={pending} row={row} />
    </AppRow>
  );
}

/**
 * The one press a connection row offers, drawn on its own.
 *
 * Separate from the row so a pair card can carry the same press without a second copy of the rule:
 * the word, the pending sentence and the state label are the row's own, whichever card draws them.
 * `pressLabel` renames only the press — a paired card calls its keyed press "Use key" — and never
 * a state or a request an administrator has to answer.
 */
function ConnectionAction({
  control,
  pending = false,
  pressLabel,
  row,
}: {
  control: RowPress;
  pending?: boolean;
  pressLabel?: string;
  row: ConnectionRow;
}) {
  const { t } = useTranslation();
  const label =
    control.verdict === "configure"
      ? t("Configure")
      : control.verdict === "ask-admin"
        ? t("Ask the administrator")
        : t(ACTION_LABEL[control.action ?? "connect"]);
  const pressing =
    pressLabel !== undefined &&
    (control.verdict === "configure" || control.verdict === "press");
  if (!control.press) {
    return <ConnectionStateLabel pending={pending} row={row} />;
  }
  return (
    <Button
      disabled={pending}
      onClick={() => control.press?.()}
      size="sm"
      variant="secondary"
    >
      {/*
        THE SAME PLUS AS EVERY OTHER CONNECT (#382, N6). This press is drawn by its own component for
        the rows that already exist, and the catalogue's Connect has had a leading "+"; one app's
        button looking different from the neighbour's is what the report saw on the admin's Notion.
        A state ("Configure", "Ask the administrator") carries no icon; only Connect/Add do.
      */}
      {pending ? (
        control.action === "add" ? (
          t("Adding…")
        ) : (
          t("Connecting…")
        )
      ) : pressing ? (
        pressLabel
      ) : control.verdict === "press" ? (
        <>
          <IconPlus />
          {label}
        </>
      ) : (
        label
      )}
    </Button>
  );
}

/** The rows that open in the column: an account that exists, healthy or not. */
const OPENS_IN_COLUMN: ConnectionRow["state"][] = [
  "connected",
  "team",
  "needs_reconnect",
];

/** The apps whose own plan bills for what a Bot uses, said once so both halves agree. */
const COSTS_EXTRA = [
  "linear",
  "monday",
  "pipedrive",
  "github-mcp",
  "bling",
  "hubspot",
  "canva",
];

/**
 * ONE ROW FOR EVERY APP, whether it came from the catalog or from the list of apps somebody added.
 *
 * The two halves used to be drawn differently — one with a card and a 36px mark, the other with no
 * card and a 40px one — so "Documents" and the catalogue below it looked like two kinds of thing on
 * one page. The row is now a single shape, and the WHOLE row is the way into the app's page: the
 * link covers it, sits behind the text, and keeps native focus and Enter. The button beside it is a
 * button, not part of the link, so pressing Connect connects and nothing else.
 */
function AppRow({
  actionsWrap = false,
  appKey,
  children,
  mark,
  mayCost,
  onOpen,
  summary,
  testid,
  title,
  to,
}: {
  /** Two presses side by side may need the whole width on a phone; one never does. */
  actionsWrap?: boolean;
  appKey: string;
  children?: React.ReactNode;
  mark: React.ReactNode;
  mayCost: boolean;
  /** When set, the row opens the app in the column instead of going to its page. */
  onOpen?: () => void;
  summary: string;
  testid: string;
  title: string;
  /** Routines is not a connection and has a page of its own rather than one under Connections. */
  to?: "/routines";
}) {
  const { t } = useTranslation();
  return (
    <Item
      className={
        actionsWrap
          ? "relative min-h-[58px] min-w-0 flex-wrap gap-3 rounded-xl px-2 py-1.5 hover:bg-muted/60"
          : "relative min-h-[58px] min-w-0 flex-nowrap gap-3 rounded-xl px-2 py-1.5 hover:bg-muted/60"
      }
      data-testid={testid}
      size="sm"
    >
      {/*
       * The invisible link that makes the row itself clickable. `aria-label` gives it the name a
       * screen reader reads while tabbing; the text beside it is ordinary page content.
       */}
      {onOpen ? (
        <button
          aria-label={title}
          className="absolute inset-0 rounded-xl outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          onClick={onOpen}
          type="button"
        />
      ) : to ? (
        <Link
          aria-label={title}
          className="absolute inset-0 rounded-xl outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          to={to}
        />
      ) : (
        <Link
          aria-label={title}
          className="absolute inset-0 rounded-xl outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          params={{ key: appKey }}
          to="/connections/$key"
        />
      )}
      <ItemMedia className="pointer-events-none relative max-md:self-center">
        {/* A white tile in both themes: an initial or the clock takes the text colour, near-white in
            the dark theme, and vanished on it. Dark text on the tile, always. */}
        {/* Phone (Figma 3/3c): the mark stands bare, no tile; the dark theme keeps the white behind it
            so a black mark (Notion) stays visible. */}
        <span className="grid size-10 shrink-0 place-items-center rounded-[10px] border border-border bg-white text-zinc-900 max-md:size-8 max-md:border-0 max-md:bg-transparent dark:max-md:bg-white">
          {mark}
        </span>
      </ItemMedia>
      <ItemContent className="pointer-events-none relative min-w-0 gap-0.5">
        <ItemTitle className="block w-auto truncate text-[14.5px]">
          {title}
        </ItemTitle>
        {summary ? (
          <ItemDescription
            className="line-clamp-2 break-words text-xs max-md:hidden @min-[36rem]:line-clamp-1"
            title={summary}
          >
            {summary}
          </ItemDescription>
        ) : null}
        {mayCost ? (
          <span className="text-muted-foreground text-xs">
            {t("May cost extra on your plan")}
          </span>
        ) : null}
      </ItemContent>
      {/* Above the covering link: these are the row's own presses, not the row's destination. */}
      <ItemActions
        className={
          actionsWrap
            ? "relative z-10 shrink-0 max-sm:basis-full max-sm:pl-13"
            : "relative z-10 shrink-0"
        }
      >
        {children}
      </ItemActions>
    </Item>
  );
}

function ConnectionMark({
  appKey,
  mark,
  name,
}: {
  /** The row's app id: the resolver tries the vendor's own mark under it before the server's logo. */
  appKey: string;
  mark: ConnectionRow["mark"];
  name: string;
}) {
  /*
   * The same resolver every other list of apps draws with, at the size of this list's marks (20 px).
   * The server's logo was drawn straight, at the 24 px default, so it stood larger than the official
   * marks beside it, and an app with no logo drew a bare initial narrower than they are.
   */
  if (mark.kind === "logo")
    return (
      <VendorMark id={appKey} logo={mark.logo} name={name} surface="light" />
    );
  if (mark.kind === "catalogue")
    return (
      <VendorMark
        className="size-4"
        id={mark.key}
        name={name}
        surface="light"
      />
    );
  const providerMark = mark.provider === "github" ? "github" : "slack";
  if (markFor(providerMark))
    return (
      <BrandMark
        className="size-4"
        id={providerMark}
        name={name}
        surface="light"
      />
    );
  const Mark = providerIcon(mark.provider);
  return Mark ? <Mark className="size-4" /> : <AppInitial name={name} />;
}

type CatalogueEntry = {
  key: string;
  title: string;
  vendor: string;
  developer?: string;
  summary: string;
  description?: string | null;
  version?: string | null;
  websiteUrl?: string | null;
  privacyUrl?: string | null;
  termsUrl?: string | null;
  clientSetupUrl?: string | null;
  examplePrompts?: string[];
  docsUrl: string;
  category: string | null;
  /** Whose credential reaches it, as the catalogue says: the setup rule reads this. */
  auth: CatalogueApp["auth"];
  connected: boolean;
  added: boolean;
  dynamicClient: boolean;
  manualClient: boolean;
  noAuth: boolean;
  hasClient: boolean;
  /**
   * The server's answer to "may the person pressing Connect have this app added?" (#373): true only
   * for an app that registers its own OAuth client, in an account with nobody else in it. The app's
   * own page reads it through `appIsConnectable`; this list read the same fact off its own flags and
   * got it wrong (#382, N2).
   */
  selfEnable: boolean;
};

/**
 * The whole catalogue, not a hand-kept list of it.
 *
 * WHY THIS CHANGED. This used to filter a `FREE` array written here, so the catalogue grew in
 * `server/src/plugins/catalogue.ts` and Connections kept drawing the same dozen apps. The screen
 * that exists to connect apps was the one that could not see most of them. Now the server's
 * catalogue is the list, and an entry the screen cannot act on still draws its state rather than
 * disappearing.
 */
function catalogueEntries(
  plugins: PluginsPage | undefined,
  connected: ReadonlySet<string>,
  routinesTitle: string,
): CatalogueEntry[] {
  const servers = new Set((plugins?.servers ?? []).map((server) => server.id));
  return (plugins?.catalogue ?? []).map((item) => ({
    key: item.key,
    title: item.key === "routines" ? routinesTitle : item.title,
    vendor: item.vendor,
    developer: item.developer ?? item.vendor,
    summary: freeAppSummary(item.key, item.summary),
    description: item.description ?? null,
    version: item.version ?? null,
    websiteUrl: item.websiteUrl ?? null,
    privacyUrl: item.privacyUrl ?? null,
    termsUrl: item.termsUrl ?? null,
    clientSetupUrl: item.clientSetupUrl ?? null,
    examplePrompts: item.examplePrompts ?? [],
    docsUrl: item.docsUrl,
    category: item.category ?? null,
    auth: item.auth,
    connected: connected.has(item.key),
    added: servers.has(item.key),
    noAuth: item.auth === "none",
    dynamicClient: item.auth === "user-oauth" && item.oneStep === true,
    manualClient: item.auth === "user-oauth" && item.oneStep !== true,
    hasClient:
      plugins?.servers.find((server) => server.id === item.key)
        ?.hasCredential === true,
    selfEnable: item.selfEnable === true,
  }));
}

type ConnectionRunner = ReturnType<typeof useConnectApp>;

function CatalogueItem({
  entry,
  canConfigure,
  hasCredential,
  connectApp,
  onConfigure,
}: {
  entry: CatalogueEntry;
  canConfigure: boolean;
  hasCredential: boolean;
  connectApp: ConnectionRunner;
  /**
   * The parent's one way to finish a setup: it adds the app (which a page opened cold cannot do)
   * and then opens the screen that holds the field. A link straight to the page drew an app that
   * was not on yet, with no token and no client to type.
   */
  onConfigure: (key: string, need: SetupNeed) => void;
}) {
  const mayCost = COSTS_EXTRA.includes(entry.key);
  return (
    <AppRow
      appKey={entry.key}
      mayCost={mayCost}
      mark={<CatalogueMark entry={entry} />}
      summary={entry.summary}
      testid={`catalog-${entry.key}`}
      title={entry.title}
      to={entry.key === "routines" ? "/routines" : undefined}
    >
      <CatalogueAction
        canConfigure={canConfigure}
        connectApp={connectApp}
        entry={entry}
        hasCredential={hasCredential}
        onConfigure={onConfigure}
      />
    </AppRow>
  );
}

/** The catalogue entry's own artwork: its vendor's mark, or Routines' own icon. */
function CatalogueMark({ entry }: { entry: CatalogueEntry }) {
  return <VendorMark id={entry.key} name={entry.title} surface="light" />;
}

/**
 * The one control a catalogue row offers, drawn on its own.
 *
 * Separate from the row so a pair card can carry the same press without a second copy of the rule:
 * the verdict, the word and the destination are the entry's own, whichever card draws them.
 * `pressLabel` renames only a press — a paired card calls its keyed press "Use key" — and never a
 * state ("Connected"), a note ("Ask an admin") or a request already sent.
 */
function CatalogueAction({
  entry,
  canConfigure,
  hasCredential,
  connectApp,
  onConfigure,
  pressLabel,
}: {
  entry: CatalogueEntry;
  canConfigure: boolean;
  hasCredential: boolean;
  connectApp: ConnectionRunner;
  onConfigure: (key: string, need: SetupNeed) => void;
  pressLabel?: string;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const requested = connectApp.requests.some(
    (request) =>
      request.appKey === entry.key &&
      request.agentId === null &&
      request.kind === "enable",
  );
  const target =
    entry.key === "routines" ? "/routines" : `/connections/${entry.key}`;
  const need = setupNeedOf(
    { auth: entry.auth, oneStep: entry.dynamicClient },
    hasCredential,
  );
  /*
   * ONE ORDERED RULE, from `cataloguePress` (#382): the words this row draws are decided where they
   * can be tested, not by whichever of ten inline conditions fires first. The list and the app's own
   * page now read the same `selfEnable`, so a member is not asked to wait for an administrator on an
   * app they can add themselves, and every Connect carries the same plus.
   */
  const press = cataloguePress({
    connected: entry.connected,
    added: entry.added,
    canConfigure,
    /*
     * A MISSING CLIENT IS ONLY ABOUT A VENDOR THAT NEEDS THIS DEPLOYMENT'S OWN (#382). `need` is
     * derived from `hasCredential`, which is false for every app nobody has added yet — so a dynamic
     * vendor (Notion, Linear) was read as "waiting for a client" and every such app fell on the
     * administrator, which is exactly the defect the report found. The catalogue's own kind decides
     * it: a manual client is the only kind that waits for somebody to type one.
     */
    needsClient: entry.manualClient && !entry.hasClient && !entry.noAuth,
    /* A key the deployment holds, with nobody's token in it yet: also a Configure. */
    needsKey: entry.auth === "deployment-bearer" && !entry.hasClient,
    noAuth: entry.noAuth,
    dynamicClient: entry.dynamicClient,
    selfEnable: entry.selfEnable,
  });

  const control =
    press === "connected" ? (
      <span className="flex items-center gap-1 text-xs text-muted-foreground max-md:text-[13px] max-md:text-emerald-700 dark:max-md:text-emerald-400">
        <IconCheck
          aria-hidden="true"
          className="size-3.5 text-emerald-600 dark:text-emerald-400"
        />
        {t("Connected")}
        {/* Phone (Figma 3/3c): the row opens the app, and the arrow says so. */}
        <IconChevronRight
          aria-hidden="true"
          className="ml-1.5 size-4 text-muted-foreground md:hidden"
        />
      </span>
    ) : press === "configure" ? (
      <Button
        className={CONNECT_PHONE}
        disabled={connectApp.pending === entry.key}
        onClick={() => onConfigure(entry.key, need)}
        size="sm"
        variant="secondary"
      >
        {pressLabel ?? t("Configure")}
      </Button>
    ) : press === "activate-in-admin" ? (
      <Button
        render={(props) => <Link to="/admin/plugins" {...props} />}
        size="sm"
        variant="secondary"
      >
        {t("Activate in Admin")}
      </Button>
    ) : press === "ask" ? (
      <Button
        disabled={requested || connectApp.pending === entry.key}
        onClick={() => void connectApp.request(entry.key)}
        size="sm"
        variant="secondary"
      >
        {requested ? t("Request sent") : t("Ask the administrator")}
      </Button>
    ) : press === "connect" ? (
      <Button
        disabled={connectApp.pending === entry.key}
        className={CONNECT_PHONE}
        onClick={() => void connectApp.run(entry.key, "connect")}
        size="sm"
        variant="secondary"
      >
        {connectApp.pending === entry.key ? (
          t("Connecting…")
        ) : (
          <>
            <IconPlus />
            {pressLabel ?? t("Connect")}
          </>
        )}
      </Button>
    ) : (
      /*
       * Everything else finishes on the app's own page. The whole row already goes there; the button
       * says so without being a second link in the same row.
       */
      <Button
        className={CONNECT_PHONE}
        onClick={() => void navigate({ to: target as never })}
        size="sm"
        variant="secondary"
      >
        {entry.key === "routines" ? (
          t("Manage")
        ) : (
          <>
            <IconPlus />
            {pressLabel ?? t("Connect")}
          </>
        )}
      </Button>
    );
  return control;
}

/**
 * One press on a pair card, with the name React keeps it under.
 *
 * THE KEY IS PART OF THE TYPE, not a convention at the call site: the two presses are drawn as one
 * list, and React needs a stable identity for each so it never reuses the free press's node for the
 * keyed one when they swap places (an action can come and go as a half is configured or connected).
 * Declaring the pair here means a press added without a key fails `tsc` rather than filling the
 * console with "Each child in a list should have a unique key prop".
 */
type PairAction = {
  /** Which way into the vendor: the free one or the keyed one, never the label it shows today. */
  key: "plain" | "keyed";
  node: React.ReactNode;
};

/**
 * ONE VENDOR'S TWO WAYS IN, ON ONE CARD.
 *
 * The catalogue lists a free way and a keyed way as two entries, so the screen used to draw "Exa
 * Search" and "Exa Search (API key)" as two rows — two names for one vendor, each with its own
 * button, and a person left to work out which of the two they wanted. The card says it once, with
 * the vendor's own mark, the name without the parenthetical, and both presses side by side.
 *
 * NOTHING ABOUT THE PRESSES CHANGES. Each side is drawn by the same component its own row used, so
 * a keyed app still lands on the token field and a free one still adds or opens its page exactly as
 * before. Only the words on the two presses, and the card they share, are new.
 */
function ConnectionPairCard({
  actions,
  family,
  mark,
  mayCost,
  summary,
  testid,
  title,
}: {
  /** The two presses, in the order they are drawn: the free way in, then the keyed one. */
  actions: PairAction[];
  /** The plain key: the vendor's own mark, and the page the card opens. */
  family: string;
  mark: React.ReactNode;
  mayCost: boolean;
  summary: string;
  testid: string;
  title: string;
}) {
  return (
    <AppRow
      actionsWrap
      appKey={family}
      mayCost={mayCost}
      mark={mark}
      summary={summary}
      testid={testid}
      title={title}
    >
      {actions.map((action) => (
        /*
         * A wrapper per press, keyed by which way in it is. The wrapper is `contents`, so it adds
         * no box: the two buttons still sit side by side in the row's actions.
         */
        <span className="contents" key={action.key}>
          {action.node}
        </span>
      ))}
    </AppRow>
  );
}

/** Where a tile stands, or the word for what pressing it does. */
const ACTION_LABEL = { connect: "Connect", add: "Add", setup: "Set up" };

function ConnectionStateLabel({
  row,
  pending,
}: {
  row: ConnectionRow;
  pending: boolean;
}) {
  const { t } = useTranslation();
  const { state } = row;
  if (state === "connected") {
    return (
      <span
        className={cn(
          "flex items-center gap-1 text-xs text-muted-foreground max-md:text-[13px]",
          // Phone (Figma 3/3c): "✓ Conectado ›" in green, the arrow in the muted colour.
          !row.noAccount &&
            "max-md:text-emerald-700 dark:max-md:text-emerald-400",
        )}
      >
        {row.noAccount ? null : (
          <IconCheck
            aria-hidden="true"
            className="size-3.5 text-emerald-600 dark:text-emerald-400"
          />
        )}
        {row.noAccount ? t("On") : t("Connected")}
        <IconChevronRight
          aria-hidden="true"
          className="ml-1 size-3.5 max-md:ml-1.5 max-md:size-4 max-md:text-muted-foreground"
        />
      </span>
    );
  }
  if (state === "team") {
    return (
      <span className="flex items-center gap-1 text-xs text-muted-foreground">
        {t("Team account")}
        <IconChevronRight aria-hidden="true" className="ml-1 size-3.5" />
      </span>
    );
  }
  const pill = (
    <span className="rounded-full bg-muted px-3 py-1 text-xs font-medium">
      {pending
        ? row.action === "add"
          ? t("Adding…")
          : t("Connecting…")
        : state === "needs_reconnect"
          ? t("Reconnect")
          : t(ACTION_LABEL[row.action ?? "connect"])}
    </span>
  );
  return pill;
}

/**
 * The connections that stopped, in one strip above the shelves (Figma 200:331072 with one, 201:375224
 * with several): each one's mark, name and the way back in, so a person never hunts for the red row
 * inside its category. One strip however many there are, so the page does not stack warnings.
 */
function AttentionStrip({
  rows,
  pending,
  onReconnect,
}: {
  rows: ConnectionRow[];
  pending: string | null;
  onReconnect: (row: ConnectionRow) => void;
}) {
  const { t } = useTranslation();
  if (rows.length === 0) return null;
  const single = rows.length === 1 ? rows[0] : undefined;
  return (
    <section
      aria-label={t("Connections that need attention")}
      className="mt-1 mb-4 rounded-xl bg-(--tint-danger) px-3 py-2.5"
      data-testid="connections-attention"
    >
      {single ? null : (
        <h2 className="mb-1.5 flex items-center gap-1.5 font-semibold text-(--text-strong) text-[13px]">
          <IconAlertTriangle
            aria-hidden="true"
            className="size-4 text-destructive"
          />
          {t("{{count}} connections need attention", { count: rows.length })}
        </h2>
      )}
      <ul className="flex flex-col gap-1">
        {rows.map((row) => (
          <li className="flex min-w-0 items-center gap-3 py-1" key={row.key}>
            <span className="grid size-8 shrink-0 place-items-center rounded-lg border border-(--border-default) bg-(--bg-canvas)">
              <ConnectionMark
                appKey={row.key}
                mark={row.mark}
                name={row.title}
              />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-(--text-strong) text-[13px]">
                {single ? (
                  <b className="font-semibold">
                    {t("The access to {{name}} stopped", { name: row.title })}
                  </b>
                ) : (
                  <>
                    <b className="font-semibold">{row.title}</b>{" "}
                    {t("The access stopped")}
                  </>
                )}
              </span>
              <span className="block truncate text-(--text-muted) text-[12px]">
                {t("The agents can't use it until you connect it again.")}
              </span>
            </span>
            <Button
              disabled={pending === row.key}
              onClick={() => onReconnect(row)}
              size="sm"
              type="button"
            >
              <IconRefresh />
              {pending === row.key ? t("Connecting…") : t("Reconnect")}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
