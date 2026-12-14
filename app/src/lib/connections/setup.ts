import type { CatalogueItem } from "@/lib/plugins/queries";

/**
 * WHAT STILL HAS TO BE TYPED before an app can connect, and who can type it.
 *
 * The same app used to be drawn three ways: the Connections list said "Conectar" for an app whose
 * OAuth client nobody had pasted in yet, the app's own page said "Configurar", and the admin's
 * Plugins list said "Conectar" again — while a key app said "Ativar no Admin" in one place and fell
 * on "Conta compartilhada" in another. One app, one answer, computed here and read by every list
 * and every page.
 *
 * The server states the same fact when a press is refused (`oauth_client_missing` with
 * `canConfigure`, see `server/src/plugins/route-groups/connections.ts`); this is that rule read
 * before the press, from what the page already holds.
 */
export type SetupNeed = "oauth-client" | "credential" | "none";

/** The fields of a catalogue entry this rule needs, so a screen can pass a narrower object. */
export type SetupCandidate = {
  /**
   * The catalogue's own kinds, plus the ones only a live server row carries (`brokered`,
   * `person-entra`): the rule answers "none" for anything it does not know, which is right for an
   * app whose setup it cannot describe.
   */
  auth: CatalogueItem["auth"] | "brokered" | "person-entra" | undefined;
  /** Set for a vendor that registers its own OAuth client (RFC 7591). */
  oneStep?: boolean;
};

/**
 * `credential` is a key app: the vendor takes a token somebody pastes, not a sign-in. `oauth-client`
 * is a vendor that answers as whoever is asking and needs this deployment to introduce itself first.
 * An app that registers its own client needs nothing.
 */
export function setupNeedOf(
  entry: SetupCandidate | undefined,
  hasCredential: boolean,
): SetupNeed {
  if (!entry) return "none";
  if (entry.auth === "deployment-bearer") {
    return hasCredential ? "none" : "credential";
  }
  if (entry.auth === "user-oauth") {
    return entry.oneStep === true || hasCredential ? "none" : "oauth-client";
  }
  return "none";
}

/** What a row's right-hand side is: a state, a setup the reader can finish, or a request to make. */
export type SetupVerdict = "connected" | "configure" | "ask-admin" | "press";

/**
 * The one verdict for a row or a page.
 *
 * `canConfigure` is the server's own rule — an administrator in the team edition, the one person in
 * the personal one — never a guess from a screen's own role check.
 */
export function setupVerdict(input: {
  connected: boolean;
  need: SetupNeed;
  canConfigure: boolean;
}): SetupVerdict {
  if (input.connected) return "connected";
  if (input.need === "none") return "press";
  return input.canConfigure ? "configure" : "ask-admin";
}

/**
 * Whether an app's page draws a Connect at all: its row exists, or the server says this person may
 * have the row added by pressing Connect (#373).
 *
 * The second half is the whole point. An app nobody has added used to be drawn as "Not available
 * yet. An admin has to turn this on first." to the person who needed it, with no control that could
 * ever change it. The server's `selfEnable` is that answer — an app that registers its own OAuth
 * client, so the row carries no secret of anybody's — and reading it here rather than re-deriving
 * the rule keeps this page and the route that adds the row in step. Absent (an older server) keeps
 * the old answer, `false`.
 */
export function appIsConnectable(input: {
  added: boolean;
  selfEnable?: boolean;
}): boolean {
  return input.added || input.selfEnable === true;
}

/**
 * Where "Configurar" leads. A key app in the team edition is set up on the admin's own page, which
 * is the only screen with the token field; everything else is finished on the app's page, where the
 * OAuth client dialog and — in the personal edition — the token field both live.
 */
export function setupDestination(
  need: SetupNeed,
  edition: "team" | "personal",
): "admin" | "app" {
  return need === "credential" && edition === "team" ? "admin" : "app";
}

