import { OFFER_CHECK_IN_TOOL } from "./check-in-offer";
import { CURRENT_TIME_TOOL } from "./clock";
import { SHOW_APP_ACCESS_TOOL } from "./connect-prompt";
import { READ_ATTACHMENT_TOOL } from "./read-attachment";
import { RESEARCH_ROLE_LABELS, researchRoleOfTool } from "./research";
import { SUBAGENT_TOOL } from "./subagent";
import { lowerFirst, nameInWords } from "./tool-name-words";
import { SEARCH_TOOLS } from "./tool-search";

/**
 * A tool call, named the way the person watching would name it.
 *
 * The model is offered `mcp__notes__search_notes`, because a tool name has to be unique across every
 * server a Bot holds and has to survive two vendors both calling something `search`. None of that is
 * the reader's problem, and putting it on screen tells them how the thing is built rather than what
 * their Bot just did.
 *
 * ANY OTHER NAME IS PUT IN WORDS TOO, never drawn as it came. A line is drawn the moment a call
 * starts, before its arguments and before the app's own renderer for it may have loaded, so its name
 * is all there is to say. FOUND LIVE: a Bot first called `web_search`, a name it was never offered,
 * and its line read "web_search" until the real search joined it. A component the app draws
 * (`showBarChart`) reads "Show bar chart" while its renderer is not there yet, and a name with no
 * words in it reads as a tool being used.
 */
export type ToolName = {
  /** What was done, for the line itself. */
  label: string;
  /** Which server it was done against, muted beside the label. Absent for anything not MCP. */
  detail?: string;
  /**
   * The app's own name, where the call names a connector we know: "Gmail", "Google Agenda". Absent
   * for a tool that names no app, which then reads by its action alone.
   */
  connector?: string;
};

export function readToolName(name: string, running = false): ToolName {
  const own = ownToolLabel(name, running);
  if (own) return { label: own };
  const parts = name.split("__");
  if (parts.length < 3 || parts[0] !== "mcp") {
    const branded = brandedTool(name);
    if (branded) return branded;
    return {
      label:
        wordsOf(name).length > 0
          ? humanise(name)
          : running
            ? "Using a tool"
            : "Used a tool",
    };
  }

  const [, rawServer, ...rest] = parts;
  /*
   * OpenBot's own Routines app also carries a goal's tools for a conversation. They are the tools a
   * goal's run holds, so they read in its words, "Created a goal", and not "Create goal" beside
   * "routines".
   */
  if (rawServer === ROUTINES_APP) {
    const goal = ownToolLabel(rest.join("__"), running);
    if (goal) return { label: goal };
  }
  return appToolName(rawServer ?? "", rest.join("__"));
}

/** The key of OpenBot's own Routines app (`ALWAYS_ON_APP` on the server). */
const ROUTINES_APP = "routines";

/**
 * One app's tool, from its server key and the tool's own name: what `readToolName` reads out of an
 * `mcp__server__tool` name, and what an approval is asked about as `server/tool`.
 */
export function appToolName(server: string, tool: string): ToolName {
  const broker = brokeredApp(server);
  /*
   * Research is named for what it did, not for who did it. `web_search_exa` would read "Web search
   * exa", which tells the person which vendor this deployment buys search from and nothing about
   * their answer. Which provider is granted is an administrator's fact, on the Bot's access page.
   */
  const role = researchRoleOfTool(server, tool);
  if (role) return { label: RESEARCH_ROLE_LABELS[role] };
  /*
   * A BROKERED APP IS NAMED ONCE, AS THE APP, BESIDE THE ACTION. Composio publishes
   * `<APP>_<VERB>_<NOUN>`, so its app leads every action and reads as a vendor's prefix
   * ("Airtable list bases"); Arcade has already dropped its toolkit from the name. Either way the
   * action starts at the verb and the app is said once, in its own name.
   */
  if (broker) {
    const appWords = wordsOf(broker);
    const toolWords = wordsOf(tool);
    const leads = appWords.every((word, index) => toolWords[index] === word);
    const action = leads ? toolWords.slice(appWords.length) : toolWords;
    return {
      label: nameInWords(
        action.length > 0 ? humanise(action.join(" ")) : humanise(tool),
      ),
      detail: connectorName(server),
    };
  }
  /*
   * A vendor that leads its own tool names with its name (`notion-fetch`) is named once, as the
   * app, beside the action, the way a brokered app is: "Fetch" on Notion, not "Notion fetch notion".
   */
  const serverLead = wordsOf(server);
  const toolLead = wordsOf(tool);
  if (
    toolLead.length > serverLead.length &&
    serverLead.every((word, index) => toolLead[index] === word)
  )
    return {
      label: nameInWords(humanise(toolLead.slice(serverLead.length).join(" "))),
      detail: connectorName(server),
    };
  const label = humanise(tool);

  /*
   * The server is dropped when the action already names it as the thing acted upon. Vendors name a
   * tool after the thing it acts on, so `mcp__notes__search_notes` would otherwise read "Search
   * notes notes" and `mcp__routines__create_routine` "Create routine routines", both of which look
   * like a bug rather than a label. A server key can itself be more than one word — `google-drive`,
   * `google_drive` — so it is split into words the same way `humanise` splits the tool name, each
   * singularised, and looked for as a contiguous run inside the label's words. Whole words in an
   * unbroken sequence, never a substring test: that is what let "Create routine routines" through in
   * the first place.
   *
   * `humanise` always puts the verb first, and that leading word is excluded from the search:
   * `mcp__posts__post_message` singularises its server to "post", which is also the tool's own verb,
   * so without this exclusion "Post message" would lose its "posts" attribution over a coincidence
   * with the verb rather than a naming of the server. Same shape for `mcp__lists__list_files`
   * against "List". Only the words after the verb describe what the action was taken on, so only
   * those are eligible to match the server.
   *
   * This does not, and cannot, catch every collision: `mcp__news__get_new_items` singularises "news"
   * to "new", which genuinely is the second word of "Get new items", so the server is still dropped
   * there. English plural heuristics cannot tell that "new" apart from the "new" in "news" — that is
   * a known limit of this rule, not a bug to chase with a word list.
   */
  const labelWords = label.toLowerCase().split(" ").map(singular);
  const wordsActedOn = labelWords.slice(1);
  const serverWords = wordsOf(server).map(singular);
  const named = containsPhrase(wordsActedOn, serverWords);
  const said = nameInWords(label);
  return named ? { label: said } : { label: said, detail: server };
}

/**
 * The app's own name for every connector whose words do not make it: `googlecalendar` is not
 * "Googlecalendar", and `google-calendar` is "Google Agenda" in Portuguese, not a capitalised id.
 *
 * ONE MAP FOR THE WHOLE APP: the conversation's steps, Audit and an approval all read from here, so
 * a brand is spelled once. A key is written the way `wordsOf` splits it (`google calendar`), so
 * `google-calendar`, `google_calendar` and `googleCalendar` all find the same entry. Values are the
 * names the product uses, in English; the interface translates them, so a deployment in Portuguese
 * reads "Google Agenda" without the shared code carrying one language's copy.
 */
