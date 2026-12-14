import {
  IconArrowUpRight,
  IconChevronRight,
  IconExternalLink,
  IconPuzzle,
  IconTool,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import * as React from "react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ASK_FIRST_TITLE } from "@/components/approvals/ask-first-copy";
import { AppPageHeader } from "@/components/connections/app-page-header";
import {
  CustomServerAudience,
  CustomServerDelete,
} from "@/components/connections/custom-server-controls";
import { freeAppSummary } from "@/components/connections/free-apps";
import { ConfirmDialog } from "@/components/layout/confirm-dialog";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { AccessRequestsSection } from "@/components/plugins/access-requests";
import { AccountModeDialog } from "@/components/plugins/account-mode-dialog";
import {
  BrokeredAccountRow,
  NotConnected,
  useBrokeredAccount,
} from "@/components/plugins/brokered-account-row";
import { SkippedToolsNotice } from "@/components/plugins/skipped-tools-notice";
import { VendorMark } from "@/components/plugins/vendor-mark";
import { SettingsPage } from "@/components/settings/settings-page";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import i18n from "@/i18n";
import { grantRoster } from "@/lib/agents/grant-roster";
import { grantSummary } from "@/lib/agents/grant-summary";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { githubOAuthAppUrl } from "@/lib/connections/oauth-app";
import { ALWAYS_ON_APP } from "@/lib/connections/rows";
import { setupNeedOf } from "@/lib/connections/setup";
import { storeMcpToken } from "@/lib/credentials/mutations";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { appConfig } from "@/lib/generated/application-config";
import { atStart, useManagePaths } from "@/lib/manage-paths";
import {
  addCuratedServerMutationOptions,
  connectAccountMutationOptions,
  disconnectOwnConnectionMutationOptions,
  grantPlugin,
  invalidatePlugins,
  type OwnDisconnection,
  refreshPluginServerMutationOptions,
  registerOAuthClientMutationOptions,
  removePluginServerMutationOptions,
  setOwnerGrantsMutationOptions,
} from "@/lib/plugins/mutations";
import {
  brokeredConnectionDescription,
  brokeredDisconnectNote,
  brokeredProvenance,
  brokeredReach,
} from "@/lib/plugins/provider-vocabulary";
import {
  type CatalogueItem,
  connectionsQueryOptions,
  type PluginServer,
  personalConnections,
  pluginsPageQueryOptions,
  pluginsProvider,
} from "@/lib/plugins/queries";
import {
  botSharedAppsQueryOptions,
  describeApproval,
} from "@/lib/plugins/shared-use";
import { toolInWords, toolName } from "@/lib/plugins/tool-words";
import { toolsListError } from "@/lib/plugins/tools-error";

/**
 * One vendor: what it needs from this deployment, and which Bots hold its tools.
 *
 * Its own page because what a connector needs configured differs by vendor and does not fit on a
 * row. A token for one, an OAuth client and a redirect URI for another, an instance hostname for a
 * third, and then a grant per tool per Bot. The screen this replaced tried to hold all of that in a
 * list and grew a column per Bot, which is how a grant goes unread.
 *
 * Drawn under Admin in the team edition and under Settings in the personal one: see `manage-paths`.
 */

/** Which of the four dialogs is open, or none. */
type OpenDialog = "token" | "client" | "instance" | "grant" | null;

/** The set with one member toggled, as a new set so React sees the change. */
function toggled(
  set: ReadonlySet<string>,
  member: string,
): ReadonlySet<string> {
  const next = new Set(set);
  if (!next.delete(member)) next.add(member);
  return next;
}

/**
 * How much of this vendor one Bot holds, in the same voice as `grantSummary`.
 *
 * The same decision counted the other way round, for the rows that open a Bot's own page against
 * this app. Named ends rather than a fraction, for the reason recorded above: "0/167" reads as a
 * score, and the two answers worth recognising without reading are none of it and all of it.
 */
function heldSummary(held: number, total: number, t: TFunction): string {
  if (held === 0) return t("No tools");
  if (held === total) return total === 1 ? t("1 tool") : t("Every tool");
  return t("{{held}} of {{total}} tools", { held, total });
}

/**
 * One Bot's standing with the shared account behind THIS app, read off its own exposure.
 *
 * Nothing when the Bot does not hold this app at all — `sharedAppsHeldBy` only lists apps a Bot has
 * at least one grant on, so there is no shared account for it to stand with yet — and nothing while
 * the fetch is still open, so no stale answer flashes ahead of the real one. "Not approved" matches
 * the word the shared-use inbox uses for the same absence (`shared-use-requests.tsx`), so an
 * administrator reads the same two words for the same fact wherever it comes up.
 */
function BotApprovalText({
  botId,
  serverId,
}: {
  botId: string;
  serverId: string;
}) {
  const { t } = useTranslation();
  const exposure = useQuery(botSharedAppsQueryOptions(botId));
  const app = exposure.data?.apps.find((one) => one.serverId === serverId);
  if (!app) return null;
  return (
    <span className="text-muted-foreground text-xs">
      {app.approval ? describeApproval(app.approval) : t("Not approved")}
    </span>
  );
}

/**
 * One tool's row content in the personal edition: its words, as Activity names the same tool, and
 * the first sentence of what it does. Admin keeps the stored name. See `toolInWords`.
 */
function ToolInWords({
  serverId,
  tool,
}: {
  serverId: string;
  tool: { name: string; description: string };
}) {
  const { label, summary } = toolInWords(serverId, tool);
  return (
    <>
      <ItemTitle>{label}</ItemTitle>
      {summary ? <ItemDescription>{summary}</ItemDescription> : null}
    </>
  );
}

/**
 * An app's tools in the order its page lists them. In the personal edition, by the names the page
 * shows ("Get IMAP settings" under G), not by the stored names they arrive sorted by, which put it
 * under S as `GMAIL_SETTINGS_GET_IMAP`. Admin keeps the stored order beside the stored names.
 */
function listedTools<T extends { name: string }>(
  tools: readonly T[],
  personalApp: string | null,
): readonly T[] {
  if (personalApp === null) return tools;
  return tools
    .map((tool) => ({ tool, name: toolName(personalApp, tool.name) }))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(({ tool }) => tool);
}

/**
 * How this vendor is reached, from whichever record we have.
 *
 * The row's own provenance is asked first because it is a fact this deployment recorded when the
 * app was enabled, not an inference: a brokered app is reached through Composio whatever the
 * catalogue does or does not say about it.
 *
 * That order matters because the catalogue has nothing to say about a brokered app — it is not a
 * curated entry — and what stood here was `entry?.auth ?? "deployment-bearer"`: a guess, and the
 * one guess that is wrong for the one row shape that cannot hold a token. The page then offered
 * "one credential, used for everybody" to the connector whose whole point is that each person
 * connects their own account, and would have stored a token nothing ever reads.
 *
 * A server an administrator added by URL is still the fallback's case, and still correct there,
 * unless it was marked with an Entra scope. Then each call carries a token Microsoft Entra issues
 * for the person asking, so it is reached as that person and has no token to paste: the shared-token
 * shape would say the opposite of what it does.
 */
export function connectionKindFor(
  server: PluginServer | undefined,
  auth: CatalogueItem["auth"] | undefined,
): CatalogueItem["auth"] | "brokered" | "person-entra" {
  if (server && brokeredProvenance(server.provenance)) return "brokered";
  if (server?.entraScope) return "person-entra";
  return auth ?? "deployment-bearer";
}

/**
 * A row whose whole content is connection state, standing in for it when it could not be read.
 *
 * DRAWN BY BOTH ROWS THAT READ `/api/plugins/connections` — the brokered account and the
 * `user-oauth` one — because the defaulting they suffer from is the same and so is the honest
 * answer to it. Neither is drawn on a deployment-token server, which has no connection state to
 * fail on.
 *
 * IN THE ROW'S OWN PLACE, so the card keeps its shape and the sentence sits where the thing it is
 * about would have been. What it must not say is anything about whether an account exists: the
 * whole defect is that a failed read defaulted to "not connected", and a second sentence guessing
 * in the other direction would be the same mistake with better manners.
 *
 * `role="alert"` rather than plain text, because this appears in place of a row that carried
 * buttons — somebody reading with a screen reader has to be told the controls are gone and why,
 * not left to notice their absence.
 */
function ConnectionStateUnreadable() {
  const paths = useManagePaths();
  const { t } = useTranslation();
  return (
    <Item size="sm">
      <ItemContent>
        <ItemTitle>{t("Your account")}</ItemTitle>
        <ItemDescription role="alert">
          {t(
            "Couldn't load whether you've connected an account here. Reload the page, or check {{deployment}}'s logs if it keeps happening.",
            { deployment: t(paths.deploymentName) },
          )}
        </ItemDescription>
      </ItemContent>
    </Item>
  );
}

export function PluginPage({
  pluginKey: key,
  startConnect = false,
  embedded = false,
}: {
  pluginKey: string;
  /** Open the key form on arrival, for an app Browse apps just added that takes a key. */
  startConnect?: boolean;
  /**
   * Render only the management section of the page, for the Solo app page, which draws its own
   * header, examples, connection and information around it.
   */
  embedded?: boolean;
}) {
  const paths = useManagePaths();
  const { t } = useTranslation();
  // One person: adding and connecting are one step, and nothing here is about other people.
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  // Routines is on for every Bot in every edition and has no off switch. See personal-defaults.ts.
  const alwaysOn = key === ALWAYS_ON_APP;
  const queryClient = useQueryClient();
  const plugins = useQuery(pluginsPageQueryOptions());
  const provider = pluginsProvider(plugins.data);
  /*
   * The administrator's OWN connections, not the deployment's.
   *
   * On an admin screen that is a deliberate mixture, and it is the useful one: setting a per-person
   * connector up and finding out whether it works are two different questions, and the second has no
   * answer anywhere on this page without it. Nobody else's connection is readable here — the endpoint
   * only ever returns the caller's, so this cannot become a list of who has connected what.
   */
  const connections = useQuery(connectionsQueryOptions());
  const { data: agents } = useQuery(agentListQueryOptions());
  /* The ones this person has hidden, so a grant one of them holds is still on this page. */
  const { data: hiddenAgents } = useQuery(agentListQueryOptions(true));
  /*
   * The row itself rather than whether there is one, because the brokered row below wants what the
   * last re-check found and that is written on this same row. Asking a second time for it would be
   * a second answer to a question this read already carried.
   *
   * ONLY THIS PERSON'S OWN ROWS. A Shared app's deployment row arrives on the same read, and taking
   * it for "you connected" would tell an administrator their own account is live when the one live
   * account is the team's.
   */
  const connection = personalConnections(
    connections.data?.connections ?? [],
  ).find((row) => row.serverId === key);
  /*
   * A REVOKED ROW IS NOT A CONNECTED ACCOUNT. The list reports the row and whether the credential
   * behind it is still usable as two fields, and counting the row alone told somebody whose grant
   * the vendor had ended that everything was fine. It also left no way to say "Precisa reconectar"
   * on this page, which is where the personal edition sees every connector.
   */
  const needsReconnect = connection?.revoked === true;
  const youConnected = connection !== undefined && !needsReconnect;
  /*
   * A CONNECTIONS READ THAT FAILED IS SAID RATHER THAN DEFAULTED, AND ONLY WHERE IT IS READ.
   *
   * Nothing read `connections.error` at all, so a 500 from `/api/plugins/connections` degraded an
   * account whose last check did not come back clean to "not connected" — dropping the sentence and
   * withdrawing both Re-check and Disconnect — with no error text anywhere on the page.
   *
   * WITHHELD PER ROW RATHER THAN PER PAGE, which is the difference between this screen and the
   * personal one. There, the page's entire content IS connection state, so drawing nothing is the
   * honest whole answer. Here the page also carries the tools, the grants, Refresh and Remove, none
   * of which touch this read — and a deployment-token server has no connection state on it at all.
   * Collapsing the page on this error took an administrator's Remove button away at the exact
   * moment something was failing, for every plugin in the deployment rather than only the two kinds
   * that read this.
   *
   * BOTH KINDS THAT READ IT, not just the brokered one: the `user-oauth` "Your account" row derives
   * its whole sentence and its Connect button from {@link youConnected}, which is the same defaulted
   * `false` the brokered row was getting.
   */
  const connectionsUnreadable = connections.error !== null;

  const [error, setError] = useState<string | null>(null);
  /* The vendor's own access page, when there is one, so the sentence can link to it. */
  const [disconnected, setDisconnected] = useState<OwnDisconnection | null>(
    null,
  );
  const [dialog, setDialog] = useState<OpenDialog>(null);
  /** Which way the mode-switch confirmation is asking, or null while it is closed. */
  const [modeTarget, setModeTarget] = useState<"personal" | "shared" | null>(
    null,
  );
  /**
   * Whether the confirmation for turning this app off for the whole deployment is open.
   *
   * Ported from CopilotKit/OpenBot #3258 (9c61ad251, MIT): turning off a shared server used to be
   * one press on a switch and removed it for everybody, with no question. The personal edition has
   * one person and keeps the one press; a deployment's server asks first, naming who loses it.
   */
  const [confirmRemove, setConfirmRemove] = useState(false);
  const me = useQuery(currentUserQueryOptions()).data;
  const isAdmin = me?.role === "admin";
  const [token, setToken] = useState("");
  const [instanceHost, setInstanceHost] = useState("");
  const [client, setClient] = useState({ clientId: "", clientSecret: "" });
  /** Who gets the tools, and which, while the grant dialog is open. */
  const [selectedBots, setSelectedBots] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const [selectedRefs, setSelectedRefs] = useState<ReadonlySet<string>>(
    new Set(),
  );
  /**
   * How far through a batch of grants we are, or null when none is running.
   *
   * A count rather than a boolean because a bulk grant is honestly N writes: a Bot times twelve
   * tools is twelve requests, and a button that says only "Granting…" for the length of them gives
   * an administrator no way to tell a slow batch from a stuck one.
   */
  const [granting, setGranting] = useState<{
    done: number;
    total: number;
  } | null>(null);

  /* Every write reports into one banner rather than each growing its own handler. */
  const report = { onError: (thrown: Error) => setError(thrown.message) };
  /** The account asked about before it is disconnected, kept while the dialog closes. */
  const [disconnectingSelf, setDisconnectingSelf] = useState(false);
  const disconnectOwn = useMutation({
    ...disconnectOwnConnectionMutationOptions(queryClient),
    onSuccess: (answer) => {
      setError(null);
      setDisconnected(answer);
      setDisconnectingSelf(false);
    },
  });
  const addCurated = useMutation({
    ...addCuratedServerMutationOptions(queryClient),
    ...report,
  });
  const registerClient = useMutation({
    ...registerOAuthClientMutationOptions(queryClient),
    ...report,
  });
  const refresh = useMutation({
    ...refreshPluginServerMutationOptions(queryClient),
    ...report,
  });
  const ownerGrants = useMutation({
    ...setOwnerGrantsMutationOptions(queryClient),
    ...report,
  });
  const navigate = useNavigate();
  const remove = useMutation({
    ...removePluginServerMutationOptions(queryClient),
    ...report,
    /*
     * BACK TO THE LIST FOR AN APP THIS PAGE CAN'T TURN BACK ON, the way Connections itself treats
     * one. A catalogue app is listed there on or off, and its page, off, offers Connect. An app
     * added from a broker's directory, or by its address, is listed only while it is on, and is
     * added from the directory, which says what adding it means first. With its row gone this page
     * had nothing left to draw and said "Not an app" about the app just turned off.
     *
     * Asked of the catalogue as it stood when the switch was pressed. Awaited, because the
     * mutation runs its own `onSettled` refetch only after this returns: started any sooner, the
     * refetch landed before the navigation and the page drew "Not an app" on its way out.
     */
    onSuccess: async (_data, serverId) => {
      setConfirmRemove(false);
      const listed = queryClient
        .getQueryData(pluginsPageQueryOptions().queryKey)
        ?.catalogue.some((item) => item.key === serverId);
      if (!listed) await navigate(paths.plugins());
    },
  });
  const connectSelf = useMutation({
    // Back to this page afterwards, not to the personal settings screen.
    ...connectAccountMutationOptions("admin"),
    ...report,
    /*
     * A full page navigation, not a fetch. The consent screen is the vendor's own and has to be
     * shown to this person in their own browser; there is deliberately nothing here that could
     * complete it for them, and nothing about being an administrator changes that.
     */
    onSuccess: (start) => {
      /*
       * A 200 with no url on it is not a url to follow. This press is on a `user-oauth` catalogue
       * entry, whose half of that route always mints one or refuses, so this is the server having
       * answered something this page does not understand. Assigning it navigated to a page called
       * `undefined` on this deployment's own origin. See `connectAccountMutationOptions`.
       *
       * `{ connected: true }` is a brokered app's answer and never this half's, so it is the same
       * not-understood answer here.
       */
      const authorizationUrl =
        start !== null && "authorizationUrl" in start
          ? start.authorizationUrl
          : null;
      if (authorizationUrl === null) {
        setError(
          i18n.t(
            "OpenBot got no consent link back, so nothing was connected. Try again, or check this connector's setup if it keeps happening.",
          ),
        );
        return;
      }
      window.location.href = authorizationUrl;
    },
  });
  const entry = plugins.data?.catalogue.find((item) => item.key === key);
  const server = plugins.data?.servers.find((item) => item.id === key);
  const redirectUri = plugins.data?.redirectUri ?? null;
  /*
   * The same shortest path the connection page draws: GitHub's app form takes the callback as a
   * query parameter; every other vendor gets its setup page. The callback is shown below either way.
   */
  const setupUrl =
    entry?.key === "github-mcp" && redirectUri
      ? githubOAuthAppUrl({
          callbackUrl: redirectUri,
          name: appConfig.brand.productName,
        })
      : entry
        ? (entry.clientSetupUrl ?? entry.docsUrl)
        : undefined;
  /*
   * Everybody on the roster, and anybody hidden from it who holds one of this app's grants,
   * withdrawn ones included: see `grantRoster`. Named from the roster rows themselves, because the
   * id-to-name lookup other admin screens use is built from the visible roster alone.
   */
  const bots = grantRoster({
    roster: agents ?? [],
    hidden: hiddenAgents ?? [],
    holders: [
      ...(server?.tools ?? []).flatMap((tool) => tool.grantedTo),
      ...(server?.withdrawn ?? []).flatMap((held) => held.grantedTo),
    ],
  }).map((agent) => ({
    id: agent.id,
    name: agent.name,
    hidden: agent.hidden,
  }));
  /*
   * Every Bot this admin can see, hidden ones included. The mode-switch dialog's dry run can name
   * a Bot that holds no grant on this app today — the default team rule a Shared switch writes
   * reaches `*` — or a Bot hidden from the roster that still holds one of this app's grants, so the
   * lookup has to cover both.
   */
  const botNames = Object.fromEntries(
    [...(agents ?? []), ...(hiddenAgents ?? [])].map((agent) => [
      agent.id,
      agent.name,
    ]),
  );

  const auth = connectionKindFor(server, entry?.auth);
  const title = entry?.title ?? server?.title ?? key;

  /* Bound once because the brokered row below is told it twice — once inside the whole
     disconnected sentence and once on its own — and two copies of it would drift. */
  /* It names this app's own account. It said "your documents" on every app, Gmail included,
     because it was written for Google Drive. */
  const reassurance = t(
    "Setup is complete without it, and it reaches only your own {{title}} account.",
    { title },
  );

  /*
   * A SHARED APP'S ROW IS THE TEAM ACCOUNT, NOT THIS ADMINISTRATOR'S.
   *
   * The deployment row is listed whether or not anything is connected to it, so its presence is not
   * the answer — its `connected` field is. The hook below is still called once and unconditionally,
   * per the rules of hooks; what changes is which row feeds it.
   */
  const shared = server?.accountMode === "shared";
  const sharedConnection = (connections.data?.connections ?? []).find(
    (row) => row.serverId === key && row.holder === "deployment",
  );
  const accountRow = shared ? sharedConnection : connection;

  /*
   * Everything the brokered row below reads and does, shared with the personal connected-accounts
   * screen that draws the same row. See `brokered-account-row.tsx`.
   *
   * `connectSelf` above stays: it is the `user-oauth` row's Connect, which is a different row with
   * no Disconnect beside it and nothing brokered to confirm.
   */
  const brokeredAccount = useBrokeredAccount({
    authScheme: server?.authScheme ?? null,
    // Off the declared capability, never off the vendor's name. See the row's own field.
    reconnectsInPlace: plugins.data?.authorizesPerAction ?? false,
    brokered: auth === "brokered",
    configured: plugins.data?.composioConfigured ?? false,
    recorded: shared ? (sharedConnection?.connected ?? false) : youConnected,
    report: setError,
    // Back to this page afterwards, not to the personal settings screen.
    returnTo: "admin",
    serverId: key,
    /*
     * Absent where this person has never connected the app, and false rather than asserted: with no
     * row there is nothing that could have been checked, which is exactly what the server's own
     * columns default to. The three are optional on the type because that endpoint concatenates two
     * reads and only a brokered row carries them.
     */
    verified: accountRow?.verified ?? false,
    verifiedAt: accountRow?.verifiedAt ?? null,
    /*
     * AND THIS ONE IS NOT FLATTENED, for the reason the personal screen gives: the two above fall
     * back on the server's own column defaults, while a null here is the server's record that the
     * last check spent nothing — not the absence of a record. The row draws a different sentence
     * for each, so the difference has to reach it.
     */
    probe: accountRow?.probe,
    /*
     * WHILE THIS ONE IS, for the reason that screen gives too: it is the Re-check button's gate and
     * not a sentence. The record above says what was spent and this says whether the app has
     * anything to spend today — asking the record the second question is what left a key nothing
     * was tried on with no way to ever have anything tried on it. Absent and false are the same
     * closed gate, so the fallback costs nothing here.
     */
    checkable: accountRow?.checkable ?? false,
  });
  /*
   * The app the brokered sentences name in the personal edition, where the one person reading is
   * spoken to as "you". Undefined in the team edition, whose sentences are about each person.
   */
  const brokeredApp = personal
    ? { title, kind: brokeredAccount.kind }
    : undefined;

  /** Adding is two writes when a token was typed: the credential, then the record pointing at it. */
  const add = async () => {
    setError(null);
    try {
      const credentialId =
        auth === "deployment-bearer"
          ? await storeMcpToken(key, token || undefined)
          : undefined;
      await addCurated.mutateAsync({
        key,
        instanceHost: instanceHost || undefined,
        credentialId,
      });
      if (auth === "user-oauth" && client.clientId && client.clientSecret) {
        await registerClient.mutateAsync({ serverId: key, ...client });
      }
      setToken("");
      setClient({ clientId: "", clientSecret: "" });
      setDialog(null);
      return true;
    } catch (thrown) {
      setError((thrown as Error).message);
      return false;
    }
  };

  /*
   * THE PERSONAL EDITION'S ONE STEP. Adding an app and connecting your account are two decisions
   * only when two people make them. Here Connect adds the app and, for an app reached as you, goes
   * straight on to the account it needs, once the list says there is a client to consent against.
   */
  const connectNew = async () => {
    if (!(await add()) || auth !== "user-oauth") return;
    const fresh = await queryClient.fetchQuery({
      ...pluginsPageQueryOptions(),
      staleTime: 0,
    });
    const added = fresh.servers.find((item) => item.id === key);
    if (added && (added.hasCredential || added.dynamicClient)) {
      connectSelf.mutate(key);
    }
  };

  /**
   * A token app is tested by asking the server for its tools. That is the first call the token is
   * used for, so a wrong token fails here, on the page, instead of in a conversation later.
   */
  const saveToken = async () => {
    if (!(await add())) return;
    try {
      await refresh.mutateAsync(key);
    } catch (thrown) {
      setError((thrown as Error).message);
    }
  };

  /*
   * One write per grant, in selection order. The server records each grant as its own audit row, so
   * a bulk action here is honestly N decisions; a refusal stops the rest and leaves the dialog open
   * with the banner saying why.
   *
   * One refetch for the batch, at the end. Going through the grant mutation invalidated every plugin
   * query after each write and awaited it, so a batch of twenty grants was twenty round trips
   * interleaved with twenty refetches of a list nobody could see behind the dialog — most of the
   * wait, for nothing anybody read. It is invalidated even when a grant is refused, because the ones
   * before it landed and the screen behind is now stale about them.
   */
  const grantSelected = async () => {
    setError(null);
    const total = selectedBots.size * selectedRefs.size;
    setGranting({ done: 0, total });
    let done = 0;
    try {
      for (const agentId of selectedBots) {
        for (const ref of selectedRefs) {
          await grantPlugin({ agentId, kind: "mcp", ref });
          done += 1;
          setGranting({ done, total });
        }
      }
      setDialog(null);
    } catch (thrown) {
      setError((thrown as Error).message);
    } finally {
      await invalidatePlugins(queryClient);
      setGranting(null);
    }
  };

  /*
   * Nothing rather than a placeholder, so no sentence asserts anything while the fetch is open —
   * AND BOTH READS ARE WAITED FOR. `recorded`, `verified`, `verifiedAt`, `probe` and `checkable`
   * all come off the connections read and this gated on `plugins` alone, so a connections read
   * still in flight drew the brokered row with the whole of its state defaulted to "you have never
   * connected this". The personal screen had the identical gap; see its own note.
   */
  if (plugins.isPending || connections.isPending) {
    return <SettingsPage title={t("Plugin")}>{null}</SettingsPage>;
  }
  /*
   * Gated on the plugin list having ARRIVED, the guard the per-Bot grant screen already keeps
   * (`plugins.data && !server`). `isPending` goes false on a failed fetch exactly as it does on a
   * successful one, so `!(entry || server)` alone cannot tell "this deployment has no plugin by
   * that name" apart from "the plugin list could not be read", and a request that never came back
   * is no evidence for the first. Nothing on this page survives the failure: the title, the tools
   * and the grants are all that one response.
   */
  if (!plugins.data) {
    return (
      <SettingsPage
        backButton={{
          label: t(paths.pluginsLabel),
          linkProps: paths.plugins(),
        }}
        title={t(paths.pluginsLabel)}
      >
        <p className="mt-12 text-destructive text-sm" role="alert">
          {personal
            ? t("Couldn't load your apps. Reload the page.")
            : t("Couldn't load plugins. Reload the page.")}
        </p>
      </SettingsPage>
    );
  }
  if (!(entry || server)) {
    return (
      <SettingsPage
        backButton={{
          label: t(paths.pluginsLabel),
          linkProps: paths.plugins(),
        }}
        description={
          personal
            ? t("There is no app with that name.")
            : t("There is no plugin with that name, here or in the catalogue.")
        }
        title={personal ? t("Not an app") : t("Not a plugin")}
      >
        <PageEmpty
          icon={IconPuzzle}
          title={personal ? t("App not found") : t("Plugin not found")}
        >
          {t("Nothing to configure.")}
        </PageEmpty>
      </SettingsPage>
    );
  }

  const listed = server ? listedTools(server.tools, personal ? key : null) : [];
  /* The grant dialog's two halves of the tool list, split by what a boundary would see. */
  const reads = server?.tools.filter((tool) => tool.effect !== "write") ?? [];
  const writes = server?.tools.filter((tool) => tool.effect === "write") ?? [];
  const chosenWrites = writes.filter((tool) =>
    selectedRefs.has(tool.ref),
  ).length;
  const chosenNames = bots
    .filter((bot) => selectedBots.has(bot.id))
    .map((bot) => bot.name);
  /* The team account's own sentence: its name and who connected it, when the record has them. */
  const sharedConnectedAs = sharedConnection?.displayName
    ? ` ${t("as {{account}}", { account: sharedConnection.displayName })}`
    : "";
  const sharedConnectedBy = sharedConnection?.connectedBy
    ? ` ${t("by {{person}}", { person: sharedConnection.connectedBy })}`
    : "";

  const toolsSection = server ? (
    <PageSection
      className={embedded ? "mt-8" : undefined}
      /*
       * Beside the heading rather than on the page's own baseline. Refreshing is about this list
       * and nothing else on the screen — it asks the vendor what it offers now — so it belongs
       * where the list is named. Ghost, because it is a maintenance action rather than the thing
       * an administrator came here to do.
       */
      action={
        <div className="flex gap-1.5">
          <Button
            onClick={() => refresh.mutate(key)}
            size="sm"
            type="button"
            variant="ghost"
          >
            {t("Refresh tools")}
          </Button>
          {/*
           * Outline where refresh is ghost: granting is the thing an administrator came to
           * this section to do. Hidden rather than disabled with nothing to grant — a dialog
           * over an empty list could only explain its own emptiness.
           */}
          {/* Not in the personal edition, where every Bot has every tool already. */}
          {!personal && server.tools.length > 0 && bots.length > 0 ? (
            <Button
              onClick={() => {
                setSelectedBots(new Set());
                setSelectedRefs(new Set());
                setDialog("grant");
              }}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("Grant tools…")}
            </Button>
          ) : null}
        </div>
      }
      description={
        personal
          ? // The setting by the name Settings > Approvals gives it, so a person can find it there.
            t(
              "Every agent can use these. While {{setting}} is on, an agent asks you before it uses one that makes changes.",
              { setting: t(ASK_FIRST_TITLE) },
            )
          : t(
              "An agent only sees the tools it has been given. Each call is checked when it happens, so removing access applies from the next call.",
            )
      }
      title={embedded ? t("Tools and agents") : t("Tools")}
    >
      {entry?.readOnly ? (
        <p className="text-muted-foreground text-sm">
          {t(
            "This app is connected with read-only access. Its tools that change data are listed, but they aren't available.",
          )}
        </p>
      ) : null}
      <SkippedToolsNotice
        names={server.skippedTools ?? []}
        serverId={personal ? key : undefined}
      />
      {server.tools.length === 0 ? (
        <PageEmpty icon={IconTool} title={t("No tools listed")}>
          {toolsListError(server.lastError, { title, personal }) ??
            t("Refresh tools to check again.")}
        </PageEmpty>
      ) : (
        <PageRows>
          {listed.map((tool, index) => (
            <React.Fragment key={tool.ref}>
              {/* A real link with no children: children passed to `render` replace the row's own. */}
              {/* A list in the personal edition: there is nobody to give a tool to one at a time. */}
              <Item
                render={
                  personal ? undefined : (
                    <Link {...paths.pluginTool(key, tool.name)} />
                  )
                }
                size="sm"
              >
                <ItemContent>
                  {personal ? (
                    <ToolInWords serverId={key} tool={tool} />
                  ) : (
                    <>
                      <ItemTitle className="font-mono text-xs">
                        {tool.name}
                      </ItemTitle>
                      <ItemDescription>{tool.description}</ItemDescription>
                    </>
                  )}
                </ItemContent>
                <ItemActions>
                  {/*
                   * How many Bots hold it, not which. The names were here as a chip each and
                   * turned every row into a wrapping cluster of controls — twenty-four of them
                   * across this list — with the tool's own name losing the fight for attention.
                   * A count is what a reader scanning for "what is exposed, and how widely" is
                   * actually asking, and the names are one click away where they can be switched
                   * one at a time.
                   */}
                  {personal ? null : (
                    <span className="text-muted-foreground text-xs">
                      {grantSummary(tool.grantedTo.length, bots.length)}
                    </span>
                  )}
                  {/*
                   * The effect, not a description. It is what a boundary written about writes
                   * evaluates, and an operator writing that rule has no other way to know.
                   */}
                  <span
                    className={
                      tool.effect === "write"
                        ? "text-amber-600 text-xs dark:text-amber-500"
                        : "text-muted-foreground text-xs"
                    }
                  >
                    {tool.effect === "write" ? t("changes things") : t("reads")}
                  </span>
                  {personal ? null : (
                    <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                  )}
                </ItemActions>
              </Item>
              {index !== server.tools.length - 1 && <Separator />}
            </React.Fragment>
          ))}
        </PageRows>
      )}

      {/*
       * The same grants, from the Bot's end.
       *
       * In this section rather than one of its own, because it is not a second subject: the
       * list above is one action and every Bot, and these rows are one Bot and every action.
       * Which way round somebody wants it depends on what they came here to do — write a rule
       * about an action, or set a Bot up — and an app of a hundred and sixty-seven actions is
       * only approachable from this end.
       */}
      {(embedded || !personal) && server.tools.length > 0 && bots.length > 0 ? (
        <>
          <p className="mt-8 font-medium text-sm">
            {personal ? t("Agents with access") : t("By agent")}
          </p>
          <PageRows>
            {bots.map((bot, index) => (
              <React.Fragment key={bot.id}>
                {/* A real link with no children: children passed to `render` replace the row's own. */}
                <Item
                  render={<Link {...paths.pluginBot(key, bot.id)} />}
                  size="sm"
                >
                  <ItemContent>
                    <ItemTitle>{bot.name}</ItemTitle>
                    <ItemDescription>
                      {personal
                        ? t("This agent can use every tool this app offers.")
                        : bot.hidden
                          ? t(
                              "Hidden from your roster. Turn this app's actions on or off one at a time.",
                            )
                          : t(
                              "Turn this app's actions on or off one at a time.",
                            )}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    {/*
                     * Only on a Shared app: a Personal one has no one account behind it for a
                     * Bot to stand with, so there is nothing here to approve.
                     */}
                    {shared ? (
                      <BotApprovalText botId={bot.id} serverId={key} />
                    ) : null}
                    <span className="text-muted-foreground text-xs">
                      {heldSummary(
                        server.tools.filter((tool) =>
                          tool.grantedTo.includes(bot.id),
                        ).length,
                        server.tools.length,
                        t,
                      )}
                    </span>
                    <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                  </ItemActions>
                </Item>
                {index !== bots.length - 1 && <Separator />}
              </React.Fragment>
            ))}
          </PageRows>
        </>
      ) : null}
    </PageSection>
  ) : null;

  /*
   * THE SETUP HALF, AS A PIECE. The personal edition's app page draws it too: the OAuth client row,
   * the token row and the add row are the only place a key is typed, and returning just the tools
   * list from `embedded` left the Solo page without them — the list said "Configurar" and the page
   * had nowhere to configure.
   */
  /*
   * THE SETUP DIALOGS TRAVEL WITH THE SETUP ROWS. Pressing the token row sets `dialog`; with only
   * the rows returned, the personal edition's page drew a button that opened nothing.
   */
  /*
   * THE SWITCH — or, before the app exists, the one row that adds it. The personal edition's page
   * draws it above the setup rows: it is the first step, and without it "Configurar" on the list
   * opened a page whose only control was a token field for an app that was not on yet.
   */
  const isCustom = server?.provenance === "custom";
  const isPrivate = server?.visibility === "private";

  const switchSection = (
    <>
      {/*
       * No section heading. This is one decision, and a heading over a single row that repeats the
       * row's own title tells a reader nothing they cannot already see.
       */}
      <PageSection>
        <PageRows className="mt-0">
          {/*
           * Binary and immediate, which is what the layout skill reserves a Switch for: it takes
           * effect when switched and there is no save. It replaces an "Add to deployment" button and
           * a destructive "Remove" row that were the same decision drawn twice, in two places, one of
           * them looking far more dangerous than the other.
           *
           * The description states the consequence in the present tense, in both directions, because
           * switching this off deletes every grant on the vendor's tools and that is not recoverable
           * by switching it back on.
           */}
          {alwaysOn ? (
            <Item size="sm">
              <ItemContent>
                <ItemTitle>{t("Always on")}</ItemTitle>
                <ItemDescription>
                  {t("Every agent can use it to schedule its own work.")}
                </ItemDescription>
              </ItemContent>
            </Item>
          ) : isCustom && server ? (
            /*
             * Figma "Conexões · servidor personalizado" (479:483355), quadros 11–13b: the same
             * "Who it's for" and "Delete server" the column draws, so the full page and the column
             * never say it two ways. "Just me" and Delete ask first; opening it to everyone does not.
             */
            <div className="flex flex-col gap-5 px-4 pt-3.5 pb-2">
              {!personal ? (
                <CustomServerAudience canChange={isAdmin} server={server} />
              ) : null}
              <CustomServerDelete
                onDeleted={() => {
                  const listed = queryClient
                    .getQueryData(pluginsPageQueryOptions().queryKey)
                    ?.catalogue.some((item) => item.key === server.id);
                  if (!listed) void navigate(paths.plugins());
                }}
                personal={personal}
                server={server}
              />
            </div>
          ) : personal && !server ? (
            <Item size="sm">
              <ItemContent>
                <ItemTitle>{t("Add {{title}}", { title })}</ItemTitle>
                <ItemDescription>
                  {t(
                    "Connect it to give your agents its tools. Agents can read with it right away, and ask you before they change anything.",
                  )}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Button
                  aria-label={t("Connect {{title}}", { title })}
                  disabled={addCurated.isPending || connectSelf.isPending}
                  onClick={() => void connectNew()}
                  size="sm"
                  type="button"
                >
                  {/*
                   * The same word the list uses for the same app: one that still needs a client or
                   * a token is "Configurar" here too, because its press is what opens that field.
                   */}
                  {setupNeedOf(
                    { auth, oneStep: entry?.oneStep },
                    // No row means no credential yet: that is what this branch is.
                    false,
                  ) === "none"
                    ? t("Connect")
                    : t("Configure")}
                </Button>
              </ItemActions>
            </Item>
          ) : (
            <Item size="sm">
              <ItemContent>
                <ItemTitle>
                  {personal ? t("Turned on") : t("Enable for this deployment")}
                </ItemTitle>
                <ItemDescription>
                  {personal
                    ? t(
                        "Your agents can use its tools. Turning this off removes it and every agent's access to its tools.",
                      )
                    : server
                      ? t(
                          "Agents can be given its tools. Turning this off removes it and every agent's access to its tools.",
                        )
                      : t(
                          "No agent can reach this vendor. Turn it on to set it up and give agents its tools.",
                        )}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Switch
                  aria-label={
                    personal
                      ? t("Turn {{title}} on or off", { title })
                      : t("Enable {{title}} for this deployment", { title })
                  }
                  checked={server !== undefined}
                  onCheckedChange={(next) => {
                    setError(null);
                    if (next) {
                      void add();
                      return;
                    }
                    /*
                     * ONE PRESS IN THE PERSONAL EDITION, A QUESTION EVERYWHERE ELSE. Removing a
                     * deployment's server ends it for every agent and withdraws every account at
                     * the vendor, and the server cannot undo it. #3258 made the same split
                     * upstream, where the switch's off position deleted a server for everyone.
                     */
                    if (personal) {
                      remove.mutate(key);
                      return;
                    }
                    remove.reset();
                    setConfirmRemove(true);
                  }}
                />
              </ItemActions>
            </Item>
          )}

          {/*
           * ONLY A BROKERED APP THAT HAS AN ACCOUNT TO MAKE. `NO_AUTH` is the Composio scheme with
           * nothing to connect at all — see `brokeredAccountsListedOn` — so there is no personal/
           * shared choice to offer for it, and a row here could only open a dialog that refuses.
           */}
          {/* The personal edition has one person, so whose account it is has one answer: yours. */}
          {!personal &&
          server &&
          brokeredProvenance(server.provenance) &&
          server.authScheme !== "NO_AUTH" ? (
            <>
              <Separator />
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>{t("Whose account")}</ItemTitle>
                  <ItemDescription>
                    {server.accountMode === "shared"
                      ? server.sharedOnly
                        ? t(
                            "One shared account for everyone. It signs in with this deployment's own client, so it can't be made personal.",
                          )
                        : t("One shared account for everyone.")
                      : server.sharedOnly
                        ? t(
                            "It signs in with this deployment's own client, so only a shared account can connect it.",
                          )
                        : t("Each person connects their own.")}
                  </ItemDescription>
                </ItemContent>
                {/*
                 * NO WAY BACK TO PERSONAL FOR AN APP THAT CAN ONLY HOLD A SHARED ACCOUNT, read off
                 * the listing's `sharedOnly` and never off the app's name. Personal would leave it
                 * with nobody able to connect it: the server refuses a person's account there.
                 */}
                {server.sharedOnly && server.accountMode === "shared" ? null : (
                  <ItemActions>
                    <Button
                      onClick={() =>
                        setModeTarget(
                          server.accountMode === "shared"
                            ? "personal"
                            : "shared",
                        )
                      }
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      {server.accountMode === "shared"
                        ? t("Make personal")
                        : t("Make shared")}
                    </Button>
                  </ItemActions>
                )}
              </Item>
            </>
          ) : null}

          {/*
           * Who may give the app to a Bot. Binary and immediate, so a Switch. Every person's own
           * account and the built-in Routines start on; a deployment token, a shared account and an
           * app with no account start off, because a Bot given one of those reaches an account that
           * is not the asker's. An owner's grant runs on the asker's own account, except on a shared
           * account, where the grant lets the people who can use the Bot use the team account.
           * Not in the personal edition, where the owner of every Bot is the one person.
           */}
          {server && !personal && !alwaysOn && !(isCustom && isPrivate) ? (
            <>
              <Separator />
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>
                    {t("Agent owners can give it to their agents")}
                  </ItemTitle>
                  <ItemDescription>
                    {server.ownerGrants !== "any"
                      ? t("Only an admin can give it to an agent.")
                      : shared
                        ? t(
                            "Agent owners who give it to their agents let those agents use the team account.",
                          )
                        : t(
                            "People can let agents they own use it, on the account of whoever is asking.",
                          )}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Switch
                    aria-label={t(
                      "Let agent owners give {{title}} to their agents",
                      { title },
                    )}
                    checked={server.ownerGrants === "any"}
                    disabled={ownerGrants.isPending}
                    onCheckedChange={(next) => {
                      setError(null);
                      ownerGrants.mutate({
                        serverId: key,
                        ownerGrants: next ? "any" : "admin",
                      });
                    }}
                  />
                </ItemActions>
              </Item>
            </>
          ) : null}
        </PageRows>
      </PageSection>
    </>
  );

  const setupDialogs = (
    <Dialog
      onOpenChange={(open) => setDialog(open ? dialog : null)}
      open={dialog !== null && dialog !== "grant"}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {dialog === "client"
              ? t("OAuth client for {{title}}", { title })
              : dialog === "instance"
                ? t("Instance host for {{title}}", { title })
                : t("Access token for {{title}}", { title })}
          </DialogTitle>
          <DialogDescription>
            {dialog === "client"
              ? t(
                  "From the vendor's console. The secret is saved in {{deployment}}'s vault and never shown again.",
                  { deployment: t(paths.deploymentName) },
                )
              : dialog === "instance"
                ? t(
                    "Your own hostname with this vendor. It is checked against the vendor's pattern before it is saved.",
                  )
                : t("Saved in {{deployment}}'s vault and never shown again.", {
                    deployment: t(paths.deploymentName),
                  })}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4">
          {dialog === "client" ? (
            <div className="mb-3 space-y-1 text-xs">
              {setupUrl ? (
                <p>
                  <a
                    className="inline-flex items-center gap-1 underline underline-offset-2"
                    href={setupUrl}
                    rel="noreferrer"
                    target="_blank"
                  >
                    {t("Where to create the app")}
                    <IconExternalLink className="size-3" />
                  </a>
                </p>
              ) : null}
              {redirectUri ? (
                <p className="break-all text-muted-foreground">
                  {t("Return address:")}{" "}
                  <code className="font-mono">{redirectUri}</code>
                </p>
              ) : null}
            </div>
          ) : dialog === "token" && entry ? (
            <p className="mb-3 text-xs text-muted-foreground">
              {t("Where to get the token:")}{" "}
              <a
                className="underline underline-offset-2"
                href={entry.clientSetupUrl ?? entry.docsUrl}
                rel="noreferrer"
                target="_blank"
              >
                {t("Open {{vendor}}'s page", { vendor: entry.vendor })}
              </a>
            </p>
          ) : null}
          <FieldGroup>
            {dialog === "client" ? (
              <>
                <Field>
                  <FieldLabel htmlFor="client-id">{t("Client ID")}</FieldLabel>
                  <Input
                    id="client-id"
                    onChange={(event) =>
                      setClient((c) => ({
                        ...c,
                        clientId: event.target.value,
                      }))
                    }
                    value={client.clientId}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="client-secret">
                    {t("Client secret")}
                  </FieldLabel>
                  <Input
                    id="client-secret"
                    onChange={(event) =>
                      setClient((c) => ({
                        ...c,
                        clientSecret: event.target.value,
                      }))
                    }
                    type="password"
                    value={client.clientSecret}
                  />
                </Field>
              </>
            ) : dialog === "instance" ? (
              <Field>
                <FieldLabel htmlFor="instance-host">
                  {t("Instance host")}
                </FieldLabel>
                <Input
                  id="instance-host"
                  onChange={(event) => setInstanceHost(event.target.value)}
                  placeholder="https://your-instance.service-now.com"
                  value={instanceHost}
                />
              </Field>
            ) : (
              <Field>
                <FieldLabel htmlFor="access-token">
                  {t("Access token")}
                </FieldLabel>
                <Input
                  id="access-token"
                  onChange={(event) => setToken(event.target.value)}
                  type="password"
                  value={token}
                />
              </Field>
            )}
          </FieldGroup>
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={() => setDialog(null)} size="sm" variant="ghost">
            {t("Cancel")}
          </Button>
          <Button
            disabled={
              (dialog === "token" && !token.trim()) ||
              addCurated.isPending ||
              refresh.isPending
            }
            onClick={() => {
              if (dialog === "token") {
                void saveToken();
                return;
              }
              if (!server) {
                void add();
                return;
              }
              if (dialog === "client") {
                registerClient.mutate({ serverId: key, ...client });
              }
              setDialog(null);
            }}
            size="sm"
          >
            {dialog === "token" ? t("Save and test") : t("Save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  /*
   * ASKS BEFORE TAKING AN APP FROM EVERYBODY. The switch used to do it in the same press that
   * turned a personal app off: removal ends every agent's access and withdraws every account at
   * the vendor, and it cannot be undone. Ported from CopilotKit/OpenBot #3258 (9c61ad251, MIT),
   * whose Delete row asks first and says who loses the server.
   */
  const removeDialog = (
    <Dialog
      onOpenChange={(open) => {
        if (!open) setConfirmRemove(false);
      }}
      open={confirmRemove}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {isCustom
              ? t("Delete {{title}}?", { title })
              : t("Turn off {{title}} for everyone?", { title })}
          </DialogTitle>
          <DialogDescription
            data-testid={isCustom ? "added-server-delete-who" : undefined}
          >
            {isCustom
              ? personal || isPrivate
                ? t(
                    "Only you lose access to {{title}}. Your agents lose access to its tools. You can't undo this.",
                    { title },
                  )
                : t(
                    "Everyone in this deployment loses access to {{title}}, along with every agent's access to its tools and every connected account. You can't undo this.",
                    { title },
                  )
              : t(
                  "It's removed from this deployment, with every agent's access to its tools and every connected account. You can't undo this. To use it again, add it again and reconnect.",
                )}
          </DialogDescription>
        </DialogHeader>
        {remove.error ? (
          <DialogBody className="mt-4">
            <p className="text-destructive text-sm" role="alert">
              {remove.error.message}
            </p>
          </DialogBody>
        ) : null}
        <DialogFooter className="mt-4">
          <Button
            onClick={() => setConfirmRemove(false)}
            size="sm"
            variant="ghost"
          >
            {t("Cancel")}
          </Button>
          <Button
            disabled={remove.isPending}
            onClick={() => remove.mutate(key)}
            size="sm"
            variant="destructive"
          >
            {isCustom
              ? remove.isPending
                ? t("Deleting…")
                : t("Delete server")
              : remove.isPending
                ? t("Turning off…")
                : t("Turn off for everyone")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  /*
   * What the vendor registers on its own. Read off the row when there is one and off the catalogue
   * entry when the app has not been added yet, which is the personal edition's first step.
   */
  const dynamicClient = server?.dynamicClient ?? entry?.oneStep === true;
  const connectionSection =
    server || (personal && entry) ? (
      <PageSection
        className={embedded ? "mt-8" : undefined}
        description={
          /* The personal edition has one person, so each sentence speaks to them and names nobody else. */
          auth === "user-oauth"
            ? personal
              ? i18n.t(
                  "Connect your {{title}} account through OpenBot. OpenBot registers an OAuth client, and your agents see only what you can see.",
                  { title },
                )
              : t(
                  "This vendor answers as whoever is asking. The deployment registers an OAuth client, and each person connects their own account. An agent only sees what that person can see.",
                )
            : auth === "builtin"
              ? `${t(
                  "Built into {{deployment}}. There is no vendor to reach and no credential to keep.",
                  { deployment: atStart(t(paths.deploymentName)) },
                )} ${personal ? t("A call runs as you.") : t("A call runs as whoever asked.")}`
              : auth === "brokered"
                ? /* The row below says how, at length. This says whose account it is, which is the part that decides what an admin has to do here — which is nothing. */
                  brokeredConnectionDescription(provider, brokeredApp)
                : auth === "person-entra"
                  ? t(
                      "This server answers as whoever is asking. Each call carries a token Microsoft Entra issues for that person, so an agent only sees what they can see.",
                    )
                  : personal
                    ? i18n.t(
                        "What OpenBot sends to {{title}}. Your agents all use it.",
                        { title },
                      )
                    : t(
                        "What {{deployment}} sends to the vendor. One credential for everybody.",
                        { deployment: t(paths.deploymentName) },
                      )
        }
        title={t("Connection")}
      >
        {/*
         * Rows that DO something, and nothing else — with two admitted exceptions. The layout
         * skill's third row kind — a value with no chevron and nothing to click — earns its
         * place on a screen full of them, but among four actionable rows a dead one reads as a
         * control that has stopped working. The redirect URI is prose under the card instead.
         *
         * The first exception is the OAuth client row for a vendor with a dynamic client: there
         * is a real fact to state — this deployment registers itself, nobody configures it —
         * right where the actionable client row would otherwise sit. Leaving that slot empty
         * would read as a missing setup step, not as nothing to do.
         *
         * The second is the whole Connection card for a builtin server: there is nothing to
         * configure, but a card of nothing under a "Connection" heading reads as a missing setup
         * step rather than as the answer. The row states that plainly instead of leaving the
         * card empty — and being first, it also gives the docsUrl row below something other than
         * the card's own top border to sit its leading separator against.
         *
         * The third is the brokered row, for the same reason as the second and one more: an
         * administrator looking at a Connection card with only somebody's personal account on it
         * will reasonably look for the deployment's half of the arrangement. There is one, it is
         * just not theirs to type, and saying so is the only way this card is not read as
         * half-configured.
         */}
        <PageRows>
          {auth === "builtin" ? (
            /*
             * Nothing to click. A builtin server runs inside this deployment, on tables it
             * already owns — there is no vendor to authenticate to and no credential to store.
             */
            <Item size="sm">
              <ItemContent>
                <ItemTitle>{t("Connection")}</ItemTitle>
                <ItemDescription>
                  {t(
                    "Nothing to set up. These tools run inside {{deployment}}, on its own data.",
                    { deployment: t(paths.deploymentName) },
                  )}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <span className="text-muted-foreground text-xs">
                  {t("Built in")}
                </span>
              </ItemActions>
            </Item>
          ) : null}

          {auth === "brokered" ? (
            /*
             * Nothing to click. The deployment's half of a brokered app is one key held once,
             * for Composio rather than for this vendor, and it is set where every brokered app
             * reads it from — not here, per app, by hand.
             */
            <Item size="sm">
              <ItemContent>
                <ItemTitle>{t("How this is reached")}</ItemTitle>
                <ItemDescription>
                  {
                    brokeredReach(
                      provider,
                      brokeredApp,
                      brokeredAccount.kind === "fields",
                    ).description
                  }
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <span className="text-muted-foreground text-xs">
                  {brokeredReach(provider, brokeredApp).badge}
                </span>
              </ItemActions>
            </Item>
          ) : null}

          {auth === "person-entra" ? (
            /*
             * Nothing to click. The scope is set when the server is added by URL, and each call
             * exchanges the asking person's own Microsoft sign-in for a token to it. Shown so an
             * admin can see the mark at all: without this row the page drew the shared-token
             * shape over a server that never sends one.
             */
            <Item size="sm">
              <ItemContent>
                <ItemTitle>{t("How this is reached")}</ItemTitle>
                <ItemDescription>
                  {t(
                    "As the person asking, through their Microsoft sign-in. There is no token to paste.",
                  )}
                </ItemDescription>
                <code className="mt-1 block break-all font-mono text-muted-foreground text-xs">
                  {server?.entraScope}
                </code>
              </ItemContent>
              <ItemActions>
                <span className="text-muted-foreground text-xs">
                  Microsoft Entra
                </span>
              </ItemActions>
            </Item>
          ) : null}

          {auth === "deployment-bearer" ? (
            <Item
              render={
                <button onClick={() => setDialog("token")} type="button" />
              }
              size="sm"
            >
              <ItemContent>
                <ItemTitle>{t("Access token")}</ItemTitle>
                <ItemDescription>
                  {t("Sent with every call to this vendor.")}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <span className="text-muted-foreground text-xs">
                  {server?.hasCredential ? t("Saved") : t("Not set")}
                </span>
                <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </ItemActions>
            </Item>
          ) : null}

          {auth === "user-oauth" && dynamicClient ? (
            /*
             * Nothing to click. This deployment registers its own OAuth client with the
             * vendor (RFC 7591) the first time anybody connects, so there is no client id
             * or secret for an administrator to hold, let alone paste.
             */
            <Item size="sm">
              <ItemContent>
                <ItemTitle>{t("OAuth client")}</ItemTitle>
                <ItemDescription>
                  {t(
                    "{{deployment}} registers itself with the vendor on first connect. There is nothing to paste.",
                    { deployment: atStart(t(paths.deploymentName)) },
                  )}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <span className="text-muted-foreground text-xs">
                  {t("Self-registered")}
                </span>
              </ItemActions>
            </Item>
          ) : null}

          {auth === "user-oauth" && !dynamicClient ? (
            <Item
              render={
                <button onClick={() => setDialog("client")} type="button" />
              }
              size="sm"
            >
              <ItemContent>
                <ItemTitle>{t("OAuth client")}</ItemTitle>
                <ItemDescription>
                  {t(
                    "Identifies {{deployment}} to the vendor. On its own, it can't reach anyone's documents.",
                    { deployment: t(paths.deploymentName) },
                  )}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <span className="text-muted-foreground text-xs">
                  {server?.hasCredential
                    ? t("Registered")
                    : t("Not registered")}
                </span>
                <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </ItemActions>
            </Item>
          ) : null}

          {/*
           * The administrator's own account, on the setup screen.
           *
           * Setting a connector up and knowing whether it works are different questions, and the
           * second used to have no answer here: an administrator finished configuring Drive and
           * had to go to their personal settings to find out whether any of it was right. This row
           * answers it in place, and stays honest about being personal — it is this person's
           * connection, not deployment state, and it reaches their documents and nobody else's.
           *
           * It is NOT part of setup. The connector is fully configured without it, which is why it
           * sits below the client and says so rather than reading as the next required step.
           *
           * Shown once a client exists, because there is nothing to consent against before
           * that: a Connect button with no OAuth client behind it can only fail. A vendor with a
           * dynamic client is the exception — there is no client to register in advance, so
           * Connect is shown right away and is itself what creates one.
           *
           * A brokered app is shown right away too, and for the same reason: there is nothing
           * for an administrator to configure first, so there is no state in which connecting
           * could only fail. It is the one row on this card that is not optional in practice —
           * a brokered app reaches nobody until somebody connects — but it is still personal,
           * and still this person's account and nobody else's.
           *
           * The two are drawn by different things, which is the honest arrangement rather than
           * one row branching on `auth` in five places. A brokered account is ended from here as
           * well as begun, and says so; an OAuth one is withdrawn at the vendor and this page
           * offers no button pretending otherwise.
           */}
          {auth === "brokered" ? (
            <>
              <Separator />
              {connectionsUnreadable ? (
                <ConnectionStateUnreadable />
              ) : server?.sharedOnly && !shared ? (
                /*
                 * NO PERSONAL CONNECT FOR AN APP THAT CAN ONLY HOLD A SHARED ACCOUNT. It signs in
                 * with this deployment's own client, so this administrator's "own" account would
                 * be the organization's access under their name; the server refuses it. What is
                 * left to do is the switch above, after which the team account row is drawn here.
                 */
                <Item size="sm">
                  <ItemContent>
                    <ItemTitle>{t("Team account")}</ItemTitle>
                    <ItemDescription>
                      {t(
                        "{{title}} connects only as one shared account. Make it shared above, then connect the team account here and give it to agents.",
                        { title },
                      )}
                    </ItemDescription>
                  </ItemContent>
                </Item>
              ) : shared ? (
                <BrokeredAccountRow
                  account={brokeredAccount}
                  edition={paths.edition}
                  connectedDescription={`${t("Connected")}${sharedConnectedAs}${sharedConnectedBy}. ${t("Every agent with these tools acts as this account.")}`}
                  disconnectedDescription={t(
                    "No team account is connected. Agents with these tools are refused.",
                  )}
                  heading={t("Team account")}
                  notice={t("Sign in as the team account, not your own.")}
                  provider={provider}
                  title={title}
                />
              ) : (
                <BrokeredAccountRow
                  account={brokeredAccount}
                  edition={paths.edition}
                  /* Said beside the button rather than after it: disconnecting ends the account
                       at Composio, so what it undoes is not the row here but the grant on this
                       person's mailbox, and connecting again is a fresh consent. Every Bot has
                       every tool in the personal edition, as the OAuth row below says. */
                  connectedDescription={
                    personal
                      ? `${t("Connected. Your agents use your {{title}} as you.", { title })} ${brokeredDisconnectNote(provider)}`
                      : `${t("Connected. An agent with these tools uses your {{title}} as you.", { title })} ${brokeredDisconnectNote(provider)}`
                  }
                  /* One person: connecting is what lets their Bots use it, as the OAuth row
                       below says, and there is no setup it could be beside. */
                  disconnectedDescription={
                    personal
                      ? t(
                          "Connect your {{title}} account so your agents can use it.",
                          {
                            title,
                          },
                        )
                      : `${t("Connect your own account to try this connector.")} ${reassurance}`
                  }
                  /* The half of the line above that is true whichever way this app connects.
                       An app whose key somebody types gets a different first sentence from the
                       row — pressing Connect opens a form rather than leaving for a consent
                       screen — and an administrator still has to be told they are not the step
                       that finishes the connector. */
                  disconnectedReassurance={personal ? undefined : reassurance}
                  provider={provider}
                  startConnect={startConnect}
                  title={title}
                />
              )}
            </>
          ) : null}

          {auth === "user-oauth" && (server?.hasCredential || dynamicClient) ? (
            <>
              <Separator />
              {connectionsUnreadable ? (
                <ConnectionStateUnreadable />
              ) : (
                <Item size="sm">
                  <ItemContent>
                    <ItemTitle>{t("Your account")}</ItemTitle>
                    <ItemDescription>
                      {personal
                        ? youConnected
                          ? t(
                              "Connected. Your agents use your {{title}} as you.",
                              {
                                title,
                              },
                            )
                          : t(
                              "Connect your {{title}} account so your agents can use it.",
                              { title },
                            )
                        : youConnected
                          ? t(
                              "Connected. An agent with these tools uses your {{title}} as you. Everybody else connects their own.",
                              { title },
                            )
                          : `${t("Connect your own account to try this connector.")} ${reassurance}`}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    {youConnected ? (
                      <>
                        {/* Decorative: the word beside it already says which. */}
                        <span
                          aria-hidden="true"
                          className="size-1.5 rounded-full bg-emerald-500"
                        />
                        <span className="text-muted-foreground text-xs">
                          {t("Connected")}
                        </span>
                        <Button
                          disabled={disconnectOwn.isPending}
                          onClick={() => {
                            setDisconnected(null);
                            disconnectOwn.reset();
                            setDisconnectingSelf(true);
                          }}
                          size="sm"
                          type="button"
                          variant="ghost"
                        >
                          {t("Disconnect")}
                        </Button>
                      </>
                    ) : (
                      <>
                        {needsReconnect ? (
                          <span className="text-muted-foreground text-xs">
                            {t("Needs reconnecting")}
                          </span>
                        ) : (
                          <NotConnected />
                        )}
                        {/* The arrow says this leaves OpenBot for the vendor's consent page. It does. */}
                        <Button
                          disabled={connectSelf.isPending}
                          onClick={() => {
                            setError(null);
                            setDisconnected(null);
                            connectSelf.mutate(key);
                          }}
                          size="sm"
                          type="button"
                          variant="outline"
                        >
                          {needsReconnect ? t("Reconnect") : t("Connect")}
                          <IconArrowUpRight />
                        </Button>
                      </>
                    )}
                  </ItemActions>
                </Item>
              )}
              <ConfirmDialog
                action={t("Disconnect")}
                error={disconnectOwn.error}
                onConfirm={() => disconnectOwn.mutate(key)}
                onOpenChange={setDisconnectingSelf}
                open={disconnectingSelf}
                pending={disconnectOwn.isPending}
                pendingAction={t("Disconnecting…")}
                title={t("Disconnect your {{vendor}} account?", {
                  vendor: title,
                })}
              >
                <p>
                  {personal
                    ? t("Your Bots can't use your {{vendor}} as you anymore.", {
                        vendor: title,
                      })
                    : t("Bots can't use your {{vendor}} as you anymore.", {
                        vendor: title,
                      })}{" "}
                  {t("You can connect it again.")}
                </p>
              </ConfirmDialog>
            </>
          ) : null}

          {entry?.perInstance ? (
            <>
              <Separator />
              <Item
                render={
                  <button onClick={() => setDialog("instance")} type="button" />
                }
                size="sm"
              >
                <ItemContent>
                  <ItemTitle>{t("Instance host")}</ItemTitle>
                  <ItemDescription>
                    {t(
                      "This vendor gives every customer their own hostname. It is checked against the vendor's pattern before it is saved.",
                    )}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <span className="text-muted-foreground text-xs">
                    {server?.url ?? t("Not set")}
                  </span>
                  <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                </ItemActions>
              </Item>
            </>
          ) : null}

          {entry?.docsUrl ? (
            <>
              <Separator />
              <Item
                render={
                  <a href={entry.docsUrl} rel="noreferrer" target="_blank" />
                }
                size="sm"
              >
                <ItemContent>
                  <ItemTitle>
                    {auth === "builtin"
                      ? t("Documentation")
                      : t("Vendor documentation")}
                  </ItemTitle>
                  <ItemDescription>
                    {auth === "builtin"
                      ? t(
                          "What these tools offer, from the people who maintain them.",
                        )
                      : t(
                          "What this server offers, from the people who maintain it.",
                        )}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <IconExternalLink className="size-4 shrink-0 text-muted-foreground" />
                </ItemActions>
              </Item>
            </>
          ) : null}
        </PageRows>

        {auth === "user-oauth" ? (
          <div className="mt-3 p-3">
            {dynamicClient ? (
              <p className="text-muted-foreground text-sm">
                {personal
                  ? i18n.t(
                      "OpenBot registers its redirect URI itself. There is nothing to add at the vendor.",
                    )
                  : i18n.t(
                      "The deployment registers its redirect URI itself. There is nothing to add at the vendor.",
                    )}
              </p>
            ) : (
              <p className="text-muted-foreground text-sm">
                {i18n.t(
                  "Add this to the client's authorised redirect URIs at the vendor, exactly as written. One wrong character fails there, with an error that doesn't mention OpenBot.",
                )}
              </p>
            )}
            {!plugins.data?.redirectUri ? (
              <p className="mt-3 text-destructive text-sm" role="alert">
                {t(
                  "{{deployment}} has no public URL, so {{who}} finish connecting. Set OPENBOT_PUBLIC_URL.",
                  {
                    deployment: atStart(t(paths.deploymentName)),
                    who: personal ? t("you can't") : t("nobody can"),
                  },
                )}
              </p>
            ) : dynamicClient ? null : (
              /* Selectable and monospaced: it is copied by hand into somebody else's console. */
              <code className="mt-3 block select-all break-all rounded bg-muted px-2 py-1 font-mono text-xs">
                {plugins.data.redirectUri}
              </code>
            )}
          </div>
        ) : null}
      </PageSection>
    ) : null;

  if (embedded) {
    return (
      <>
        {switchSection}
        {connectionSection}
        {toolsSection}
        {setupDialogs}
        {removeDialog}
      </>
    );
  }

  return (
    <SettingsPage
      backButton={{ label: t(paths.pluginsLabel), linkProps: paths.plugins() }}
      title={title}
    >
      {/*
       * THE SAME HEADER THE APP'S OWN PAGE DRAWS (#378). `SettingsPage` keeps the title for the screen
       * reader, so this page used to open on a set of rows with nothing on screen naming the app.
       */}
      <AppPageHeader
        description={t(
          freeAppSummary(
            entry?.key ?? server?.id ?? "",
            entry?.summary ?? server?.summary ?? "",
          ),
        )}
        mark={
          <VendorMark
            id={entry?.key ?? server?.id ?? ""}
            logo={server?.logo}
            name={title}
            surface="light"
          />
        }
        name={title}
      />
      {error && !disconnectingSelf ? (
        <p className="break-words text-destructive text-sm" role="alert">
          {error}
        </p>
      ) : null}

      {disconnected ? (
        <p className="text-sm" role="status">
          {t("Disconnected here.")}{" "}
          {disconnected.manageAccessUrl ? (
            <>
              {t(
                "To remove access in {{app}} too, open the app's own access page.",
                { app: entry?.vendor ?? title },
              )}{" "}
              <a
                className="underline underline-offset-2"
                href={disconnected.manageAccessUrl}
                rel="noreferrer"
                target="_blank"
              >
                {t("Open {{app}} access page", {
                  app: entry?.vendor ?? title,
                })}
              </a>
              .
            </>
          ) : null}
        </p>
      ) : null}

      {switchSection}

      {/*
       * People asking for this app: to switch it on, give it to a Bot, or connect its shared
       * account. Only when somebody is; the section draws nothing otherwise. Requests name who
       * asked — connections still name nobody.
       */}
      <AccessRequestsSection app={key} />

      <AccountModeDialog
        names={botNames}
        onOpenChange={(open) => !open && setModeTarget(null)}
        open={modeTarget !== null}
        serverId={key}
        target={modeTarget ?? "shared"}
        title={title}
      />

      {connectionSection}

      {toolsSection}

      {/*
       * Only when there is something to say. An empty section here would teach a reader to scroll past
       * a heading that is usually blank, which is the opposite of the point.
       *
       * Its own section rather than rows inside Tools, because these are not tools: they are not
       * listed by the vendor, there is no page to open for one, and putting them in the same list
       * would make the count above it wrong.
       */}
      {!personal && server && server.withdrawn.length > 0 ? (
        <PageSection
          description={t(
            "This vendor no longer lists these. No agent sees them, and none can call them. The access is still saved, and comes back if the vendor lists the tool again. To remove it, use the agent's own page.",
          )}
          title={t("Given but no longer listed")}
        >
          <PageRows>
            {server.withdrawn.map((held, index) => (
              <React.Fragment key={held.ref}>
                <Item size="sm">
                  <ItemContent>
                    <ItemTitle className="font-mono text-xs">
                      {held.name}
                    </ItemTitle>
                    <ItemDescription>
                      {server.toolsRefreshedAt
                        ? t("Not listed by {{title}} as of the last refresh.", {
                            title,
                          })
                        : t("Not listed by {{title}}.", { title })}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <span className="text-muted-foreground text-xs">
                      {grantSummary(held.grantedTo.length, bots.length)}
                    </span>
                  </ItemActions>
                </Item>
                {index !== server.withdrawn.length - 1 && <Separator />}
              </React.Fragment>
            ))}
          </PageRows>
        </PageSection>
      ) : null}

      {setupDialogs}
      {removeDialog}

      {/*
       * Who first, then what: the decision arrives as "set this Bot up", not as a list of tools
       * looking for an owner. Both groups get a select-all; the amber heading and the footer's
       * "N of which change things" are what keep a bulk write grant a read decision, not a blind one.
       */}
      {server ? (
        <Dialog
          onOpenChange={(open) => setDialog(open ? dialog : null)}
          open={dialog === "grant"}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t("Grant tools")}</DialogTitle>
              <DialogDescription>
                {t(
                  "Each grant is its own row in {{audit}}. Tools that change things are still checked against the boundaries on every call.",
                  { audit: t(paths.auditLabel) },
                )}
              </DialogDescription>
            </DialogHeader>
            <DialogBody className="mt-4 space-y-5">
              {/*
               * Each set of tickboxes is a group named by its own heading, so a screen reader
               * reaching a bare tool name is told which list it is in. "Changes things" is the whole
               * warning on those, and it is a heading a sighted reader cannot miss and a listener
               * would otherwise never hear.
               *
               * A `fieldset` because that is what a group of tickboxes is, named by the heading
               * already on screen rather than by a `legend` duplicating it. `min-w-0` undoes the
               * one thing a fieldset brings that a div did not: a min-content floor that a long
               * tool name would push the dialog out to.
               */}
              <fieldset aria-labelledby="grant-to-heading" className="min-w-0">
                <p className="mb-2 font-medium text-sm" id="grant-to-heading">
                  {t("To")}
                </p>
                <div className="space-y-2">
                  {bots.map((bot) => (
                    <div className="flex items-center gap-2" key={bot.id}>
                      <Checkbox
                        checked={selectedBots.has(bot.id)}
                        id={`grant-bot-${bot.id}`}
                        onCheckedChange={() =>
                          setSelectedBots((previous) =>
                            toggled(previous, bot.id),
                          )
                        }
                      />
                      <label
                        className="text-sm"
                        htmlFor={`grant-bot-${bot.id}`}
                      >
                        {bot.name}
                      </label>
                    </div>
                  ))}
                </div>
              </fieldset>
              <div className="max-h-64 space-y-5 overflow-y-auto">
                {reads.length > 0 ? (
                  <fieldset
                    aria-labelledby="grant-reads-heading"
                    className="min-w-0"
                  >
                    <div className="mb-1 flex items-center justify-between">
                      <p
                        className="font-medium text-sm"
                        id="grant-reads-heading"
                      >
                        {t("Reads")}
                      </p>
                      <Button
                        onClick={() =>
                          setSelectedRefs((previous) => {
                            const next = new Set(previous);
                            for (const tool of reads) next.add(tool.ref);
                            return next;
                          })
                        }
                        size="sm"
                        type="button"
                        variant="ghost"
                      >
                        {t("Select all")}
                      </Button>
                    </div>
                    <div className="space-y-2">
                      {reads.map((tool) => (
                        <div className="flex items-center gap-2" key={tool.ref}>
                          <Checkbox
                            checked={selectedRefs.has(tool.ref)}
                            id={`grant-tool-${tool.ref}`}
                            onCheckedChange={() =>
                              setSelectedRefs((previous) =>
                                toggled(previous, tool.ref),
                              )
                            }
                          />
                          <label
                            className="font-mono text-xs"
                            htmlFor={`grant-tool-${tool.ref}`}
                          >
                            {tool.name}
                          </label>
                        </div>
                      ))}
                    </div>
                  </fieldset>
                ) : null}
                {writes.length > 0 ? (
                  <fieldset
                    aria-labelledby="grant-writes-heading"
                    className="min-w-0"
                  >
                    <div className="mb-1 flex items-center justify-between">
                      <p
                        className="font-medium text-amber-600 text-sm dark:text-amber-500"
                        id="grant-writes-heading"
                      >
                        {t("Changes things")}
                      </p>
                      <Button
                        onClick={() =>
                          setSelectedRefs((previous) => {
                            const next = new Set(previous);
                            for (const tool of writes) next.add(tool.ref);
                            return next;
                          })
                        }
                        size="sm"
                        type="button"
                        variant="ghost"
                      >
                        {t("Select all")}
                      </Button>
                    </div>
                    <div className="space-y-2">
                      {writes.map((tool) => (
                        <div className="flex items-center gap-2" key={tool.ref}>
                          <Checkbox
                            checked={selectedRefs.has(tool.ref)}
                            id={`grant-tool-${tool.ref}`}
                            onCheckedChange={() =>
                              setSelectedRefs((previous) =>
                                toggled(previous, tool.ref),
                              )
                            }
                          />
                          <label
                            className="font-mono text-xs"
                            htmlFor={`grant-tool-${tool.ref}`}
                          >
                            {tool.name}
                          </label>
                        </div>
                      ))}
                    </div>
                  </fieldset>
                ) : null}
              </div>
            </DialogBody>
            <DialogFooter className="mt-4 items-center">
              {/* What is about to happen, in one sentence, before it does. */}
              {selectedRefs.size > 0 && chosenNames.length > 0 ? (
                <p className="flex-1 text-muted-foreground text-xs">
                  {`${t(
                    selectedRefs.size === 1
                      ? "Grant {{count}} tool to {{names}}."
                      : "Grant {{count}} tools to {{names}}.",
                    { count: selectedRefs.size, names: chosenNames.join(", ") },
                  )}${
                    chosenWrites > 0
                      ? ` ${t(
                          chosenWrites === 1
                            ? "{{count}} changes things."
                            : "{{count}} change things.",
                          { count: chosenWrites },
                        )}`
                      : ""
                  }`}
                </p>
              ) : null}
              <Button onClick={() => setDialog(null)} size="sm" variant="ghost">
                {t("Cancel")}
              </Button>
              <Button
                disabled={
                  granting !== null ||
                  selectedBots.size === 0 ||
                  selectedRefs.size === 0
                }
                onClick={() => void grantSelected()}
                size="sm"
              >
                {/* The one in flight, not the ones finished: a count that starts at zero of twelve reads as nothing happening. */}
                {granting
                  ? t("Granting {{current}} of {{total}}…", {
                      current: Math.min(granting.done + 1, granting.total),
                      total: granting.total,
                    })
                  : t("Grant")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </SettingsPage>
  );
}