/**
 * WHY AN APP CANNOT BE CONNECTED HERE, in the reader's own words (#373 review).
 *
 * THE SENTENCES NAME THE APP AND SAY WHAT HAPPENS, and nothing else. The catalogue's own vocabulary —
 * an OAuth client, a credential, an administrator turning a switch on — described how this deployment
 * is built, not what the person in front of the screen can do. Three cases, each with the app's name,
 * so a person reading two tabs never has to guess which app a sentence is about.
 *
 *   needs-client  A vendor that needs this deployment to introduce itself first (GitHub, Gmail and
 *                 the others that do not register their own client). An administrator can finish that
 *                 on the app's own page, so the page offers the link; a member can only wait, and the
 *                 sentence says so without a word about clients.
 *   needs-key     The vendor takes a token the person pastes. The field is right there.
 *   blocked       Nothing on this page helps: the app has no account here to connect. Saying more
 *                 would invent a next step.
 */
export type ConnectingCase = "needs-client" | "needs-key" | "blocked";

/** Which of the three cases this app is in, from what the page already knows. */
export function connectingCase(input: {
  /** The app's row exists, or this person may have it added by pressing Connect. */
  connectable: boolean;
  /** The missing half is this deployment's OAuth client. */
  needsClient: boolean;
  /** The missing half is a key somebody types. */
  needsKey: boolean;
}): ConnectingCase | null {
  if (input.connectable) return null;
  if (input.needsClient) return "needs-client";
  if (input.needsKey) return "needs-key";
  return "blocked";
}

/**
 * The one press a catalogue row offers, in the order the states resolve (#382).
 *
 * WHY THIS IS A FUNCTION NOW. The row's control used to be an inline chain of ten conditions, and the
 * same app could come out with different words depending on which condition happened to catch it
 * first — the app's own page read `selfEnable` and offered Connect while the list asked an
 * administrator (N2), and an app already added drew its Connect without the plus its neighbour had
 * (N6). One ordered list of cases, testable without a DOM, is the fix for both.
 *
 * THE ORDER IS THE RULE:
 *  1. `connected` — a state, not a press.
 *  2. `configure` — a client or key this reader can type. It is their next step whether or not the app
 *     is on yet, so it comes before anything about adding.
 *  3. `connect` — the server says this press may add the app (`selfEnable`), or the app is already on
 *     and registers its own client: the press runs the consent from here.
 *  4. `ask` / `activate-in-admin` — an app that cannot be added from this row: a member asks an
 *     administrator, an administrator goes to Admin.
 *  5. `open` — everything else finishes on the app's own page: a free app to activate, an app with a
 *     client to type, an app already on.
 */
export type CataloguePress =
  | "connected"
  | "configure"
  | "connect"
  | "ask"
  | "activate-in-admin"
  | "open";

export function cataloguePress(input: {
  connected: boolean;
  added: boolean;
  /** This reader may finish the missing half themselves. */
  canConfigure: boolean;
  /** The missing half is an OAuth client this deployment has to register. */
  needsClient: boolean;
  /** The missing half is a key this deployment holds, typed by an administrator. */
  needsKey?: boolean;
  /** The vendor registers its own client, so a press may add the app. */
  dynamicClient: boolean;
  /** The app needs no account at all (a free app or a built-in). */
  noAuth?: boolean;
  /** The server says this reader may add the app by pressing Connect. */
  selfEnable: boolean;
}): CataloguePress {
  if (input.connected) return "connected";
  /*
   * A CLIENT OR A KEY IS THE SAME KIND OF NEXT STEP for the reader who can type it: Configure, which
   * adds the app and opens the page that owns the field.
   */
  if ((input.needsClient || input.needsKey) && input.canConfigure)
    return "configure";
  /*
   * THE PRESS THAT MAY ADD THE APP (#373). The server answers for the app that registers its own
   * client, and both roles take it: the consent happens at the vendor, and the row is made on the
   * way. This is the case the report found — the list asked an administrator where the page offered
   * Connect.
   */
  if (input.selfEnable) return "connect";
  if (input.added && input.dynamicClient) return "connect";
  /*
   * AN APP THAT CANNOT BE ADDED FROM THIS ROW. A member has to ask; an administrator is sent to
   * Admin when there is nobody else to ask. A free app is neither: it is activated on its own page,
   * so it falls through to `open`.
   */
  if (!input.added && !input.noAuth) {
    if (!input.canConfigure) return "ask";
    if (!input.dynamicClient && !input.needsClient && !input.needsKey)
      return "activate-in-admin";
  }
  return "open";
}