const CONNECTOR_BRANDS: Record<string, string> = {
  "google calendar": "Google Calendar",
  googlecalendar: "Google Calendar",
  "google drive": "Google Drive",
  googledrive: "Google Drive",
  "google docs": "Google Docs",
  googledocs: "Google Docs",
  "google sheets": "Google Sheets",
  googlesheets: "Google Sheets",
  gmail: "Gmail",
  notion: "Notion",
  slack: "Slack",
  github: "GitHub",
  gitlab: "GitLab",
  linear: "Linear",
  jira: "Jira",
  asana: "Asana",
  trello: "Trello",
  clickup: "ClickUp",
  miro: "Miro",
  figma: "Figma",
  airtable: "Airtable",
  coda: "Coda",
  dropbox: "Dropbox",
  hubspot: "HubSpot",
  salesforce: "Salesforce",
  stripe: "Stripe",
  shopify: "Shopify",
  discord: "Discord",
  telegram: "Telegram",
  whatsapp: "WhatsApp",
  outlook: "Outlook",
  "microsoft teams": "Microsoft Teams",
  microsoftteams: "Microsoft Teams",
};

/** The known connector's brand, or undefined for a server nobody has named. */
function knownBrand(server: string): string | undefined {
  return CONNECTOR_BRANDS[wordsOf(brokeredApp(server) ?? server).join(" ")];
}

/**
 * A tool named `<connector>_<action>` by an external agent, read as the app's brand and the action:
 * `gmail_fetch_emails` is "Fetch emails" with "Gmail" beside it, not "Gmail fetch emails" as one
 * run-together label. Null when the leading words name no connector we know, so the caller keeps the
 * humanised name it had.
 */
function brandedTool(tool: string): ToolName | null {
  const words = wordsOf(tool);
  const prefixes = Object.entries(CONNECTOR_BRANDS)
    .map(([key, brand]) => ({ words: key.split(" "), brand }))
    .sort((a, b) => b.words.length - a.words.length);
  for (const { words: prefix, brand } of prefixes) {
    if (prefix.length >= words.length) continue;
    if (!prefix.every((word, index) => words[index] === word)) continue;
    return {
      label: humanise(words.slice(prefix.length).join(" ")),
      connector: brand,
    };
  }
  return null;
}

/**
 * The connector a server key names, the way a person would say it: "google-drive" as "Google
 * Drive", and a broker's "composio-airtable" or "arcade-Gmail" as the app alone.
 */
export function connectorName(server: string): string {
  const known = knownBrand(server);
  if (known) return known;
  return wordsOf(brokeredApp(server) ?? server)
    .map((word) => word[0]?.toUpperCase() + word.slice(1))
    .join(" ");
}

/**
 * What an approval asks to do and where, as its card says it: "Waiting for your approval: {action}
 * on {place}", and "{Bot} wants to {action}" over the place on a list.
 *
 * An app's tool is asked about as `<app>/<tool>` on the app itself (`toolRef` and `scope` in
 * server/src/plugins/plugin-store/calls.ts), so it read "requests/get request on requests": the app's
 * key twice and the tool's raw name. It is named the way the conversation names the same call, the
 * action in words and the app by its name, so the card reads "get request on Requests". Every other
 * action keeps the words it had: a computer's on the site or folder it acts on, a command on the
 * computer it runs on.
 */
export function approvalWords(action: {
  toolRef: string;
  scope: string;
  /** What the action is aimed at, as the server resolved it. A folder's carries its name. */
  target?: unknown;
  /** Which of the person's accounts at the app, where they hold several: "from dana@work.example". */
  account?: string;
}): {
  action: string;
  place: string;
} {
  const { action: words, place } = approvalParts(action);
  return { action: words, place };
}

/**
 * What an approval waits on as one phrase, for a card's title and a task's waiting line: "send
 * email on Gmail", "click on example.com", and a file as its step and its Activity row name it,
 * "save a file todo.txt in share". A step on a whole folder is "in" it.
 */
export function approvalPhrase(action: {
  toolRef: string;
  scope: string;
  target?: unknown;
  /** Which of the person's accounts at the app, where they hold several: "from dana@work.example". */
  account?: string;
}): string {
  const { action: words, place, joiner } = approvalParts(action);
  return joiner ? `${words} ${joiner} ${place}` : `${words} ${place}`;
}

/**
 * An approval's action and app as separate, translatable parts: "Send email" on "Gmail", "Run a
 * command" on "Computer". The card draws the app's own mark beside the action, so keeping the two
 * apart is what lets the name and the logo come from the same answer as the conversation's step.
 *
 * WHY A TABLE. `appToolName` already turns a tool name into words, but the approval is the one place
 * where a bare verb is not enough: "Send email" is a sentence a person approves, and the catalogues
 * of common apps spell the same action in their own vocabulary. The table fixes those; anything not
 * in it keeps the app tool's own words. An app whose tool has no readable words at all falls back to
 * "Action on {app}", never to the raw identifier.
 */
const APPROVAL_ACTIONS: Record<string, string> = {
  "gmail/send_email": "Send email",
  "gmail/send_message": "Send message",
  "gmail/create_draft": "Create draft",
  "google_calendar/create_event": "Create event",
  "google_drive/create_file": "Create file",
  // The demo vertical's one approved write; without a line here it read "Register followup".
  "revenda/register_followup": "Record a follow-up",
  "host/run_command": "Run a command",
  "computer/run_command": "Run a command",
};

/** The app and the action an approval names, with the app's mark id when it has one. */
export function approvalName(action: {
  toolRef: string;
  scope: string;
  target?: unknown;
  account?: string;
}): { action: string; app?: string; appKey?: string; title: string } {
  const ref = approvalRef(action.toolRef);
  const slash = ref.indexOf("/");
  const app = slash > 0 ? ref.slice(0, slash) : "";
  if (slash > 0 && app !== "host" && app !== "computer") {
    const tool = ref.slice(slash + 1);
    /*
     * THE APP IS THE PREFIX, NOT THE SCOPE. A brokered call is `mcp/gmail/GMAIL_SEND_EMAIL` with
     * the account it acts on as its scope (`marina@…`), so requiring `app === scope` threw a Gmail
     * approval back to the raw tool name: "GMAIL SEND EMAIL on marina@…". The prefix is the app
     * the card can name and mark; the scope stays the place the action is aimed at.
     */
    const key = approvalActionKey(app, tool);
    const { label } = appToolName(app, tool);
    const actionLabel = APPROVAL_ACTIONS[key] ?? label;
    const appLabel = connectorName(app);
    return {
      action: actionLabel,
      app: appLabel,
      appKey: brokeredApp(app) ?? app,
      title: `${actionLabel} · ${appLabel}`,
    };
  }
  if (ref === "computer_run_command" || ref === "host/run_command") {
    return {
      action: "Run a command",
      app: "Computer",
      title: "Run a command · Computer",
    };
  }
  const phrase = approvalPhrase(action);
  const title = phrase.charAt(0).toUpperCase() + phrase.slice(1);
  return { action: title, title };
}

/** `GMAIL_SEND_EMAIL` under `composio-gmail` is the same key as `sendEmail` under `gmail`. */
function approvalActionKey(app: string, tool: string): string {
  const appWords = wordsOf(brokeredApp(app) ?? app);
  const toolWords = wordsOf(tool);
  const leads =
    appWords.length > 0 &&
    appWords.every((word, index) => toolWords[index] === word);
  const action = toolWords.slice(leads ? appWords.length : 0);
  return `${(brokeredApp(app) ?? app).toLowerCase().replace(/[\s_]+/g, "_")}/${action.join("_")}`;
}

/**
 * The tool ref an approval names, with the retired `mcp/` namespace removed.
 *
 * Approvals written before the app-id refactor carry `mcp/gmail/GMAIL_SEND_EMAIL`, and newer ones
 * still reach the client from an older worker. The rest of this file speaks `<app>/<tool>`, so the
 * prefix is taken off once here instead of every caller knowing both spellings. The `mcp__app__tool`
 * shape is the same namespace with MCP's double underscores.
 */
function approvalRef(toolRef: string): string {
  if (toolRef.startsWith("mcp__"))
    return toolRef.split("__").slice(1).join("/");
  return toolRef.replace(/^mcp\//, "");
}

export function approvalParts(action: {
  toolRef: string;
  scope: string;
  target?: unknown;
  account?: string;
}): { action: string; place: string; joiner: "on" | "in" | "" } {
  const ref = approvalRef(action.toolRef);
  const slash = ref.indexOf("/");
  const app = slash > 0 ? ref.slice(0, slash) : "";
  if (slash > 0 && app !== "host" && app !== "computer") {
    const { label } = appToolName(app, ref.slice(slash + 1));
    const words = lowerFirst(label);
    return {
      action: action.account ? `${words} from ${action.account}` : words,
      place: connectorName(app),
      joiner: "on",
    };
  }
  /*
   * A browser action on the site it acts on, with the control it presses when the page named one:
   * "click the link “Python” on en.wikipedia.org". Activity said "Approve computer_click".
   */
  const browser = browserAction(action.toolRef, action.target);
  if (browser) return { action: browser, place: action.scope, joiner: "on" };
  /*
   * A computer's or a folder's own action in the words its step and its Activity row use. The card
   * said "write file on todo.txt in share" above a step that read "Save a file todo.txt in share".
   */
  const own = ownToolAttempt(ref.replace(/^host\//, "host_"));
  const words = own
    ? lowerFirst(own)
    : lowerFirst(humanise(ref.replace(/^computer_|^host\//, "")));
  /*
   * A folder on the person's computer by the name Settings > Computer shows. Its scope is the id
   * OpenBot gave the grant, which kept a rule saved from the card on that grant, and read on the
   * card as "write file on host-grant-15407-1794112361547002000".
   */
  if (action.toolRef.startsWith("host/")) {
    const file = folderFile(action.target);
    const folder = folderName(action.target);
    // "save a file todo.txt in share"; a command or a listing is in the folder itself.
    if (file)
      return {
        action: words,
        place: inFolder(file, folder) ?? file,
        joiner: "",
      };
    if (folder) return { action: words, place: folder, joiner: "in" };
  }
  // A file on the Bot's own computer by its path, as its step names it, not the folder it is in.
  const path = computerFile(action.target);
  if (path) return { action: words, place: path, joiner: "" };
  return { action: words, place: action.scope, joiner: "on" };
}

/** Handles the model cites and the run carries, which name nothing a person could check. */
const INTERNAL_ARGS = new Set(["ref", "snapshotId", "toolCallId", "signal"]);

/**
 * The words each app uses for its own arguments, where the raw key is not one a person reads.
 *
 * A send is the card this matters most for: `recipient_email` is "To", `subject` is "Subject" and
 * `body` is "Message"; a shell command's `cwd` is "Folder". The table is keyed by the same
 * app/action pair as {@link approvalName}, so a broker's spelling and a vendor's spelling share one
 * row. Everything not named here keeps the humanised key it already had.
 */
const APPROVAL_FIELDS: Record<string, Record<string, string>> = {
  "gmail/send_email": {
    recipient_email: "To",
    recipient: "To",
    to: "To",
    cc: "Cc",
    bcc: "Bcc",
    subject: "Subject",
    body: "Message",
    html_body: "Message",
  },
  "gmail/send_message": {
    recipient_email: "To",
    recipient: "To",
    to: "To",
    cc: "Cc",
    bcc: "Bcc",
    subject: "Subject",
    body: "Message",
    html_body: "Message",
  },
  "host/run_command": { command: "Command", cwd: "Folder" },
  "computer/run_command": { command: "Command", cwd: "Folder" },
};

/** The same labels where the meaning is the same whatever app the argument belongs to. */
const COMMON_APPROVAL_FIELDS: Record<string, string> = {
  recipient_email: "To",
  recipient: "To",
  recipients: "To",
  to: "To",
  cc: "Cc",
  bcc: "Bcc",
  subject: "Subject",
  body: "Message",
  message: "Message",
  command: "Command",
  cwd: "Folder",
};

/** The friendly label for one argument of one app's action, or undefined for the humanised key. */
function approvalFieldLabel(
  action: { toolRef: string; scope: string },
  key: string,
): string | undefined {
  const ref = approvalRef(action.toolRef);
  const scope = approvalRef(action.scope);
  const slash = ref.indexOf("/");
  const app = slash > 0 ? ref.slice(0, slash) : "";
  if (app && app === scope) {
    const specific =
      APPROVAL_FIELDS[approvalActionKey(app, ref.slice(slash + 1))]?.[key];
    if (specific) return specific;
  }
  return COMMON_APPROVAL_FIELDS[key];
}

/**
 * What an approval would send, as labelled lines for its card: "Text: hello", "To: sam@example.test".
 * The card showed the arguments as JSON, and a click read `{ "ref": "f3e43", "snapshotId": 4 }`, two
 * handles to a page snapshot nobody can see. Those are left out, so a click has nothing to add to its
 * title and shows no lines at all. Everything else stays whole: nobody allows what they were not shown.
 *
 * When the action is known, its app's own words replace raw argument keys: an email's recipient is
 * "To" rather than "Recipient email". Without an action the common labels still apply, so existing
 * callers keep their cards and only the keys nobody has named keep the humanised spelling.
 */
/**
 * Escapes Unicode bidirectional/invisible control characters and non-printable ASCII controls
 * (other than newline) so approval cards never render hidden or visually reordered payloads (#815).
 */
function escapeApprovalControls(text: string): string {
  let out = "";
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === "\r") {
      out += "\\r";
    } else if (ch === "\t") {
      out += "\\t";
    } else if ((code < 0x20 && ch !== "\n") || code === 0x7f) {
      out += `\\x${code.toString(16).padStart(2, "0")}`;
    } else if (
      code === 0x061c ||
      (code >= 0x200b && code <= 0x200f) ||
      (code >= 0x2060 && code <= 0x2064) ||
      code === 0xfeff ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    ) {
      out += `\\u${code.toString(16).padStart(4, "0")}`;
    } else {
      out += ch;
    }
  }
  return out;
}

export function approvalDetails(
  args: unknown,
  action?: { toolRef: string; scope: string },
): { label: string; value: string }[] {
  if (!args || typeof args !== "object" || Array.isArray(args)) return [];
  return Object.entries(args).flatMap(([key, value]) => {
    if (internalArg(key) || value === undefined || value === null) return [];
    const text = escapeApprovalControls(readableValue(value));
    if (!text) return [];
    const label =
      (action
        ? approvalFieldLabel(action, key)
        : COMMON_APPROVAL_FIELDS[key]) ??
      (() => {
        const words = keyWords(key);
        return words ? upperFirst(words) : key;
      })();
    return [{ label, value: text }];
  });
}

/** Argument words a person reads in capitals. */
const ACRONYMS: Record<string, string> = { url: "URL", id: "ID" };

function internalArg(key: string): boolean {
  return INTERNAL_ARGS.has(key) || key.startsWith("__");
}

/** An argument's name in words, initialisms in capitals: `sheetId` as "sheet ID". */
function keyWords(key: string): string {
  return wordsOf(key)
    .map((word) => ACRONYMS[word] ?? word)
    .join(" ");
}

function upperFirst(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * The parts of a value that say something a structured message carries for its shape, not its
 * words: a Slack block's `type`, a rich-text run's `style`.
 */
const STRUCTURE_KEYS = new Set(["type", "style", "emoji", "verbatim"]);

/**
 * A value as a person reads it, never as JSON. FOUND IN THE PARITY RUNS (PX-36): a Slack message's
 * `blocks` reached the card as raw JSON. Text is kept wherever it sits in the structure, a list of
 * words reads as a list, and a yes or no as one; the structure itself is left out. Any app, any shape.
 */
export function readableValue(value: unknown, depth = 0): string {
  if (value === undefined || value === null || depth > 6) return "";
  if (typeof value === "string") return value === CUT ? "" : value;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) {
    if (value.length > 0 && value.every(operationOf))
      return operationLines(value, depth).join("\n");
    const flat = value.every(
      (entry) => typeof entry !== "object" || entry === null,
    );
    return value
      .map((entry) => readableValue(entry, depth + 1))
      .filter(Boolean)
      .join(flat ? ", " : "\n");
  }
  if (typeof value === "object") {
    if (!carriesWords(value, undefined, depth))
      return settingLines(value as Record<string, unknown>, depth).join("\n");
    return Object.entries(value)
      .filter(([key]) => !STRUCTURE_KEYS.has(key) && !internalArg(key))
      .map(([, entry]) => readableValue(entry, depth + 1))
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

/*
 * SETTINGS READ BY THEIR NAMES. FOUND IN THE PARITY RUNS (PX-22, PX-28): a Google Docs edit card read
 * "pageBreakBefore,spaceAbove …" and a Google Sheets one a column of bare numbers. Those arguments
 * hold no words for a person: they are a list of edits (`{ updateTextStyle: { fields: "fontSize" } }`)
 * or a structure of settings (a rule's ranges, condition and format), and the numbers, flags and
 * codes in them, cut short for the card besides, mean nothing without the names they sit under. So
 * a structure that carries no words is read by its names, "Start row index 9", "Format (text format,
 * background color)", and a list of edits as one line per kind of edit with what it changes,
 * "Update text style: font size (8 times)". A structure that carries words (a Slack message's
 * blocks) still reads as its words. Any app, any shape: nothing here names an app.
 */

/** What the server shows in place of a value too deep to put on a card (`approvalPreview`). */
const CUT = "…";

/**
 * Whether a structure carries words a person wrote: a phrase anywhere in it, or a single word under
 * a name for text (`text: "Thanks"`). An id, a code, a list of field names or a number is not words.
 */
function carriesWords(
  value: unknown,
  key: string | undefined,
  depth: number,
): boolean {
  if (depth > 6) return false;
  if (typeof value === "string")
    return (
      /\s/.test(value.trim()) ||
      (key !== undefined &&
        value !== CUT &&
        wordsOf(key).some(
          (word) => MESSAGE_WORDS.has(word) || TITLE_WORDS.has(word),
        ))
    );
  if (Array.isArray(value))
    return value.some((entry) => carriesWords(entry, key, depth + 1));
  if (value && typeof value === "object")
    return Object.entries(value).some(
      ([name, entry]) =>
        !STRUCTURE_KEYS.has(name) &&
        !internalArg(name) &&
        carriesWords(entry, name, depth + 1),
    );
  return false;
}

/** Whether a value holds anything the card can show, rather than only what was cut from it. */
function known(value: unknown, depth = 0): boolean {
  if (value === undefined || value === null || depth > 6) return false;
  if (typeof value === "string") return value !== CUT && value !== "";
  if (Array.isArray(value))
    return value.some((entry) => known(entry, depth + 1));
  if (typeof value === "object")
    return Object.entries(value).some(
      ([key, entry]) => !internalArg(key) && known(entry, depth + 1),
    );
  return true;
}

/** An app's code as words, `CUSTOM_FORMULA` as "custom formula"; anything else as it is. */
function codeWords(text: string): string {
  return /^[A-Z][A-Z\d]*(?:_[A-Z\d]+)+$/.test(text)
    ? wordsOf(text).join(" ")
    : text;
}

/** Whether an argument names which fields an edit changes: Google's `fields`, a REST `updateMask`. */
function namesFields(key: string): boolean {
  return wordsOf(key).some((word) => word === "fields" || word === "mask");
}

/**
 * A list of field names as words: "pageBreakBefore,spaceAbove" as "page break before, space above",
 * and "userEnteredFormat(backgroundColor,textFormat.bold)" as "background color, bold". Kept as it
 * is when it isn't such a list.
 */
function fieldNames(text: string): string {
  let flat = text.replace(/\s+/g, "");
  for (let pass = 0; pass < 4 && flat.includes("("); pass++)
    flat = flat.replace(/[\w.]+\(([^()]*)\)/g, "$1");
  if (!/^[A-Za-z*][\w.*]*(?:,[A-Za-z*][\w.*]*)*$/.test(flat)) return text;
  const names = flat
    .split(",")
    .map((path) => path.split(".").pop() ?? "")
    .map((leaf) => (leaf === "*" ? "everything" : wordsOf(leaf).join(" ")))
    .filter(Boolean);
  return [...new Set(names)].join(", ");
}

/** One setting: its name in words and what it is set to, if the card was given that. */
type Setting = { label: string; detail: string; nested: boolean };

function settingOf(
  key: string,
  value: unknown,
  depth: number,
  keepUnknown: boolean,
): Setting | undefined {
  if (internalArg(key) || value === undefined || value === null) return;
  // A structure's kind, "type: CUSTOM_FORMULA", is said as the kind alone: "custom formula".
  if (key === "type")
    return typeof value === "string" && known(value)
      ? { label: codeWords(value), detail: "", nested: false }
      : undefined;
  if (STRUCTURE_KEYS.has(key)) return;
  const label = keyWords(key);
  if (!known(value) && !keepUnknown) return;
  // Cut, or a group of values all cut ("background color" with its red, green and blue cut): its
  // name says what it sets.
  const leaves =
    typeof value !== "object" ||
    Object.values(value).every(
      (entry) => typeof entry !== "object" || entry === null,
    );
  if (depth > 6 || (leaves && !known(value)))
    return { label, detail: "", nested: false };
  if (typeof value === "string")
    return {
      label,
      detail: namesFields(key)
        ? fieldNames(value)
        : /\s/.test(value.trim())
          ? `“${value.trim()}”`
          : codeWords(value),
      nested: false,
    };
  if (typeof value === "boolean")
    return { label, detail: value ? "yes" : "no", nested: false };
  if (typeof value === "number")
    return { label, detail: String(value), nested: false };
  return {
    label,
    detail: settingsPhrase(value, depth, keepUnknown),
    nested: true,
  };
}

function phraseOf(setting: Setting | undefined): string {
  if (!setting) return "";
  if (!setting.detail) return setting.label;
  if (!setting.label) return setting.detail;
  return setting.nested
    ? `${setting.label} (${setting.detail})`
    : `${setting.label} ${setting.detail}`;
}

/** A structure's settings as one phrase: "sheet ID 0, start row index 9, end row index 24". */
function settingsPhrase(
  value: unknown,
  depth: number,
  keepUnknown: boolean,
): string {
  if (depth > 6) return "";
  if (Array.isArray(value))
    return value
      .map((entry) => settingsPhrase(entry, depth + 1, keepUnknown))
      .filter(Boolean)
      .join("; ");
  if (value && typeof value === "object")
    return Object.entries(value)
      .map(([key, entry]) =>
        phraseOf(settingOf(key, entry, depth + 1, keepUnknown)),
      )
      .filter(Boolean)
      .join(", ");
  if (!known(value)) return "";
  if (typeof value === "string") return codeWords(value);
  if (typeof value === "boolean") return value ? "yes" : "no";
  return String(value);
}

/** A structure of settings as one line per setting: "Ranges: sheet ID 0, start row index 9". */
function settingLines(value: Record<string, unknown>, depth: number): string[] {
  return Object.entries(value).flatMap(([key, entry]) => {
    const setting = settingOf(key, entry, depth + 1, true);
    if (!setting) return [];
    const label = upperFirst(setting.label);
    return [setting.detail ? `${label}: ${setting.detail}` : label];
  });
}

/**
 * An entry of a list of edits, as its name and what it carries: `{ updateTextStyle: {…} }`. Google
 * Docs, Sheets and Slides take their edits this way, and so do other apps' batch calls. The name is
 * an action of more than one word, so a structure such as `{ text: { content } }` is not taken for one.
 */
function operationOf(
  entry: unknown,
): [string, Record<string, unknown>] | undefined {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return;
  const keys = Object.keys(entry);
  if (keys.length !== 1) return;
  const name = keys[0] ?? "";
  const body = (entry as Record<string, unknown>)[name];
  if (
    wordsOf(name).length < 2 ||
    !body ||
    typeof body !== "object" ||
    Array.isArray(body)
  )
    return;
  return [name, body as Record<string, unknown>];
}

/**
 * A list of edits, one line per kind of edit and what it changes: the fields it names where it names
 * them, its settings otherwise. The same edit made in several places is one line with a count.
 */
function operationLines(value: unknown[], depth: number): string[] {
  const counted = new Map<string, number>();
  for (const entry of value) {
    const operation = operationOf(entry);
    if (!operation) continue;
    const [name, body] = operation;
    const fields = Object.entries(body).find(
      ([key, field]) => namesFields(key) && typeof field === "string",
    );
    const detail =
      typeof fields?.[1] === "string"
        ? fieldNames(fields[1])
        : settingsPhrase(body, depth + 2, false);
    const line = detail ? `${humanise(name)}: ${detail}` : humanise(name);
    counted.set(line, (counted.get(line) ?? 0) + 1);
  }
  return [...counted].map(([line, times]) =>
    times > 1 ? `${line} (${times} times)` : line,
  );
}

/** Argument words that name where an action goes: a person, a channel, a page, a folder. */
const WHERE_WORDS = new Set([
  "to",
  "cc",
  "bcc",
  "recipient",
  "recipients",
  "attendee",
  "attendees",
  "invitee",
  "invitees",
  "guest",
  "guests",
  "channel",
  "conversation",
  "chat",
  "thread",
  "user",
  "users",
  "email",
  "emails",
  "parent",
  "folder",
  "calendar",
  "spreadsheet",
  "sheet",
  "document",
  "doc",
  "database",
  "page",
  "repo",
  "repository",
  "project",
  "board",
  "list",
  "team",
  "workspace",
  "destination",
  "path",
]);
/** Argument words that name what an action writes: the message, the body, the page's text. */
const MESSAGE_WORDS = new Set([
  "text",
  "message",
  "body",
  "content",
  "markdown",
  "html",
  "comment",
  "blocks",
]);
/** Argument words that name what an action is about: a subject line, a title. */
const TITLE_WORDS = new Set(["subject", "title", "summary", "name"]);

/**
 * What an action does, as its approval card says it: where it goes (the recipients, the channel,
 * the page), what it is called (its subject or title), the words it writes, and anything else it
 * carries, each as a person reads it. Read from the names of its arguments, as any app names them,
 * so it holds for an app nobody has seen before. A card showed none of this for an email or a Slack
 * post, and raw JSON for a message update (PX-36, PX-44 in the parity runs).
 */
export function actionSummary(args: unknown): {
  where: { label: string; value: string }[];
  title: { label: string; value: string }[];
  message: string | undefined;
  rest: { label: string; value: string }[];
} {
  const where: { label: string; value: string }[] = [];
  const title: { label: string; value: string }[] = [];
  const rest: { label: string; value: string }[] = [];
  const messages: string[] = [];
  if (!args || typeof args !== "object" || Array.isArray(args))
    return { where, title, message: undefined, rest };
  for (const [key, value] of Object.entries(args)) {
    const [line] = approvalDetails({ [key]: value });
    if (!line) continue;
    const words = wordsOf(key);
    if (words.some((word) => MESSAGE_WORDS.has(word)))
      messages.push(plainText(line.value));
    else if (words.some((word) => WHERE_WORDS.has(word))) where.push(line);
    else if (words.some((word) => TITLE_WORDS.has(word))) title.push(line);
    else rest.push(line);
  }
  return {
    where,
    title,
    message: messages.filter(Boolean).join("\n\n") || undefined,
    rest,
  };
}

/** An HTML body as its words, so a card shows the letter rather than its markup. */
function plainText(text: string): string {
  if (!/<\/?[a-z][^>]*>/i.test(text)) return text;
  return text
    .replace(/<(br|\/p|\/div|\/li|\/h\d)\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * A saved approval rule's title, in the words its approval card used for the action it covers:
 * "Click", "Send email on Gmail", "Any action on Gmail". The list titled each rule by its tool id
 * ("computer_click", "mcp/gmail/*"). `place` is true when the title already names where the rule
 * applies, so the line under it need not say "on composio-gmail" again. A pattern a person typed
 * that matches several actions some other way is kept as they wrote it.
 */
export function ruleTitle(rule: { toolRef: string; scope: string }): {
  title: string;
  place: boolean;
} {
  const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
  if (rule.toolRef === "*") return { title: "Any action", place: false };
  if (rule.toolRef === "host/*")
    return { title: "Any action in your folders", place: false };
  const ref = rule.toolRef.replace(/^mcp\//, "");
  const slash = ref.indexOf("/");
  if (slash > 0 && !ref.startsWith("host/")) {
    const app = ref.slice(0, slash);
    const tool = ref.slice(slash + 1);
    if (app.includes("*")) return { title: rule.toolRef, place: false };
    const named = rule.scope === "*" || rule.scope === app;
    if (tool === "*")
      return { title: `Any action on ${connectorName(app)}`, place: named };
    if (tool.includes("*")) return { title: rule.toolRef, place: false };
    const { action, place } = approvalWords({ toolRef: ref, scope: app });
    return { title: `${upper(action)} on ${place}`, place: named };
  }
  if (ref.includes("*")) return { title: rule.toolRef, place: false };
  return {
    title: upper(approvalWords({ toolRef: ref, scope: rule.scope }).action),
    place: false,
  };
}

/** What a browser action asks to do, said as its step says it. */
const BROWSER_ACTIONS: Record<string, string> = {
  computer_navigate: "open a page",
  computer_click: "click",
  computer_type: "fill in a field",
  computer_key: "press a key",
  computer_scroll: "scroll the page",
};

/** A page control's role in the words a person uses for it. */
const CONTROL_WORDS: Record<string, string> = {
  link: "link",
  button: "button",
  checkbox: "checkbox",
  radio: "option",
  option: "option",
  tab: "tab",
  menuitem: "menu item",
  switch: "switch",
  textbox: "field",
  searchbox: "search field",
  combobox: "list",
};

/**
 * A browser action in words, naming the control it presses from the label the server resolved
 * (`target.element`), never the ref and snapshot the model cited. Undefined for any other action.
 */
function browserAction(toolRef: string, target: unknown): string | undefined {
  const base = BROWSER_ACTIONS[toolRef];
  if (!base) return undefined;
  const element =
    target && typeof target === "object"
      ? (target as { element?: { role?: unknown; name?: unknown } }).element
      : undefined;
  const name =
    typeof element?.name === "string"
      ? element.name.replace(/\s+/g, " ").trim()
      : "";
  const role =
    typeof element?.role === "string" ? CONTROL_WORDS[element.role] : undefined;
  if (toolRef === "computer_click") {
    if (name) return `click ${role ? `the ${role} ` : ""}“${clipName(name)}”`;
    return role ? `click ${/^[aeiou]/.test(role) ? "an" : "a"} ${role}` : base;
  }
  if (toolRef === "computer_type" && name) return `fill in “${clipName(name)}”`;
  return base;
}

/** A control's label, short enough for a title. */
function clipName(name: string): string {
  const chars = Array.from(name);
  return chars.length > 60 ? `${chars.slice(0, 59).join("")}…` : name;
}

/** The path a file action on the Bot's own computer names (`target.filePath`), or undefined. */
function computerFile(target: unknown): string | undefined {
  if (!target || typeof target !== "object") return undefined;
  const { filePath } = target as { filePath?: unknown };
  return typeof filePath === "string" && filePath.trim() ? filePath : undefined;
}

/**
 * A file and the folder on the person's computer it is in, said the same way on the approval card,
 * on the step and in Activity: "todo.txt in share". A step on the whole folder (a listing, a
 * command) is "in share". Undefined when neither is known.
 */
export function inFolder(
  file: string | undefined,
  folder: string | undefined,
): string | undefined {
  if (file && folder) return `${file} in ${folder}`;
  if (folder) return `in ${folder}`;
  return file || undefined;
}

/** The file a folder action's target names, or undefined for the folder itself. */
function folderFile(target: unknown): string | undefined {
  if (!target || typeof target !== "object") return undefined;
  const { relativePath } = target as { relativePath?: unknown };
  return typeof relativePath === "string" &&
    relativePath.trim() &&
    relativePath !== "."
    ? relativePath
    : undefined;
}

/** The name of the folder a folder action's target names, or undefined. */
function folderName(target: unknown): string | undefined {
  if (!target || typeof target !== "object") return undefined;
  const { displayName } = target as { displayName?: unknown };
  return typeof displayName === "string" && displayName.trim()
    ? displayName
    : undefined;
}

type OwnTool = {
  running: string;
  done: string;
  /**
   * What was asked for, for a step that was blocked: "Save a file", not "Saved a file". A blocked
   * step did not happen, so its line says what was tried. Without it the line keeps `done`.
   */
  attempted?: string;
  /** The argument naming what the step acted on, said beside its words: a file's path. */
  subject?: "path";
  /**
   * What it was given and what it answered were both written for the model (a tool search's query
   * and limit), so its step in a folded group says what it did and does not open.
   */
  answersTheModel?: true;
};

/** A goal's tools, under the names they are offered as. */
function goalTools(names: {
  create: string;
  list: string;
  update: string;
  report: string;
  run: string;
  pause: string;
  resume: string;
  complete: string;
}): Record<string, OwnTool> {
  return {
    [names.create]: { running: "Creating a goal", done: "Created a goal" },
    [names.list]: { running: "Checking goals", done: "Checked goals" },
    [names.update]: { running: "Updating a goal", done: "Updated a goal" },
    [names.report]: {
      running: "Recording progress",
      done: "Recorded progress",
    },
    [names.run]: { running: "Starting a goal", done: "Started a goal" },
    [names.pause]: { running: "Pausing a goal", done: "Paused a goal" },
    [names.resume]: { running: "Resuming a goal", done: "Resumed a goal" },
    [names.complete]: {
      running: "Marking a goal complete",
      done: "Marked a goal complete",
    },
  };
}

/**
 * The tools OpenBot itself offers a Bot, named in words somebody chose.
 *
 * These are not MCP names, so nothing above rewrites them, and the bare identifier is what a line
 * would otherwise say: "show_app_access", shimmering, while the Bot works out what an app is for the
 * person. Named twice, for the moment and for afterwards, because a line is drawn while it runs AND
 * left on screen once done.
 *
 * EVERY ONE OF THEM, including those the app draws a card for. A card is the usual picture, but the
 * same call is also a step inside a subtask, a line in a conversation opened where its card is not
 * registered, and a line in a run with no browser at all. `server/tests/built-in-tool-labels.test.ts`
 * reads every tool OpenBot registers and fails on one missing here.
 */
const OWN_TOOLS: Record<string, OwnTool> = {
  [SHOW_APP_ACCESS_TOOL]: {
    running: "Checking app access",
    done: "Checked app access",
    answersTheModel: true,
  },
  // The time now, which a Bot reads before judging what is due or new on a long run.
  [CURRENT_TIME_TOOL]: {
    running: "Checking the time",
    done: "Checked the time",
    answersTheModel: true,
  },
  [SEARCH_TOOLS]: {
    running: "Looking for a tool",
    done: "Looked for a tool",
    answersTheModel: true,
  },
  // Claude Code's own search over the tools a Claude Agent SDK Bot holds, the same step as the one
  // above (`TOOL_SEARCH` in agent-claude-sdk/src/adapter.py).
  ToolSearch: {
    running: "Looking for a tool",
    done: "Looked for a tool",
    answersTheModel: true,
  },

  // Bringing someone else in.
  ask_person: { running: "Asking you", done: "Asked you" },
  message_bot: { running: "Asking another Bot", done: "Asked another Bot" },
  [SUBAGENT_TOOL]: {
    running: "Working with a subagent",
    done: "Ran a subagent",
  },
  // A Bot asking the person to widen its approval mode for this conversation (#744).
  // A voice conversation handing what was said to the Bot behind it.
  ask_agent: { running: "Asking the Bot", done: "Asked the Bot" },

  // Skills: the ones it learned, and the ones a person writes with it.
  chat_load_skill: { running: "Using a skill", done: "Used a skill" },
  chat_read_skill_file: {
    running: "Reading a file from a skill",
    done: "Read a file from a skill",
  },
  list_skills: {
    running: "Checking existing skills",
    done: "Checked existing skills",
  },
  read_skill: { running: "Reading a skill", done: "Read a skill" },
  list_skill_tools: {
    running: "Checking available tools",
    done: "Checked available tools",
  },
  save_skill: { running: "Proposing a skill", done: "Proposed a skill" },

  // The board, the files shared in a conversation, and TurnoGit.
  board_list: {
    running: "Checking the board",
    done: "Checked the board",
    answersTheModel: true,
  },
  board_create: {
    running: "Creating a card",
    done: "Created a card",
    attempted: "Create a card",
  },
  board_update: {
    running: "Updating a card",
    done: "Updated a card",
    attempted: "Update a card",
  },
  board_archive: {
    running: "Archiving a card",
    done: "Archived a card",
    attempted: "Archive a card",
  },
  // A Live Page (#774): the agent draws it, edits one block at a time, and can schedule its refresh.
  // The collaborative board (#789): the document, its nodes and the deterministic layouts.
  board_read: {
    running: "Reading the board",
    done: "Read the board",
    answersTheModel: true,
  },
  board_add_nodes: {
    running: "Adding board nodes",
    done: "Added board nodes",
    attempted: "Add board nodes",
  },
  board_group: {
    running: "Grouping board nodes",
    done: "Grouped board nodes",
    attempted: "Group board nodes",
  },
  board_connect: {
    running: "Connecting board nodes",
    done: "Connected board nodes",
    attempted: "Connect board nodes",
  },
  board_update_nodes: {
    running: "Updating board nodes",
    done: "Updated board nodes",
    attempted: "Update board nodes",
  },
  board_arrange: {
    running: "Arranging the board",
    done: "Arranged the board",
    attempted: "Arrange the board",
  },
  // Projects (#353): the agent's own list, read, create and edit, with the same access checks.
  project_list: {
    running: "Checking projects",
    done: "Checked projects",
    answersTheModel: true,
  },
  project_get: {
    running: "Reading a project",
    done: "Read a project",
    answersTheModel: true,
  },
  project_create: {
    running: "Creating a project",
    done: "Created a project",
    attempted: "Create a project",
  },
  project_update: {
    running: "Updating a project",
    done: "Updated a project",
    attempted: "Update a project",
  },
  // Project pages (#774), the document the boards reuse.
  page_create: {
    running: "Creating a page",
    done: "Created a page",
    attempted: "Create a page",
  },
  page_read: {
    running: "Reading the page",
    done: "Read the page",
    answersTheModel: true,
  },
  page_update_blocks: {
    running: "Updating the page",
    done: "Updated the page",
    attempted: "Update the page",
  },
  page_schedule_refresh: {
    running: "Scheduling the page refresh",
    done: "Scheduled the page refresh",
    attempted: "Schedule the page refresh",
  },
  share_file: {
    running: "Sharing a file",
    done: "Shared a file",
    attempted: "Share a file",
    subject: "path",
  },
  request_full_access: {
    running: "Requesting full access for this conversation",
    done: "Requested full access for this conversation",
    attempted: "Request full access for this conversation",
  },
  // A page of a file attached to the conversation. Its text is the person's own file, already theirs.
  [READ_ATTACHMENT_TOOL]: {
    running: "Reading an attached file",
    done: "Read an attached file",
    answersTheModel: true,
  },
  github: {
    running: "Using GitHub",
    done: "Used GitHub",
    answersTheModel: true,
  },
  skills_propose: {
    running: "Proposing a skill",
    done: "Proposed a skill",
  },
  skills_list: {
    running: "Checking skills",
    done: "Checked skills",
    answersTheModel: true,
  },
  skills_read: {
    running: "Reading a skill",
    done: "Read a skill",
    answersTheModel: true,
  },
  request_secret: {
    running: "Requesting a secret",
    done: "Requested a secret",
  },
  // Reading back what was said earlier in a Space (#743).
  space_search: { running: "Searching the Space", done: "Searched the Space" },

  /*
   * Drawing a generated interface in the conversation. The runtime offers it, not an OpenBot
   * registration, so `built-in-tool-labels.test.ts` cannot find it; its words go here by hand.
   */
  render_ui: { running: "Drawing an interface", done: "Drew an interface" },
  read_ui_guide: {
    running: "Getting ready to draw",
    done: "Got ready to draw",
    answersTheModel: true,
  },

  // Making a Bot from a conversation.
  list_bots: {
    running: "Checking existing Bots",
    done: "Checked existing Bots",
  },
  read_bot: {
    running: "Reading a Bot's instructions",
    done: "Read a Bot's instructions",
  },
  list_bot_skills: {
    running: "Checking available skills",
    done: "Checked available skills",
  },
  save_bot: { running: "Proposing a new Bot", done: "Proposed a new Bot" },
  interrupt_agent: {
    running: "Stopping another Bot's task",
    done: "Stopped another Bot's task",
  },

  // The demo vertical: reading the leads and recording an approved follow-up.
  list_inactive_leads: {
    running: "Checking inactive leads",
    done: "Checked inactive leads",
    answersTheModel: true,
  },
  register_followup: {
    running: "Recording a follow-up",
    done: "Recorded a follow-up",
    attempted: "record a follow-up",
  },
  "revenda/list_inactive_leads": {
    running: "Checking inactive leads",
    done: "Checked inactive leads",
  },
  "revenda/register_followup": {
    running: "Recording a follow-up",
    done: "Recorded a follow-up",
    attempted: "record a follow-up",
  },

  // Its memory of you.
  search_conversations: {
    running: "Searching conversations",
    done: "Searched conversations",
  },
  recall_personal_memory: {
    running: "Checking its memory of you",
    done: "Checked its memory of you",
  },
  remember_personal_fact: {
    running: "Saving a memory",
    done: "Saved a memory",
  },
  save_observed_memory: {
    running: "Noting something about you",
    done: "Noted something about you",
  },
  form_memory: {
    running: "Noting something about you",
    done: "Noted something about you",
  },
  forget_personal_memory: {
    running: "Forgetting a memory",
    done: "Forgot a memory",
  },

  // Follow-ups, check-ins and next steps.
  schedule_follow_up: {
    running: "Scheduling a follow-up",
    done: "Scheduled a follow-up",
  },
  list_follow_ups: {
    running: "Checking follow-ups",
    done: "Checked follow-ups",
  },
  cancel_follow_up: {
    running: "Cancelling a follow-up",
    done: "Cancelled a follow-up",
  },
  [OFFER_CHECK_IN_TOOL]: {
    running: "Offering a check-in",
    done: "Offered a check-in",
  },
  suggest_next_step: {
    running: "Suggesting a next step",
    done: "Suggested a next step",
  },
  clear_next_step: {
    running: "Clearing a next step",
    done: "Cleared a next step",
  },
  // An unattended run telling an administrator that something in its environment is broken (#799).
  report_problem: {
    running: "Reporting a problem",
    done: "Reported a problem",
  },

  // Goals. The `*_responsibility` names are what a goal's tools were called before they said goal,
  // kept so the steps in a conversation recorded then still read as words.
  ...goalTools({
    create: "create_goal",
    list: "list_goals",
    update: "update_goal",
    report: "report_goal_progress",
    run: "run_goal",
    pause: "pause_goal",
    resume: "resume_goal",
    complete: "complete_goal",
  }),
  ...goalTools({
    create: "create_responsibility",
    list: "list_responsibilities",
    update: "update_responsibility",
    report: "report_responsibility_progress",
    run: "run_responsibility",
    pause: "pause_responsibility",
    resume: "resume_responsibility",
    complete: "complete_responsibility",
  }),

  // The browser. A folded group names these steps in the same words (`browser-activity.ts`).
  computer_navigate: { running: "Opening page", done: "Opened page" },
  computer_read: { running: "Reading page", done: "Read page" },
  computer_snapshot: { running: "Inspecting page", done: "Inspected page" },
  computer_click: { running: "Clicking on page", done: "Clicked on page" },
  computer_type: { running: "Filling in field", done: "Filled in field" },
  computer_key: { running: "Pressing key", done: "Pressed key" },
  computer_scroll: { running: "Scrolling page", done: "Scrolled page" },
  computer_screenshot: {
    running: "Taking a screenshot",
    done: "Took a screenshot",
  },

  // The Bot's computer, and folders on yours. The same action reads the same on either.
  computer_list_files: {
    running: "Listing files",
    done: "Listed files",
    attempted: "List files",
  },
  computer_read_file: {
    running: "Reading a file",
    done: "Read a file",
    attempted: "Read a file",
    subject: "path",
  },
  computer_write_file: {
    running: "Saving a file",
    done: "Saved a file",
    attempted: "Save a file",
    subject: "path",
  },
  computer_run_command: {
    running: "Running a command",
    done: "Ran a command",
    attempted: "Run a command",
  },
  computer_command_status: {
    running: "Checking a command",
    done: "Checked a command",
    attempted: "Check a command",
  },
  computer_stop_command: {
    running: "Stopping a command",
    done: "Stopped a command",
    attempted: "Stop a command",
  },
  host_list_folders: {
    running: "Checking your folders",
    done: "Checked your folders",
    attempted: "Check your folders",
  },
  host_list_files: {
    running: "Listing files",
    done: "Listed files",
    attempted: "List files",
  },
  host_read_file: {
    running: "Reading a file",
    done: "Read a file",
    attempted: "Read a file",
    subject: "path",
  },
  host_write_file: {
    running: "Saving a file",
    done: "Saved a file",
    attempted: "Save a file",
    subject: "path",
  },
  host_edit_file: {
    running: "Editing a file",
    done: "Edited a file",
    attempted: "Edit a file",
    subject: "path",
  },
  host_run_command: {
    running: "Running a command",
    done: "Ran a command",
    attempted: "Run a command",
  },
  host_command_status: {
    running: "Checking a command",
    done: "Checked a command",
    attempted: "Check a command",
  },
  host_command_stop: {
    running: "Stopping a command",
    done: "Stopped a command",
    attempted: "Stop a command",
  },

  // Asking the person, from the computer.
  computer_request_help: {
    running: "Asking you for help",
    done: "Asked you for help",
  },
  computer_request_secret: {
    running: "Waiting for you to fill in a field",
    done: "Asked you to fill in a field",
  },
  computer_request_sign_in: {
    running: "Waiting for you to sign in",
    done: "Asked you to sign in",
  },
  search_knowledge: {
    running: "Searching the knowledge base",
    done: "Searched the knowledge base",
  },
  report_refusal: {
    running: "Noting a declined request",
    done: "Noted a declined request",
  },

  // Office Documents (#359): Word, Excel and CSV in Turno.
  office_open: {
    running: "Opening the file",
    done: "Opened the file",
    answersTheModel: true,
  },
  office_export: {
    running: "Exporting the file",
    done: "Exported the file",
    answersTheModel: true,
  },
  doc_read: {
    running: "Reading the document",
    done: "Read the document",
    answersTheModel: true,
  },
  doc_edit: {
    running: "Editing the document",
    done: "Edited the document",
  },
  doc_comment: {
    running: "Commenting on the document",
    done: "Commented on the document",
  },
  sheet_read_range: {
    running: "Reading the cells",
    done: "Read the cells",
    answersTheModel: true,
  },
  sheet_write_range: {
    running: "Writing the cells",
    done: "Wrote the cells",
  },
  sheet_add_sheet: {
    running: "Adding a sheet",
    done: "Added a sheet",
  },
  sheet_rename_sheet: {
    running: "Renaming a sheet",
    done: "Renamed a sheet",
  },
  sheet_format: {
    running: "Formatting the cells",
    done: "Formatted the cells",
  },
  sheet_insert_rows: {
    running: "Inserting rows",
    done: "Inserted rows",
  },

  // External servers (#815): managed SSH hosts and their commands.
  servers_guide: {
    running: "Reading server setup guide",
    done: "Read server setup guide",
    answersTheModel: true,
  },
  servers_create_command: {
    running: "Creating a server connection command",
    done: "Created a server connection command",
  },
  servers_status: {
    running: "Checking server status",
    done: "Checked server status",
    answersTheModel: true,
  },
  servers_remove: {
    running: "Removing a server",
    done: "Removed a server",
    attempted: "Remove a server",
  },
  servers_run_ssh: {
    running: "Running a command on the server",
    done: "Ran a command on the server",
    attempted: "Run a command on the server",
  },
};

/** One of OpenBot's own tools in words, or null for any other name. */
export function ownToolLabel(name: string, running = false): string | null {
  const own = Object.hasOwn(OWN_TOOLS, name) ? OWN_TOOLS[name] : undefined;
  if (!own) return null;
  return running ? own.running : own.done;
}

/**
 * What one of OpenBot's own steps asked for, for a step that was blocked and so did not happen, or
 * null when it has no words of its own for that.
 */
export function ownToolAttempt(name: string): string | null {
  const own = Object.hasOwn(OWN_TOOLS, name) ? OWN_TOOLS[name] : undefined;
  return own?.attempted ?? null;
}

/**
 * What one of OpenBot's own steps acted on, read from its arguments (a JSON string while it streams,
 * or already parsed): the file a file step read or saved. Undefined for any other step, and for
 * arguments not yet complete.
 */
export function ownToolSubject(
  name: string,
  args: unknown,
): string | undefined {
  const own = Object.hasOwn(OWN_TOOLS, name) ? OWN_TOOLS[name] : undefined;
  if (!own?.subject) return undefined;
  let value = args;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  if (!value || typeof value !== "object") return undefined;
  const subject = (value as Record<string, unknown>)[own.subject];
  return typeof subject === "string" && subject.trim()
    ? subject.trim()
    : undefined;
}

/** Whether a step's arguments and answer were written for the model and are not shown to the person. */
export function answersTheModel(name: string): boolean {
  return (
    Object.hasOwn(OWN_TOOLS, name) && OWN_TOOLS[name]?.answersTheModel === true
  );
}

/**
 * The app behind a brokered server key, or null for a server this deployment dials itself.
 *
 * A brokered server is keyed `<broker>-<app>` — `composio-gmail`, `arcade-Gmail` — because the broker is how the
 * credential is held and two brokers could both offer Gmail. Neither of those is the reader's
 * business: they asked their Bot about their email, not about which company holds the grant. This
 * is the same argument the research relabelling above makes, and the answer is the same — which
 * broker a deployment buys through is an administrator's fact, on the Bot's access page.
 *
 * Only the prefix is removed, never the app. "Gmail" is what was acted upon and stays legible.
 */
function brokeredApp(server: string): string | null {
  for (const prefix of BROKER_PREFIXES) {
    if (!server.startsWith(prefix)) continue;
    const app = server.slice(prefix.length);
    return app.length > 0 ? app : null;
  }
  return null;
}

/** The brokers whose apps this deployment keys `<broker>-<app>`. See `server/src/plugins/access.ts`. */
const BROKER_PREFIXES = ["composio-", "arcade-"] as const;

/**
 * `routines` and `routine` are the same word for this purpose.
 *
 * A vendor names the server for the collection and the tool for the one item —
 * `mcp__routines__create_routine` — so the exact-substring test that stops "Search notes notes" lets
 * "Create routine routines" straight through, and it reads as a typo rather than as a label.
 *
 * Dropping one trailing `s` from each side before comparing is the whole of the difference between
 * those two cases. This is not a stemmer and must not grow into one: the only thing it has to catch
 * is one vendor writing the same noun twice, once plural and once not.
 */
function singular(word: string): string {
  return word.endsWith("s") ? word.slice(0, -1) : word;
}

/**
 * `search_notes` as "Search notes".
 *
 * Vendors write tool names in snake_case, camelCase or a mixture, and the only thing they agree on
 * is that the first word is a verb. Splitting on both and sentence-casing the result gets a phrase
 * that reads as an action without anybody maintaining a table of names.
 */
export function humanise(tool: string): string {
  const words = wordsOf(tool).join(" ");
  if (words.length === 0) return tool;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * `google-drive`, `google_drive` and `googleDrive` all split to the same `["google", "drive"]`.
 *
 * The same splitting `humanise` does for a tool name, pulled out so a server key can be broken into
 * words too rather than compared as one opaque token.
 */
function wordsOf(text: string): string[] {
  return text
    .replace(/[_-]+/g, " ")
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .trim()
    .toLowerCase()
    .split(" ")
    .filter((word) => word.length > 0);
}

/**
 * Whether `needle` occurs in `haystack` as a run of whole words, in order and unbroken.
 *
 * This is the whole-word alternative to a substring test: `["routine"]` must line up with a word
 * in `["create", "routine"]`, not merely appear inside one of its letters.
 */
function containsPhrase(haystack: string[], needle: string[]): boolean {
  if (needle.length === 0) return false;
  for (let start = 0; start + needle.length <= haystack.length; start++) {
    if (needle.every((word, offset) => haystack[start + offset] === word))
      return true;
  }
  return false;
}
