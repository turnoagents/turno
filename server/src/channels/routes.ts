import { withoutQuote } from "@openbot/shared/quote";
import { readFiring } from "@openbot/shared/routine-firing";
import { isStarterTourAgent } from "@openbot/shared/starter-tour";
import {
  and,
  asc,
  desc,
  eq,
  exists,
  inArray,
  isNull,
  lt,
  ne,
  or,
  sql,
} from "drizzle-orm";
import type { Context, MiddlewareHandler } from "hono";
import { Hono } from "hono";
import {
  AgentNotFoundError,
  type AgentProfileStore,
} from "../agents/profile-store";
import type { AgentActor, AgentProfile } from "../agents/profile-types";
import { type AuditStore, recordAuditEvent } from "../audit";
import type { AppVariables } from "../auth/guards";
import type { Database } from "../db/client";
import {
  agentProfiles,
  agents,
  botTasks,
  channelAgents,
  channelMemberships,
  channels,
  deliveryBindings,
  deliveryContacts,
  groupBotThreads,
  groupMessages,
  intelligenceChannelMappings,
  projectAgents,
  projectMembers,
  projects,
  routineRuns,
  routines,
  users,
} from "../db/schema";
import { workItems } from "../db/schema/work";
import { parsePageLimit } from "../paging";
import { registerRemoteSocket } from "../remote/sockets";
import { trustedRemoteDevice } from "../remote/surface";
import type { UserPreferencesStore } from "../user-preferences";
import {
  CHANNEL_ACTIVITY_TOPIC,
  type ChannelActivityEvent,
  type ChannelEventHub,
} from "./events";
import {
  createPersistentGoalGapStore,
  type PersistentGoalGapStore,
} from "./goal-gaps";
import type { Reactions } from "./reactions";
import { upgradeWebSocket } from "./socket";
import {
  firstPlainLine,
  MAX_TITLE_GRAPHEMES,
  oneLine,
  plainLine,
} from "./text";
import type { ThreadIdentity } from "./thread-identity";
import { type ChannelWork, channelWorkDto, isTurnId, workIn } from "./working";

export type AgentChannel = {
  id: string;
  name: string;
  goal?: string | null;
  /** `open` while it is being worked on, `done` once the person concluded it. */
  goalStatus?: "open" | "done";
  goalCompletedAt?: Date | null;
  /** The person who concluded it; null while open or if that person was deleted. */
  goalCompletedBy?: string | null;
  /** That person's name (or e-mail), for a screen that should not resolve an id itself. */
  goalCompletedByName?: string | null;
  agentIds: string[];
  threadId: string;
  active: boolean;
  /**
   * A run is going in this conversation now, as the channel read can prove (#706).
   *
   * The socket announcements carry a person's own run while a page is open; a page that opens after
   * the run started has missed them. In postgres mode the run's `running` row is the durable fact,
   * so the roster reports it here and a second device gets its Stop without waiting for a join.
   */
  busy?: boolean;
  /** The project this conversation is grouped under, or null. Grouping never changes membership. */
  projectId: string | null;
  /**
   * When something was last said here, or null for a conversation nobody has used.
   *
   * On the channel itself rather than only on the roster summary, because the conversation screen
   * needs it: a thread the history store does not know about is an empty NEW conversation when this
   * is null and a conversation whose history is unreachable when it is set, and those are different
   * things to put on the screen. See the note in `channel-chat.tsx`.
   */
  lastMessageAt: Date | null;
  /**
   * The Bot this is the main conversation of, or null for a subject, group or task conversation.
   * See `channels.mainAgentId` for why it is stored rather than derived.
   */
  mainAgentId: string | null;
};

/** A channel plus the last thing said in it, which is what a roster renders. */
/** A customer's conversation as the Clientes section and the window line read it. */
export type CustomerDelivery = {
  transport: "whatsapp" | "whatsapp_cloud" | "telegram";
  contactName: string;
  windowEndsAt: string | null;
};

const CUSTOMER_TRANSPORTS = new Set(["whatsapp", "whatsapp_cloud", "telegram"]);

/**
 * The customer view of one conversation, or null when its binding is not a customer transport. The Cloud API's
 * window is 24 hours from the customer's last message; the other transports have none.
 */
export function customerDelivery(
  transport: string,
  contact: { displayName: string | null; lastInboundAt: Date | null } | null,
): CustomerDelivery | null {
  if (!CUSTOMER_TRANSPORTS.has(transport)) return null;
  const type = transport as CustomerDelivery["transport"];
  return {
    transport: type,
    contactName: contact?.displayName ?? "",
    windowEndsAt:
      type === "whatsapp_cloud" && contact?.lastInboundAt
        ? new Date(
            contact.lastInboundAt.getTime() + 24 * 3600_000,
          ).toISOString()
        : null,
  };
}

export type ChannelSummary = AgentChannel & {
  /**
   * What the conversation is called, or null: the name its owner gave it, else the few words the
   * naming sweep wrote. Readers fall back to `opening`, then the channel's name.
   */
  summary: string | null;
  /** The person's first words here, plain, or null: the conversation's name until `summary`. */
  opening: string | null;
  lastMessage: string | null;
  lastMessageAgentId: string | null;
  createdAt: Date;
  /** Whether the caller pinned this channel. A pin is per-member, so this is the caller's, only. */
  pinned: boolean;
  /** When the caller last had this channel open, or null for never. The caller's, only. */
  lastReadAt: Date | null;
  /** Whether the caller started this conversation, which is who may rename it. See `rename`. */
  canRename: boolean;
  /**
   * Whether this is a task's own conversation (tasks/*), which holds one piece of work. Choosers of
   * "a conversation with this Bot", such as where its check-ins reach the person, leave these out.
   */
  task: boolean;
  /**
   * Set when a customer talks to the company through a company connection: who they are, and the end of the
   * Cloud API's 24-hour window (null on other transports). Absent on every conversation a person owns.
   */
  delivery?: CustomerDelivery;
  /**
   * When the person put this subject away, or null (`#98`, fatia 1). Its own list rather than a
   * silent drop, so an archived subject can be found again.
   */
  archivedAt?: Date | null;
  /**
   * The project this conversation belongs to, for the sidebar's short label (`#98`, Iris 15/11).
   *
   * `null` when it belongs to no project AND when its project was deleted — `channels.project_id` is
   * `on delete set null`, so the id is gone by then and this reads as no project rather than as an
   * orphan tag. `name` is never empty: a project with a blank name reads as no project.
   */
  project?: { id: string; name: string } | null;
};

/** What a client that ran an agent reports back about the message it just saw. */
export type ChannelActivity = {
  text: string;
  /** The agent that said it, or null when a person did. */
  agentId: string | null;
  at: Date;
};

/** One page of somebody's channels, newest activity first. */
export type ChannelPage = {
  channels: ChannelSummary[];
  /** Where the next page starts, or null at the end. */
  nextCursor: string | null;
};

export type ChannelQuery = {
  cursor?: string;
  limit?: number;
  /** Only the conversations grouped under this project, for the project's own roll-up. */
  projectId?: string;
};

/** One message a conversation search found, ready to open at its `messageId`. */
export type ChannelSearchResult = {
  kind: "direct" | "group";
  channelId: string;
  /** The name the roster shows: the person's title, the summary, or the Bots' names. */
  channelName: string;
  messageId: string;
  /** The thread a direct message belongs to; null for a group message. */
  threadId: string | null;
  agentId: string | null;
  role: "user" | "assistant";
  /** Up to about 200 characters, with the matched terms wrapped in `[[` and `]]`. */
  snippet: string;
  createdAt: Date;
};

export type ChannelSearchPage = {
  results: ChannelSearchResult[];
  nextCursor: string | null;
};

/** The most results one search may ask for; the sidebar asks for 20. */
export const MAX_CHANNEL_SEARCH = 50;

/**
 * How many channels one page holds.
 *
 * The sidebar asked for all of them on every render, one row per channel-agent pair, and nothing
 * removes a channel: somebody who talks to their Bot daily accumulates thousands, so a query that is
 * instant in a demo returns thousands of rows on every page load for every employee, and grows
 * monotonically. A page is what a sidebar can show anyway.
 */
const DEFAULT_CHANNEL_PAGE = 50;

/** The most a caller may ask for, so the endpoint cannot be talked back into reading everything. */
export const MAX_CHANNEL_PAGE = 200;

/**
 * Where a page stopped: every part of the sort, in sort order.
 *
 * `pinned` leads, because the ordering does: a keyset cursor has to name the whole sort key or the
 * next page is selected by a different rule than the page it follows, which serves some channels
 * twice and others never. `recency` and `id` are both here for the same reason — two channels can
 * share a timestamp.
 */
type ChannelCursor = { pinned: boolean; recency: string; id: string };

/** The shape the encoder writes: UTC, to the millisecond (older cursors) or the microsecond. */
const CURSOR_RECENCY = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;

export function encodeChannelCursor(cursor: ChannelCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

/**
 * A malformed cursor reads as the first page, which is the honest answer to a stale link.
 *
 * A cursor minted before `pinned` existed is malformed by this definition, and deliberately: it
 * describes a position in an ordering this query no longer has.
 *
 * `recency` has to be the timestamp the encoder writes, not merely a string: it is cast with
 * `::timestamptz` in the page query, so any other string used to reach PostgreSQL and answer 500.
 */
/** A search page's cursor is an offset: the result order is rank then time, and an offset is enough. */
export function encodeChannelSearchCursor(offset: number): string {
  return Buffer.from(String(offset), "utf8").toString("base64url");
}

export function decodeChannelSearchCursor(value: string | undefined): number {
  if (!value) return 0;
  try {
    const offset = Number(Buffer.from(value, "base64url").toString("utf8"));
    return Number.isInteger(offset) && offset >= 0 ? offset : 0;
  } catch {
    return 0;
  }
}

export function decodeChannelCursor(
  value: string | undefined,
): ChannelCursor | undefined {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(
      Buffer.from(value, "base64url").toString("utf8"),
    ) as ChannelCursor;
    return typeof parsed?.id === "string" &&
      typeof parsed?.recency === "string" &&
      CURSOR_RECENCY.test(parsed.recency) &&
      !Number.isNaN(Date.parse(parsed.recency)) &&
      typeof parsed?.pinned === "boolean"
      ? parsed
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The roster's sort key, as SQL, in the order it sorts.
 *
 * Every part descends, which is what lets the cursor be one row comparison rather than a nest of
 * ORs: a pin is 1 and no pin is 0, so `desc` puts pinned channels first, and both remaining parts
 * already wanted `desc`. Starting a conversation counts as activity — a channel somebody just made
 * has nothing said in it yet and is the one they are about to type in, so ordering on the message
 * alone would bury it under every channel that has one.
 *
 * The browser repeats the recency half when the socket patches a row, and lifts pinned rows at
 * render; both must agree with this, or the list reorders itself on the next event. See `byRecency`
 * in use-channel-events.ts and `pinnedFirst` in app-sidebar.tsx. A routine's question about which
 * conversation to post in lists them in this order too (routines/store.ts), so the person reads its
 * options in the order the sidebar shows them. Any query using it must join `channelMemberships`.
 */
const PINNED_RANK = sql`case when ${channelMemberships.pinnedAt} is not null then 1 else 0 end`;
const RECENCY = sql`coalesce(${channels.lastMessageAt}, ${channels.createdAt})`;
export const ROSTER_ORDER = [
  sql`${PINNED_RANK} desc`,
  sql`${RECENCY} desc`,
  desc(channels.id),
];

/** The transaction `create` and `direct` share, as the driver hands it to a callback. */
type ChannelTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export type ChannelStore = {
  /**
   * A new conversation. On `transaction` when one is given, so a record that names the conversation
   * (a task's, tasks/runner.ts) commits with it or not at all: the conversation is never visible
   * without the record that says what it is for.
   */
  create(
    actor: AgentActor,
    agentIds: string[],
    transaction?: ChannelTransaction,
    projectId?: string | null,
    /** The name the person gave it, written with the row (`#98`, fatia 2). */
    title?: string | null,
    /** An execution conversation (#327): created archived, so the sidebar never lists it. */
    execution?: boolean,
  ): Promise<AgentChannel>;
  /**
   * The one conversation this person has with this Bot alone, made if they have not had one yet.
   *
   * FOUND BEFORE IT IS MADE, because the callers that want it are called more than once for the
   * same pair. A hop delivered to a Bot is retried when the delivery fails, and creating here would
   * leave a fresh empty conversation behind for every attempt: the person would open the roster to
   * five Knowledge channels, four of them empty, and no way to tell which one holds the answer.
   *
   * The one it finds is the one the person already talks to that Bot in, which is also where they
   * would look for the answer. Never a task's own conversation: that one holds one piece of work,
   * and is often the newest, so ordering alone would pick it.
   */
  direct(actor: AgentActor, agentId: string): Promise<AgentChannel>;
  /** The main conversation's execution cards (#327), newest first. */
  mainRuns(
    actor: AgentActor,
    agentId: string,
    options?: { before?: string; limit?: number },
  ): Promise<{
    runs: {
      id: string;
      kind: "routine" | "task";
      title: string;
      status: "running" | "done" | "failed" | "skipped" | "needs_you";
      summary: string | null;
      error: string | null;
      waiting: Record<string, unknown> | null;
      startedAt: string;
      finishedAt: string | null;
      executionChannelId: string;
      source: "schedule" | "schedule_late" | "run_now" | "trigger" | "task";
    }[];
    nextBefore: string | null;
  }>;
  get(actor: AgentActor, channelId: string): Promise<AgentChannel | null>;
  setGoal(
    actor: AgentActor,
    channelId: string,
    goal: string | null,
  ): Promise<void>;
  /** The goal and its state in one write; concluding records who and when. */
  setGoalState(
    actor: AgentActor,
    channelId: string,
    goal: string | null,
    status: "open" | "done",
  ): Promise<{
    goal: string | null;
    goalStatus: "open" | "done";
    goalCompletedAt: Date | null;
    goalCompletedBy: string | null;
  }>;
  list(actor: AgentActor, query?: ChannelQuery): Promise<ChannelPage>;
  /**
   * Messages whose words match `query`, in the conversations this person can see: their own direct
   * threads and the group conversations they belong to. Never another person's thread and never a
   * deleted channel. See {@link ChannelSearchResult}.
   */
  search(
    actor: AgentActor,
    query: string,
    options?: { cursor?: string; limit?: number },
  ): Promise<ChannelSearchPage>;
  /**
   * A Bot's main conversation plus its subjects, one page (`#98`, fatia 1).
   *
   * `main` is the conversation the Bot lives in, created on the first ask. `subjects` are the
   * conversations whose only agent it is and which are not the main, newest first with pinned ones
   * ahead; `archived` asks for the ones the person put away instead. Every row is the caller's own.
   */
  subjects(
    actor: AgentActor,
    agentId: string,
    query?: { cursor?: string; limit?: number; archived?: boolean },
  ): Promise<{
    main: AgentChannel;
    subjects: ChannelSummary[];
    nextCursor: string | null;
  }>;
  /**
   * How many subjects this Bot has for this person, without creating the main (`#98`, fatia 1).
   */
  countSubjects(actor: AgentActor, agentId: string): Promise<number>;
  /**
   * Group this conversation under a project, or take it out with null.
   *
   * Only the person who started it may move it: being the project's owner or an administrator does
   * not give somebody else's conversation a new home. Throws ChannelNotFoundError for a non-member
   * and ChannelMoveForbiddenError for a member who did not start it.
   */
  setProject(
    actor: AgentActor,
    channelId: string,
    projectId: string | null,
  ): Promise<AgentChannel>;
  /**
   * Add one or more agents to an existing space (#743).
   *
   * Only the person who started the space may change its agents (same rule as `rename`). Refuses
   * main 1:1 conversations and messaging/customer channels. Idempotent for agents already present.
   */
  addAgents(
    actor: AgentActor,
    channelId: string,
    agentIds: string[],
  ): Promise<AgentChannel>;
  /**
   * Remove an agent from an existing space (#743).
   *
   * Same authorization and restrictions as `addAgents`, and refuses removing the last agent.
   */
  removeAgent(
    actor: AgentActor,
    channelId: string,
    agentId: string,
  ): Promise<AgentChannel>;
  /** Pin or unpin the caller's own membership. Throws ChannelNotFoundError for a non-member. */
  setPinned(
    actor: AgentActor,
    channelId: string,
    pinned: boolean,
  ): Promise<void>;
  /** Stamp the caller's own membership as read now. Throws ChannelNotFoundError for a non-member. */
  markRead(actor: AgentActor, channelId: string): Promise<void>;
  /**
   * Stamp every conversation this person is in as read now, and answer how many memberships moved.
   *
   * The bulk form of [`markRead`](#), for the person clearing the dot on their phone: one statement
   * rather than a `markRead` per conversation, so a roster of forty is not forty round trips and
   * cannot half-succeed. Same rules — the caller's own rows only, a deleted channel is not one to
   * read, and the stamp is never earlier than the channel's last message. A row already read is not
   * written again, so the count is what actually changed and a second call answers zero.
   */
  markAllRead(actor: AgentActor): Promise<number>;
  /**
   * Move this person's read pointer to just before a message, so the conversation reads as unread
   * again (#474).
   *
   * THE POINTER IS `lastReadAt`, an instant, so "before this message" is its own `created_at` minus a
   * microsecond: the dot lights up because the channel's last message is later than the pointer, and
   * opening the conversation clears it again through `markRead`. Absent from the channel, or the
   * caller is not a member: the same not-found answer every other call gives.
   */
  markUnreadFrom(
    userId: string,
    channelId: string,
    messageId: string,
  ): Promise<void>;
  /**
   * The same, addressed by a one-Bot conversation's thread id (#474): move the read pointer to just
   * before a message of it, so the conversation reads unseen again.
   *
   * A one-Bot conversation IS a channel — `channels.mainAgentId` marks it — and the read pointer lives
   * on the membership, so there is nothing new to store: this finds the channel behind the thread and
   * moves the same pointer. Only the caller's own thread: `intelligence_channel_mappings` is written
   * per person, so another person's thread has no mapping for this user.
   *
   * ANSWERS `false` WHEN THERE IS NOTHING TO POINT AT: the message is no longer there, or no channel
   * of this person's sits behind the thread. A run's history is pruned (#134), so a message from an
   * old enough run has no row left to find; throwing made that a 500 through the route, which told
   * the person the server was broken when the honest answer is "that message is gone".
   */
  markThreadUnreadFrom(
    userId: string,
    threadId: string,
    messageId: string,
  ): Promise<boolean>;
  /**
   * Name the conversation, or clear the name with null, for every member.
   *
   * Only the person who started it may: the earliest member, the same person a group calls its
   * creator. Throws ChannelNotFoundError for a non-member and ChannelNotOwnerError for any other
   * member. Resolves to what the conversation is called now, which is the summary again once a
   * name is cleared.
   */
  rename(
    actor: AgentActor,
    channelId: string,
    title: string | null,
  ): Promise<string | null>;
  /**
   * Put a conversation away without deleting it (#697). The row and the thread survive, and every
   * list that is not explicitly asking for archived subjects hides it. Used when a routine switches
   * away from a room made for it; the old room is history, not litter and not a deletion.
   */
  archive(actor: AgentActor, channelId: string): Promise<void>;
  /**
   * Hide the channel for every member. Soft: the row and the thread survive, every read filters.
   * Throws ChannelNotFoundError for a non-member and ChannelPackageOwnedError for a channel the
   * tenant package defines, which configuration owns rather than any member.
   */
  /**
   * True when this call deleted the channel; false when it was already deleted. A repeat is a
   * no-op, so it announces nothing and its route records nothing.
   */
  softDelete(
    actor: AgentActor,
    channelId: string,
    discardFailedStart?: boolean,
  ): Promise<boolean>;
  recordActivity(
    actor: AgentActor,
    channelId: string,
    activity: ChannelActivity,
    source?: {
      id: string;
      /** Enrich this source's preview at the same timestamp only while this text still matches. */
      enrichFrom?: string;
    },
  ): Promise<void>;
  /**
   * Tell a channel's members that a turn started or ended in it, by the thread it runs in.
   *
   * Keyed by thread because that is all a headless turn knows. A thread that maps to no channel —
   * the scratch thread a handoff answers in — resolves to nothing and signals nowhere, which is
   * the point of a scratch thread. Announced, never written: `busy` is a moment, not a fact about
   * the channel, and a missed one costs a dot until the next real event rather than any data.
   */
  signalBusy(threadId: string, busy: boolean, turnId?: string): Promise<void>;
  /**
   * The same signal, from a person's own run, by the channel they are in.
   *
   * A browser knows exactly when its run starts and stops and which channel it is in, which the
   * server cannot see: the runtime does not tell this deployment when a person's turn begins. So
   * the browser reports it, and this checks the caller belongs to the channel before announcing —
   * the membership check `signalBusy` does not need, because that one is only ever called by the
   * server about work it started itself.
   */
  signalChannelBusy(
    actor: AgentActor,
    channelId: string,
    busy: boolean,
    turnId?: string,
  ): Promise<void>;
  /**
   * Tell a channel's members what it is waiting on now, without saying a turn started or ended.
   *
   * For the moments the queue moves and no turn does: a hop finished, released for another try, or
   * turned into a relay. Every busy signal carries the same list, so this is only for those.
   */
  signalWork(threadId: string): Promise<void>;
  /**
   * What each of these channels is waiting on, for this person: their own thread's hops and their
   * own routines. See `workIn` in working.ts.
   */
  workIn(
    actor: AgentActor,
    channels: readonly { id: string; threadId: string }[],
  ): Promise<Map<string, ChannelWork[]>>;
};

const PRIVATE_AGENT_CHANNEL_DESCRIPTION = "Private agent channel.";
const MAX_CHANNEL_NAME_CODE_POINTS = 120;
const MAX_ACTIVITY_GRAPHEMES = 200;

/**
 * Reduce a message to the one line a roster draws, as plain text. See `plainLine`: until a
 * conversation has a name this line stands in for one, so a Bot's Markdown must not reach it.
 */
function previewOf(text: string) {
  // A quoted reply's tag is not what was said (#474 review): the list's one line is the person's own
  // words, and the quote is for the Bot. See `shared/quote.ts`.
  return plainLine(withoutQuote(text), MAX_ACTIVITY_GRAPHEMES);
}

/**
 * What a person's message says, as the conversation's name until it has one. A routine's framed
 * instruction is its instruction, the same as the summary sweep reads it.
 */
function openingOf(text: string) {
  return plainLine(withoutQuote(readFiring(text) ?? text), MAX_TITLE_GRAPHEMES);
}

function channelName(names: string[]) {
  const joined = names.join(", ");
  const codePoints = Array.from(joined);
  if (codePoints.length <= MAX_CHANNEL_NAME_CODE_POINTS) return joined;
  return `${codePoints.slice(0, MAX_CHANNEL_NAME_CODE_POINTS - 1).join("")}…`;
}

/**
 * What a conversation is called: what its Bots are called now.
 *
 * A conversation's stored name is its Bots' names when it was made, and nothing wrote it again, so
 * a Bot renamed on its Setup page went on under its old name in the conversation header, the sidebar
 * and every list of conversations. Read here from the Bots instead, cut the way {@link channelName}
 * cuts. A group's Bots keep the order its stored name gives them, and one renamed since goes last.
 * A package's conversations are named by the package and keep that name.
 */
export const conversationName = sql<string>`case when ${channels.packageId} is null then coalesce((
  select case when char_length(named.joined) <= ${MAX_CHANNEL_NAME_CODE_POINTS}::int then named.joined
    else left(named.joined, ${MAX_CHANNEL_NAME_CODE_POINTS - 1}::int) || '…' end
  from (
    select string_agg(${agents.name}, ', ' order by
      nullif(strpos(', ' || ${channels.name} || ', ', ', ' || ${agents.name} || ', '), 0) nulls last,
      ${channelAgents.agentId}) as joined
    from ${channelAgents}
    inner join ${agents} on ${agents.id} = ${channelAgents.agentId}
    where ${channelAgents.channelId} = ${channels.id}
  ) named
  where named.joined is not null
), ${channels.name}) else ${channels.name} end`;

/**
 * Who started a conversation: its earliest member, ties broken by id. The order `summary.ts` reads
 * a thread in and a group names its creator by, so all three agree on one person.
 */
function starterOf(channelId: typeof channels.id) {
  return sql<
    string | null
  >`(select ${channelMemberships.userId} from ${channelMemberships} where ${channelMemberships.channelId} = ${channelId} order by ${channelMemberships.createdAt} asc, ${channelMemberships.userId} asc limit 1)`;
}

/**
 * What a conversation is called: the name the person who started it gave it, else the summary the
 * naming sweep wrote, else null. Every reader of a conversation's name reads it through this, so a
 * chosen name shows wherever the summary did.
 */
export const conversationCalled = sql<
  string | null
>`coalesce(${channels.title}, ${channels.summary})`;

export function createChannelStore(
  database: Database,
  profileStore: AgentProfileStore,
  threadIdentity: ThreadIdentity,
  /**
   * Called with the conversation's thread when it is deleted, on the same transaction.
   *
   * Deleting a conversation is a SOFT delete (`channels.deletedAt`), so a foreign key never fires and
   * whatever hangs off the conversation has to be removed here. `LEARN-LOOP`'s evidence is the first
   * case: a person deleting a conversation expects what was learned in it to go with it.
   */
  hooks: {
    onDeleted?: (
      transaction: ChannelTransaction,
      input: { threadId: string; channelId: string },
    ) => Promise<void>;
    onEnded?: (
      transaction: ChannelTransaction | Database,
      input: { threadId: string; channelId: string },
    ) => Promise<void>;
    /**
     * Called when an agent is removed from an existing space (#743) so pending approval cards and
     * pending handoffs/questions for that agent in this space are cancelled cleanly.
     */
    onAgentRemoved?: (
      transaction: ChannelTransaction,
      input: {
        channelId: string;
        threadId: string;
        agentId: string;
        ownerUserId: string;
      },
    ) => Promise<void>;
    /** Optional audit store (or lazy getter) for recording space participant changes (#743). */
    auditStore?: AuditStore | (() => AuditStore | undefined);
    /**
     * Masks a saved secret in the one-line preview and the notification (#725). Absent leaves the
     * text as it came, which is what a deployment with no vault has.
     */
    redactText?: (input: {
      ownerUserId: string;
      agentId: string | null;
      text: string;
    }) => Promise<string>;
  } = {},
): ChannelStore {
  /**
   * Making a channel, on a transaction the caller already holds.
   *
   * Extracted so `direct` can find-or-create inside ONE transaction. Two of those arriving together
   * for the same person and Bot each found nothing and each made a conversation, so that person had
   * two Knowledge channels holding two threads, with their answers split between them. Reproduced
   * against a real PostgreSQL: it needs no cluster, only two hops delivered at once, which is what a
   * Bot asking for several things in one turn produces.
   */
  const makeChannel = async (
    transaction: ChannelTransaction,
    actor: AgentActor,
    agentIds: string[],
    projectId: string | null = null,
    /**
     * Mark it as the main conversation of this Bot. Only `direct()` passes one: it is the single
     * place that decides "this person and this Bot have one conversation they live in".
     */
    mainAgentId: string | null = null,
    /**
     * The name the person gave it, written with the row (`#98`, fatia 2). Absent leaves it unnamed,
     * which is what every existing caller wants; nothing about it is derived.
     */
    title: string | null = null,
    execution = false,
  ): Promise<AgentChannel> => {
    // Validated on this transaction, not through `profileStore.get`: the read has to share
    // the connection this transaction already holds, and has to hold the profile so an agent
    // cannot be deleted between passing the check and being linked to the new channel.
    //
    // Locks are taken in agent-ID order. Two channels selecting the same pair of agents in
    // opposite orders would otherwise be able to deadlock against each other.
    const profilesById = new Map<string, AgentProfile>();
    for (const agentId of [...agentIds].sort()) {
      const profile = await profileStore.getWithin(transaction, actor, agentId);
      if (!profile) throw new AgentNotFoundError(agentId);
      profilesById.set(agentId, profile);
    }

    const id = `channel_${crypto.randomUUID()}`;
    // Minted rather than a bare random id, so the thread says which deployment it belongs to
    // in a project that may hold more than one. See thread-identity.ts.
    const threadId = threadIdentity.mint();
    // Named from the caller's ordering, which is the order the channel presents its agents in.
    const name = channelName(
      agentIds.map((agentId) => {
        const profile = profilesById.get(agentId);
        if (!profile) throw new AgentNotFoundError(agentId);
        return profile.name;
      }),
    );

    await transaction.insert(channels).values({
      id,
      name,
      description: PRIVATE_AGENT_CHANNEL_DESCRIPTION,
      ...(projectId ? { projectId } : {}),
      ...(mainAgentId ? { mainAgentId, mainOwnerUserId: actor.id } : {}),
      ...(title ? { title } : {}),
      ...(execution ? { archivedAt: new Date() } : {}),
    });
    await transaction.insert(channelMemberships).values({
      channelId: id,
      userId: actor.id,
    });
    await transaction
      .insert(channelAgents)
      .values(agentIds.map((agentId) => ({ channelId: id, agentId })));
    await transaction.insert(intelligenceChannelMappings).values({
      userId: actor.id,
      channelId: id,
      threadId,
    });
    /*
     * A conversation started in a project adds its Bots to the project's advisory roster. The
     * roster is what new conversations are offered; the conversation itself never depends on it.
     */
    if (projectId) {
      await transaction
        .insert(projectAgents)
        .values(
          agentIds.map((agentId) => ({
            projectId,
            agentId,
            addedByUserId: actor.id,
          })),
        )
        .onConflictDoNothing();
    }

    return {
      id,
      name,
      agentIds,
      threadId,
      active: true,
      projectId,
      goal: null,
      lastMessageAt: null,
      mainAgentId,
    };
  };

  /**
   * Tell a channel's members what it is waiting on, and whether a turn just started or ended.
   *
   * No table write: busy is a moment, and the rows the work list is read from stay the source of
   * truth. Just the announcement, carrying the members the same way recordActivity does. The list
   * rides on every one of these so a client never merges a delta into what it holds: the newest
   * event is the whole answer, and the same answer a reload gets.
   *
   * THE LIST GOES ONLY TO THE PERSON WHOSE THREAD IT IS. Each member has a thread of their own in
   * a channel, and what that thread waits on names the Bots its owner asked. The other members
   * hear that a turn started or ended, as they always have, and nothing about whom it asked.
   *
   * `workAt` is the database's clock just before the list was read. Two announcements for one
   * channel can be read on two replicas and delivered in either order, so the browser keeps the
   * list with the latest `workAt` rather than the one that happened to arrive last.
   */
  const announceWork = async (
    channelId: string,
    thread: { threadId: string; userId: string } | null,
    busy?: boolean,
    turnId?: string,
  ): Promise<void> => {
    const members = await database
      .select({ userId: channelMemberships.userId })
      .from(channelMemberships)
      .where(eq(channelMemberships.channelId, channelId));
    if (members.length === 0) return;

    const notify = (event: ChannelActivityEvent) =>
      database.execute(
        sql`select pg_notify(${CHANNEL_ACTIVITY_TOPIC}, ${JSON.stringify(event)})`,
      );
    const base = {
      channelId,
      lastMessage: null,
      lastMessageAt: null,
      lastMessageAgentId: null,
      ...(busy === undefined ? {} : { busy }),
      ...(turnId === undefined ? {} : { turnId }),
    };

    const owner =
      thread && members.some((member) => member.userId === thread.userId)
        ? thread
        : null;
    const others = members
      .map((member) => member.userId)
      .filter((userId) => userId !== owner?.userId);

    if (owner) {
      // Fixed-width UTC to the microsecond, so two stamps compare as strings.
      const [stamp] = await database.execute<{ at: string }>(
        sql`select to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at`,
      );
      const work =
        (
          await workIn(database, [
            { id: channelId, threadId: owner.threadId, userId: owner.userId },
          ])
        ).get(channelId) ?? [];
      await notify({
        ...base,
        memberIds: [owner.userId],
        work: work.map(channelWorkDto),
        ...(stamp ? { workAt: stamp.at } : {}),
      });
    }
    // A settle with no turn moving has nothing to tell anybody but the thread's owner.
    if (busy !== undefined && others.length > 0)
      await notify({ ...base, memberIds: others });
  };

  const store: ChannelStore = {
    create(
      actor,
      agentIds,
      transaction,
      projectId = null,
      title = null,
      execution = false,
    ) {
      if (transaction)
        return makeChannel(
          transaction,
          actor,
          agentIds,
          projectId,
          null,
          title,
          execution,
        );
      return database.transaction(
        async (transaction) =>
          makeChannel(
            transaction,
            actor,
            agentIds,
            projectId,
            null,
            title,
            execution,
          ),
        { isolationLevel: "read committed" },
      );
    },

    async direct(actor, agentId) {
      const found = await database.transaction(
        async (transaction) => {
          /*
           * ONE AT A TIME PER PERSON AND BOT, across every replica.
           *
           * Looking and then making is not find-or-create: two hops delivered at the same moment
           * each saw nothing and each made a conversation, and that person ended up with two
           * Knowledge channels holding two threads, with the answers split between them. A Bot
           * asking for several things in one turn produces exactly that, so it needs no cluster and
           * no unusual timing.
           *
           * An advisory lock rather than a unique constraint, because what has to be unique is not a
           * column: it is "this person's channel whose whole roster is this one Bot", which is a
           * count over another table. The lock is held for the transaction and taken on the pair, so
           * nothing else on the channel table waits behind it.
           */
          await transaction.execute(
            sql`select pg_advisory_xact_lock(hashtext(${`channel:direct:${actor.id}:${agentId}`}))`,
          );
          /*
           * A MAIN THIS PERSON CANNOT OPEN IS NO MAIN (05/12). Conversations imported from another
           * installation were marked as a Bot's main without a thread of their own, so `get`
           * below never found them and every click on the Bot made a new, empty conversation.
           * Such a mark is taken off here, so the rules below choose one that opens.
           */
          await transaction
            .update(channels)
            .set({ mainAgentId: null, mainOwnerUserId: null })
            .where(
              and(
                eq(channels.mainOwnerUserId, actor.id),
                eq(channels.mainAgentId, agentId),
                isNull(channels.deletedAt),
                sql`not exists (select 1 from ${intelligenceChannelMappings} where ${intelligenceChannelMappings.channelId} = ${channels.id} and ${intelligenceChannelMappings.userId} = ${actor.id})`,
              ),
            );
          /*
           * THE ONE ALREADY MARKED WINS, before any recency rule runs.
           *
           * The backfill and this method have to agree on the same conversation, or a person would
           * have a main conversation the list shows and a second one deliveries land in. So the
           * marked row is asked for first, and only then the fallback below marks an unmarked one.
           */
          const [marked] = await transaction
            .select({ id: channels.id })
            .from(channels)
            .where(
              and(
                eq(channels.mainOwnerUserId, actor.id),
                eq(channels.mainAgentId, agentId),
                isNull(channels.deletedAt),
              ),
            )
            .limit(1);
          if (marked) return marked.id;

          const [existing] = await transaction
            .select({ id: channels.id })
            .from(channels)
            .innerJoin(
              channelMemberships,
              and(
                eq(channelMemberships.channelId, channels.id),
                eq(channelMemberships.userId, actor.id),
              ),
            )
            .innerJoin(
              channelAgents,
              and(
                eq(channelAgents.channelId, channels.id),
                eq(channelAgents.agentId, agentId),
              ),
            )
            /*
             * A channel of this person's whose whole roster is this one Bot. The count is what makes
             * it "alone": a channel holding this Bot and another one would match an agent test on
             * its own, and delivering into it would put the answer in front of a Bot nobody asked.
             */
            .where(
              and(
                isNull(channels.deletedAt),
                sql`(select count(*) from ${channelAgents} where ${channelAgents.channelId} = ${channels.id}) = 1`,
                // A task's conversation is made with its task row in one transaction, so a
                // conversation without one is never a task's caught halfway.
                sql`not exists (select 1 from ${botTasks} where ${botTasks.channelId} = ${channels.id})`,
                /*
                 * ONE PERSON'S, AND NOBODY'S MAIN YET (Atlas review, #98). A conversation with this
                 * Bot that another person is also in, or that is already someone's main, is never
                 * promoted: promoting it moved the main away from the person who had it.
                 */
                isNull(channels.mainAgentId),
                sql`(select count(*) from ${channelMemberships} where ${channelMemberships.channelId} = ${channels.id}) = 1`,
                // One this person can open: it has their thread (see the unmarking above).
                sql`exists (select 1 from ${intelligenceChannelMappings} where ${intelligenceChannelMappings.channelId} = ${channels.id} and ${intelligenceChannelMappings.userId} = ${actor.id})`,
              ),
            )
            /*
             * Pinned first, as the roster; then one where something was said over an empty one
             * made later, so the main is the conversation the person had, not a blank opened by
             * a click.
             */
            .orderBy(
              sql`${PINNED_RANK} desc`,
              sql`(${channels.lastMessageAt} is not null) desc`,
              sql`${RECENCY} desc`,
              desc(channels.id),
            )
            .limit(1);

          if (!existing)
            return await makeChannel(
              transaction,
              actor,
              [agentId],
              null,
              agentId,
            );

          /*
           * AN OLDER CONVERSATION BECOMES THE MAIN ONE, here, under the same lock that makes the
           * find-or-create safe: a deployment that predates the column has conversations with no
           * main, and a pair that somehow has two must end with exactly one. The partial unique index
           * is the database's half of that promise; this UPDATE is the code's.
           */
          await transaction
            .update(channels)
            .set({ mainAgentId: agentId, mainOwnerUserId: actor.id })
            .where(eq(channels.id, existing.id));
          return existing.id;
        },
        { isolationLevel: "read committed" },
      );

      if (typeof found !== "string") return found;
      const channel = await store.get(actor, found);
      // Null only if it was deleted between the two reads, which is a reason to make a new one
      // rather than to fail: the caller asked for a conversation, not for that row.
      return channel ?? store.create(actor, [agentId]);
    },

    async mainRuns(actor, agentId, options = {}) {
      const limit = Math.min(Math.max(options.limit ?? 10, 1), 50);
      let cursor: { at: string; id: string } | null = null;
      if (options.before) {
        try {
          const decoded = Buffer.from(options.before, "base64url").toString(
            "utf8",
          );
          const [at, id] = decoded.split("|");
          if (at && id && !Number.isNaN(Date.parse(at))) cursor = { at, id };
        } catch {
          cursor = null;
        }
      }
      const rows = await database
        .select({
          id: routineRuns.id,
          startedAt: routineRuns.startedAt,
          finishedAt: routineRuns.finishedAt,
          status: routineRuns.status,
          waiting: routineRuns.waiting,
          error: routineRuns.error,
          summary: routineRuns.summary,
          executionChannelId: routineRuns.executionChannelId,
          source: routineRuns.source,
          routineTitle: routines.title,
          instruction: routines.instruction,
          routineChannelId: routines.channelId,
          executionThreadId: intelligenceChannelMappings.threadId,
        })
        .from(routineRuns)
        .innerJoin(routines, eq(routines.id, routineRuns.routineId))
        .leftJoin(channels, eq(channels.id, routineRuns.executionChannelId))
        .leftJoin(
          intelligenceChannelMappings,
          and(
            eq(intelligenceChannelMappings.channelId, channels.id),
            eq(intelligenceChannelMappings.userId, actor.id),
          ),
        )
        .where(
          and(
            eq(routines.ownerUserId, actor.id),
            eq(routines.agentId, agentId),
            cursor
              ? sql`(${routineRuns.startedAt}, ${routineRuns.id}) < (${cursor.at}::timestamptz, ${cursor.id})`
              : undefined,
          ),
        )
        .orderBy(desc(routineRuns.startedAt), desc(routineRuns.id))
        .limit(limit + 1);
      /*
       * Tasks are the other kind of isolated execution (#327). They keep their conversation in
       * `bot_tasks.channel_id`; an open task is running, a resolved one is done. No duplicate row
       * is written for the card.
       */
      const taskRows = await database
        .select({
          id: botTasks.id,
          startedAt: botTasks.createdAt,
          finishedAt: botTasks.resolvedAt,
          title: botTasks.title,
          summary: botTasks.why,
          channelId: botTasks.channelId,
          executionThreadId: intelligenceChannelMappings.threadId,
        })
        .from(botTasks)
        .leftJoin(channels, eq(channels.id, botTasks.channelId))
        .leftJoin(
          intelligenceChannelMappings,
          and(
            eq(intelligenceChannelMappings.channelId, channels.id),
            eq(intelligenceChannelMappings.userId, actor.id),
          ),
        )
        .where(
          and(
            eq(botTasks.ownerUserId, actor.id),
            eq(botTasks.agentId, agentId),
            cursor
              ? sql`(${botTasks.createdAt}, ${botTasks.id}) < (${cursor.at}::timestamptz, ${cursor.id})`
              : undefined,
          ),
        )
        .orderBy(desc(botTasks.createdAt), desc(botTasks.id))
        .limit(limit + 1);
      /*
       * A run can also be waiting on a person's ANSWER, not only on an approval. The question is
       * saved as a `person.question` work item on the run's own thread (`ask_person`); the card
       * carries it so the person can answer from the main conversation, and the answer resumes the
       * work in that same execution conversation (`POST /api/approvals/questions/:id/respond`).
       */
      const executionThreads = [
        ...new Set(
          [...rows, ...taskRows]
            .map((row) => row.executionThreadId)
            .filter(
              (threadId): threadId is string => typeof threadId === "string",
            ),
        ),
      ];
      const openQuestions = executionThreads.length
        ? await database
            .select({
              id: workItems.key,
              payload: workItems.payload,
              threadId: sql<string>`${workItems.payload}->>'threadId'`,
            })
            .from(workItems)
            .where(
              and(
                eq(workItems.kind, "person.question"),
                isNull(workItems.finishedAt),
                inArray(
                  sql`${workItems.payload}->>'threadId'`,
                  executionThreads,
                ),
              ),
            )
            .orderBy(desc(workItems.createdAt))
        : [];
      const questionByThread = new Map<string, { id: string; text: string }>();
      for (const question of openQuestions) {
        if (!question.threadId || questionByThread.has(question.threadId))
          continue;
        const payload = question.payload as { question?: unknown } | null;
        questionByThread.set(question.threadId, {
          id: question.id,
          text: typeof payload?.question === "string" ? payload.question : "",
        });
      }
      const questionFor = (threadId: string | null) =>
        (threadId && questionByThread.get(threadId)) || null;
      const cards = [
        ...rows.map((row) => ({
          id: row.id,
          kind: "routine" as const,
          title:
            row.routineTitle ??
            row.instruction.replace(/\s+/g, " ").slice(0, 80),
          status:
            row.status === null
              ? ("running" as const)
              : row.status === "waiting"
                ? ("needs_you" as const)
                : row.status === "succeeded"
                  ? ("done" as const)
                  : row.status,
          summary: row.summary,
          error: row.error,
          waiting: row.waiting,
          startedAt: row.startedAt.toISOString(),
          finishedAt: row.finishedAt?.toISOString() ?? null,
          executionChannelId: row.executionChannelId ?? row.routineChannelId,
          question: questionFor(row.executionThreadId),
          source: row.source,
        })),
        ...taskRows.map((row) => ({
          id: row.id,
          kind: "task" as const,
          title: row.title,
          status: row.finishedAt ? ("done" as const) : ("running" as const),
          summary: row.summary,
          error: null,
          waiting: null,
          startedAt: row.startedAt.toISOString(),
          finishedAt: row.finishedAt?.toISOString() ?? null,
          executionChannelId: row.channelId,
          question: questionFor(row.executionThreadId),
          source: "task" as const,
        })),
      ].sort(
        (a, b) =>
          b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id),
      );
      const page = cards.slice(0, limit);
      const last = page.at(-1);
      return {
        runs: page,
        nextBefore:
          cards.length > limit && last
            ? Buffer.from(`${last.startedAt}|${last.id}`, "utf8").toString(
                "base64url",
              )
            : null,
      };
    },

    async get(actor, channelId) {
      const rows = await database
        .select({
          id: channels.id,
          name: conversationName,
          goal: channels.goal,
          goalStatus: channels.goalStatus,
          goalCompletedAt: channels.goalCompletedAt,
          goalCompletedBy: channels.goalCompletedBy,
          goalCompletedByName: users.name,
          goalCompletedByEmail: users.email,
          agentId: channelAgents.agentId,
          threadId: intelligenceChannelMappings.threadId,
          projectId: channels.projectId,
          lastMessageAt: channels.lastMessageAt,
          mainAgentId: channels.mainAgentId,
          deletedAt: agentProfiles.deletedAt,
        })
        .from(channels)
        .innerJoin(
          channelMemberships,
          and(
            eq(channelMemberships.channelId, channels.id),
            eq(channelMemberships.userId, actor.id),
          ),
        )
        .innerJoin(
          intelligenceChannelMappings,
          and(
            eq(intelligenceChannelMappings.channelId, channels.id),
            eq(intelligenceChannelMappings.userId, actor.id),
          ),
        )
        .innerJoin(channelAgents, eq(channelAgents.channelId, channels.id))
        .innerJoin(
          agentProfiles,
          eq(agentProfiles.agentId, channelAgents.agentId),
        )
        // Left, not inner: a goal completed by somebody since removed stays a concluded goal.
        .leftJoin(users, eq(users.id, channels.goalCompletedBy))
        .where(and(eq(channels.id, channelId), isNull(channels.deletedAt)))
        .orderBy(asc(channelAgents.agentId));

      const first = rows[0];
      if (!first) return null;

      return {
        id: first.id,
        name: first.name,
        goal: first.goal,
        goalStatus: first.goalStatus,
        goalCompletedAt: first.goalCompletedAt,
        goalCompletedBy: first.goalCompletedBy,
        // Name first, then e-mail: the same sentence the agent gets in its request line.
        goalCompletedByName:
          first.goalCompletedByName ?? first.goalCompletedByEmail ?? null,
        agentIds: rows.map((row) => row.agentId),
        threadId: first.threadId,
        active: rows.every((row) => row.deletedAt === null),
        projectId: first.projectId,
        lastMessageAt: first.lastMessageAt,
        mainAgentId: first.mainAgentId,
      };
    },

    async setGoal(actor, channelId, goal) {
      const [updated] = await database
        .update(channels)
        .set({ goal, updatedAt: new Date() })
        .where(
          and(
            eq(channels.id, channelId),
            isNull(channels.deletedAt),
            exists(
              database
                .select({ id: channelMemberships.channelId })
                .from(channelMemberships)
                .where(
                  and(
                    eq(channelMemberships.channelId, channels.id),
                    eq(channelMemberships.userId, actor.id),
                  ),
                ),
            ),
          ),
        )
        .returning({ id: channels.id });
      if (!updated) throw new ChannelNotFoundError(channelId);
    },

    /**
     * Set the goal and its state in one write.
     *
     * Concluding keeps the first person and moment if it is already done (COALESCE), so pressing
     * "concluir" twice does not move the credit; reopening clears both, and nothing is deleted.
     */
    async setGoalState(
      actor: AgentActor,
      channelId: string,
      goal: string | null,
      status: "open" | "done",
    ) {
      const done = status === "done";
      const [updated] = await database
        .update(channels)
        .set({
          goal,
          goalStatus: status,
          goalCompletedAt: done
            ? sql`coalesce(${channels.goalCompletedAt}, now())`
            : null,
          goalCompletedBy: done
            ? sql`coalesce(${channels.goalCompletedBy}, ${actor.id})`
            : null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(channels.id, channelId),
            isNull(channels.deletedAt),
            exists(
              database
                .select({ id: channelMemberships.channelId })
                .from(channelMemberships)
                .where(
                  and(
                    eq(channelMemberships.channelId, channels.id),
                    eq(channelMemberships.userId, actor.id),
                  ),
                ),
            ),
          ),
        )
        .returning({
          goal: channels.goal,
          goalStatus: channels.goalStatus,
          goalCompletedAt: channels.goalCompletedAt,
          goalCompletedBy: channels.goalCompletedBy,
        });
      if (!updated) throw new ChannelNotFoundError(channelId);
      return updated;
    },

    async list(actor, query = {}) {
      const limit = Math.min(
        Math.max(query.limit ?? DEFAULT_CHANNEL_PAGE, 1),
        MAX_CHANNEL_PAGE,
      );
      const cursor = decodeChannelCursor(query.cursor);

      /*
       * The page of channels is chosen first, and the agents are joined to that page.
       *
       * The row set below is one row per channel-agent pair, so a limit on rows would cut a channel
       * in half: its second Bot would arrive on the next page as a separate entry with the same id.
       * Limiting the channels and then joining keeps a channel whole whatever it holds.
       */
      const page = await database
        .select({
          id: channels.id,
          /*
           * To the microsecond, as text, for the cursor only: the audit reader's fix, for the same
           * fault. The column keeps microseconds and a `Date` keeps milliseconds, so a cursor made
           * from a `Date` named a moment just before its own row, and any channel later in that
           * millisecond compared as newer than the cursor and was on no page at all.
           */
          recency: sql<string>`to_char(${RECENCY} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
          pinned: sql<boolean>`${channelMemberships.pinnedAt} is not null`,
        })
        .from(channels)
        .innerJoin(
          channelMemberships,
          and(
            eq(channelMemberships.channelId, channels.id),
            eq(channelMemberships.userId, actor.id),
          ),
        )
        .where(
          and(
            isNull(channels.deletedAt),
            // Archived subjects and the archived run rooms (#327) leave every list that is not
            // explicitly asking for them. `subjects(..., { archived: true })` is that explicit ask;
            // the roster is not, and used to draw execution rooms as if they were subjects.
            isNull(channels.archivedAt),
            // A project's roll-up is the same page query with one more filter, so the cursor and the
            // ordering stay the same as the sidebar's.
            query.projectId
              ? eq(channels.projectId, query.projectId)
              : undefined,
            // One row comparison over the whole sort key, which only reads as "everything after the
            // cursor" because every part of that key descends. See ROSTER_ORDER.
            cursor
              ? sql`(${PINNED_RANK}, ${RECENCY}, ${channels.id}) < (${cursor.pinned ? 1 : 0}::int, ${cursor.recency}::timestamptz, ${cursor.id})`
              : undefined,
          ),
        )
        .orderBy(...ROSTER_ORDER)
        // One more than asked for, so "is there another page" needs no second count query.
        .limit(limit + 1);

      const wanted = page.slice(0, limit);
      const last = wanted.at(-1);
      const nextCursor =
        page.length > limit && last
          ? encodeChannelCursor({
              pinned: last.pinned,
              recency: last.recency,
              id: last.id,
            })
          : null;

      if (wanted.length === 0) return { channels: [], nextCursor: null };

      const rows = await database
        .select({
          id: channels.id,
          name: conversationName,
          agentId: channelAgents.agentId,
          threadId: intelligenceChannelMappings.threadId,
          projectId: channels.projectId,
          mainAgentId: channels.mainAgentId,
          deletedAt: agentProfiles.deletedAt,
          channelSummary: conversationCalled,
          opening: channels.opening,
          lastMessage: channels.lastMessage,
          lastMessageAt: channels.lastMessageAt,
          lastMessageAgentId: channels.lastMessageAgentId,
          createdAt: channels.createdAt,
          pinnedAt: channelMemberships.pinnedAt,
          lastReadAt: channelMemberships.lastReadAt,
          canRename: sql<boolean>`${starterOf(channels.id)} = ${actor.id}`,
          task: sql<boolean>`exists (select 1 from ${botTasks} where ${botTasks.channelId} = ${channels.id})`,
        })
        .from(channels)
        .innerJoin(
          channelMemberships,
          and(
            eq(channelMemberships.channelId, channels.id),
            eq(channelMemberships.userId, actor.id),
          ),
        )
        .innerJoin(
          intelligenceChannelMappings,
          and(
            eq(intelligenceChannelMappings.channelId, channels.id),
            eq(intelligenceChannelMappings.userId, actor.id),
          ),
        )
        .innerJoin(channelAgents, eq(channelAgents.channelId, channels.id))
        .innerJoin(
          agentProfiles,
          eq(agentProfiles.agentId, channelAgents.agentId),
        )
        .where(
          and(
            inArray(
              channels.id,
              wanted.map((row) => row.id),
            ),
            // Repeated, not inherited from the query that chose the page: these are two statements
            // on two snapshots, so a delete or an archive that commits between them would otherwise
            // hand back a channel this person can no longer see in this list.
            isNull(channels.deletedAt),
            isNull(channels.archivedAt),
          ),
        )
        // The same order the page was chosen in, since the rows below are read in order.
        .orderBy(...ROSTER_ORDER, asc(channelAgents.agentId));

      // One row per channel-agent pair; the ordering above keeps each channel's rows together and
      // its agents in the same lexicographic order `get` returns.
      const summaries = new Map<string, ChannelSummary>();
      for (const row of rows) {
        const summary = summaries.get(row.id);
        if (summary) {
          summary.agentIds.push(row.agentId);
          summary.active &&= row.deletedAt === null;
          continue;
        }
        summaries.set(row.id, {
          id: row.id,
          name: row.name,
          agentIds: [row.agentId],
          threadId: row.threadId,
          active: row.deletedAt === null,
          projectId: row.projectId,
          mainAgentId: row.mainAgentId,
          summary: row.channelSummary,
          opening: row.opening,
          lastMessage: row.lastMessage,
          lastMessageAt: row.lastMessageAt,
          lastMessageAgentId: row.lastMessageAgentId,
          createdAt: row.createdAt,
          pinned: row.pinnedAt !== null,
          lastReadAt: row.lastReadAt,
          canRename: row.canRename,
          task: row.task,
        });
      }
      // The customer conversations: an external binding of a company connection names the customer. Only the
      // transports the Clientes section reads; a binding on any other transport leaves the conversation as it is.
      const customer = await database
        .select({
          channelId: deliveryBindings.channelId,
          transport: deliveryBindings.transport,
          accountId: deliveryBindings.accountId,
          address: deliveryBindings.address,
        })
        .from(deliveryBindings)
        .where(
          and(
            inArray(deliveryBindings.channelId, [...summaries.keys()]),
            eq(deliveryBindings.audience, "external"),
            eq(deliveryBindings.enabled, true),
          ),
        );
      const accountIds = [
        ...new Set(
          customer
            .map((row) => row.accountId)
            .filter((id): id is string => id !== null),
        ),
      ];
      const contacts =
        accountIds.length === 0
          ? []
          : await database
              .select({
                accountId: deliveryContacts.accountId,
                address: deliveryContacts.address,
                displayName: deliveryContacts.displayName,
                lastInboundAt: deliveryContacts.lastInboundAt,
              })
              .from(deliveryContacts)
              .where(inArray(deliveryContacts.accountId, accountIds));
      const byContact = new Map(
        contacts.map((contact) => [
          `${contact.accountId}|${contact.address}`,
          contact,
        ]),
      );
      for (const row of customer) {
        const summary = row.channelId
          ? summaries.get(row.channelId)
          : undefined;
        if (!summary || summary.delivery || row.accountId === null) continue;
        const delivery = customerDelivery(
          row.transport,
          byContact.get(`${row.accountId}|${row.address}`) ?? null,
        );
        if (delivery) summary.delivery = delivery;
      }
      return { channels: [...summaries.values()], nextCursor };
    },

    /**
     * Message search over the conversations this person can see.
     *
     * THE ACCESS IS IN THE JOIN, not in a filter applied afterwards: a direct row is reachable only
     * through this actor's mapping to a live thread in a channel they belong to, and a group row only
     * through their membership in a live channel. A row that fails either is never selected, so there
     * is no page from which a later filter could forget to remove it.
     *
     * The direct index is a derived copy of the message snapshots; group messages are their own table
     * with a generated vector. Both use the same Portuguese, unaccented configuration as knowledge,
     * and the title is a `ts_headline` with markers, never HTML.
     */
    async search(actor, query, options = {}) {
      const term = query.trim().slice(0, 200);
      if (!term) return { results: [], nextCursor: null };
      const limit = Math.min(
        Math.max(options.limit ?? 20, 1),
        MAX_CHANNEL_SEARCH,
      );
      const offset = decodeChannelSearchCursor(options.cursor);
      const rows = (await database.execute(sql`
        WITH asked AS (
          SELECT websearch_to_tsquery(
            'portuguese'::regconfig,
            openbot_unaccent(${term})
          ) AS query
        ),
        visible_threads AS (
          SELECT mapping.thread_id, mapping.channel_id
          FROM intelligence_channel_mappings mapping
          INNER JOIN channel_memberships membership
            ON membership.channel_id = mapping.channel_id
            AND membership.user_id = ${actor.id}
          INNER JOIN channels channel
            ON channel.id = mapping.channel_id
            AND channel.deleted_at IS NULL
          INNER JOIN local_thread thread
            ON thread.id = mapping.thread_id
            AND thread.user_id = ${actor.id}
            AND thread.deleted_at IS NULL
          WHERE mapping.user_id = ${actor.id}
        ),
        matches AS (
          SELECT
            'direct'::text AS kind,
            visible.channel_id,
            search.thread_id,
            search.message_id,
            search.agent_id,
            search.role,
            search.text,
            search.created_at,
            search.ordinal,
            ts_rank_cd(search.tsv, asked.query) AS rank
          FROM thread_message_search search
          INNER JOIN visible_threads visible
            ON visible.thread_id = search.thread_id
          CROSS JOIN asked
          WHERE search.tsv @@ asked.query

          UNION ALL

          SELECT
            'group'::text AS kind,
            message.channel_id,
            NULL::text AS thread_id,
            message.id AS message_id,
            message.agent_id,
            CASE WHEN message.agent_id IS NULL THEN 'user' ELSE 'assistant' END AS role,
            message.text,
            message.created_at,
            0 AS ordinal,
            ts_rank_cd(message.tsv, asked.query) AS rank
          FROM group_messages message
          INNER JOIN channel_memberships membership
            ON membership.channel_id = message.channel_id
            AND membership.user_id = ${actor.id}
          INNER JOIN channels channel
            ON channel.id = message.channel_id
            AND channel.deleted_at IS NULL
          CROSS JOIN asked
          WHERE message.status NOT IN ('queued', 'cancelled')
            AND message.text <> ''
            AND message.tsv @@ asked.query
        )
        SELECT
          matches.kind,
          matches.channel_id,
          COALESCE(channel.title, channel.summary, channel.name) AS channel_name,
          matches.thread_id,
          matches.message_id,
          matches.agent_id,
          matches.role,
          COALESCE(
            ts_headline(
              'portuguese',
              matches.text,
              asked.query,
              'StartSel=[[,StopSel=]],MaxWords=30,MinWords=10'
            ),
            left(matches.text, 200)
          ) AS snippet,
          matches.created_at
        FROM matches
        INNER JOIN channels channel ON channel.id = matches.channel_id
        CROSS JOIN asked
        ORDER BY matches.rank DESC, matches.created_at DESC, matches.ordinal DESC, matches.message_id DESC
        LIMIT ${limit + 1}
        OFFSET ${offset}
      `)) as unknown as Array<{
        kind: "direct" | "group";
        channel_id: string;
        channel_name: string;
        thread_id: string | null;
        message_id: string;
        agent_id: string | null;
        role: "user" | "assistant";
        snippet: string;
        created_at: Date | string;
      }>;
      const results = rows.slice(0, limit).map((row) => ({
        kind: row.kind,
        channelId: row.channel_id,
        channelName: row.channel_name,
        messageId: row.message_id,
        threadId: row.thread_id,
        agentId: row.agent_id,
        role: row.role,
        snippet:
          row.snippet.length > 200
            ? `${row.snippet.slice(0, 199)}…`
            : row.snippet,
        createdAt: new Date(row.created_at),
      }));
      return {
        results,
        nextCursor:
          rows.length > limit
            ? encodeChannelSearchCursor(offset + results.length)
            : null,
      };
    },

    /**
     * A Bot's main conversation plus its subjects, one page (`#98`, fatia 1).
     *
     * WHAT THIS ANSWERS THAT `list` CANNOT. The sidebar could find a Bot's subject conversations in
     * `GET /api/channels`, but only those that fitted the page, ordered by the roster's own rule and
     * with no per-Bot answer. This reads one Bot: the conversation it lives in (`direct`, creating it
     * on the first ask) plus the conversations whose only agent it is and which are NOT the main —
     * that is what a "subject" is. Fixed first, then most recent, both with the roster's own
     * ordering, so a subject appears in the same order here and in the sidebar.
     *
     * ARCHIVED SUBJECTS ARE THEIR OWN LIST, not silently dropped: a person who put one away can find
     * it again. `archivedAt` is on the channel, so archiving hides it for everybody looking at that
     * conversation, which is the same grain as deleting.
     *
     * SCOPED TO THE CALLER. Every clause joins `channelMemberships` on the caller's own row, so a
     * conversation that belongs to somebody else is not in the page and its main is not resolved.
     */
    async subjects(actor, agentId, query = {}) {
      const limit = Math.min(
        Math.max(query.limit ?? DEFAULT_CHANNEL_PAGE, 1),
        MAX_CHANNEL_PAGE,
      );
      /*
       * The main first, and creating it here is what the contract says: `direct` is the single place
       * that decides "this person and this Bot have one conversation they live in", and it makes it
       * on the first ask. A page of subjects with no main would be a list whose first row is
       * missing.
       */
      const main = await store.direct(actor, agentId);
      const cursor = decodeChannelCursor(query.cursor);

      const page = await database
        .select({
          id: channels.id,
          recency: sql<string>`to_char(${RECENCY} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
          pinned: sql<boolean>`${channelMemberships.pinnedAt} is not null`,
        })
        .from(channels)
        .innerJoin(
          channelMemberships,
          and(
            eq(channelMemberships.channelId, channels.id),
            eq(channelMemberships.userId, actor.id),
          ),
        )
        .innerJoin(channelAgents, eq(channelAgents.channelId, channels.id))
        .where(
          and(
            isNull(channels.deletedAt),
            /*
             * This Bot is the conversation's ONLY agent, and it is not the main: a group or a
             * task's conversation is not a subject of this Bot, and the main is already answered
             * above — listing it twice would draw it twice.
             */
            eq(channelAgents.agentId, agentId),
            sql`(select count(*) from ${channelAgents} as siblings where siblings.channel_id = ${channels.id}) = 1`,
            isNull(channels.mainAgentId),
            query.archived
              ? sql`${channels.archivedAt} is not null`
              : isNull(channels.archivedAt),
            cursor
              ? sql`(${PINNED_RANK}, ${RECENCY}, ${channels.id}) < (${cursor.pinned ? 1 : 0}::int, ${cursor.recency}::timestamptz, ${cursor.id})`
              : undefined,
          ),
        )
        .orderBy(...ROSTER_ORDER)
        .limit(limit + 1);

      const wanted = page.slice(0, limit);
      const last = wanted.at(-1);
      const nextCursor =
        page.length > limit && last
          ? encodeChannelCursor({
              pinned: last.pinned,
              recency: last.recency,
              id: last.id,
            })
          : null;

      /*
       * The rows for the page, read with the same joins `list` uses so a subject draws exactly as it
       * does in the sidebar: name, whether it is active, last message, pin, read state.
       */
      const summaries: ChannelSummary[] = [];
      if (wanted.length > 0) {
        const rows = await database
          .select({
            id: channels.id,
            name: conversationName,
            threadId: intelligenceChannelMappings.threadId,
            projectId: channels.projectId,
            mainAgentId: channels.mainAgentId,
            deletedAt: agentProfiles.deletedAt,
            channelSummary: conversationCalled,
            opening: channels.opening,
            lastMessage: channels.lastMessage,
            lastMessageAt: channels.lastMessageAt,
            lastMessageAgentId: channels.lastMessageAgentId,
            createdAt: channels.createdAt,
            pinnedAt: channelMemberships.pinnedAt,
            lastReadAt: channelMemberships.lastReadAt,
            archivedAt: channels.archivedAt,
            /*
             * THE PROJECT'S NAME, for the label the sidebar draws (`#98`, Iris 15/11). Left-joined so a
             * subject without a project still comes back, and so does one whose project was deleted —
             * `channels.project_id` is `on delete set null`, so the column is already null by then and
             * this join simply finds nothing.
             */
            projectName: projects.name,
            canRename: sql<boolean>`${starterOf(channels.id)} = ${actor.id}`,
            task: sql<boolean>`exists (select 1 from ${botTasks} where ${botTasks.channelId} = ${channels.id})`,
          })
          .from(channels)
          .innerJoin(
            channelMemberships,
            and(
              eq(channelMemberships.channelId, channels.id),
              eq(channelMemberships.userId, actor.id),
            ),
          )
          .innerJoin(
            intelligenceChannelMappings,
            and(
              eq(intelligenceChannelMappings.channelId, channels.id),
              eq(intelligenceChannelMappings.userId, actor.id),
            ),
          )
          .innerJoin(agentProfiles, eq(agentProfiles.agentId, agentId))
          .leftJoin(projects, eq(projects.id, channels.projectId))
          .where(
            and(
              inArray(
                channels.id,
                wanted.map((row) => row.id),
              ),
              isNull(channels.deletedAt),
            ),
          )
          .orderBy(...ROSTER_ORDER);
        for (const row of rows)
          summaries.push({
            id: row.id,
            name: row.name,
            agentIds: [agentId],
            threadId: row.threadId,
            active: row.deletedAt === null,
            projectId: row.projectId,
            /*
             * `{ id, name }` or null — never a label with no name. Iris asked for the name always
             * filled, so a project whose name is blank (which the column forbids, but a hand-written
             * row could still hold) reads as no project rather than as an empty tag.
             */
            project:
              row.projectId && row.projectName?.trim()
                ? { id: row.projectId, name: row.projectName }
                : null,
            mainAgentId: row.mainAgentId,
            summary: row.channelSummary,
            opening: row.opening,
            lastMessage: row.lastMessage,
            lastMessageAt: row.lastMessageAt,
            lastMessageAgentId: row.lastMessageAgentId,
            createdAt: row.createdAt,
            pinned: row.pinnedAt !== null,
            lastReadAt: row.lastReadAt,
            canRename: row.canRename,
            task: row.task,
            archivedAt: row.archivedAt,
          });
      }

      return { main, subjects: summaries, nextCursor };
    },

    /**
     * How many subjects this Bot has for this person (`#98`, fatia 1).
     *
     * The same definition as `subjects`, counted instead of listed: the conversations whose only
     * agent it is, that are not the main, and that are not archived. The main is NOT created here —
     * a list of rows asking "how many" must not make a conversation as a side effect.
     */
    async countSubjects(actor, agentId) {
      const [row] = await database
        .select({ count: sql<number>`count(*)::int` })
        .from(channels)
        .innerJoin(
          channelMemberships,
          and(
            eq(channelMemberships.channelId, channels.id),
            eq(channelMemberships.userId, actor.id),
          ),
        )
        .innerJoin(channelAgents, eq(channelAgents.channelId, channels.id))
        .where(
          and(
            isNull(channels.deletedAt),
            isNull(channels.archivedAt),
            eq(channelAgents.agentId, agentId),
            sql`(select count(*) from ${channelAgents} as siblings where siblings.channel_id = ${channels.id}) = 1`,
            isNull(channels.mainAgentId),
          ),
        );
      return row?.count ?? 0;
    },

    async setPinned(actor, channelId, pinned) {
      await database.transaction(
        async (transaction) => {
          const updated = await transaction
            .update(channelMemberships)
            .set({ pinnedAt: pinned ? new Date() : null })
            .where(
              and(
                eq(channelMemberships.channelId, channelId),
                eq(channelMemberships.userId, actor.id),
                // A deleted channel is not there to pin. Without this, pinning one succeeds and
                // announces, and the announcement sends this person's tabs to refetch a roster that
                // cannot show the row. `get` and `list` filter the same way.
                exists(
                  transaction
                    .select({ one: sql`1` })
                    .from(channels)
                    .where(
                      and(
                        eq(channels.id, channelId),
                        isNull(channels.deletedAt),
                      ),
                    ),
                ),
              ),
            )
            .returning({ channelId: channelMemberships.channelId });
          // Not a member, no such channel, or a deleted one: the same answer every way, matching
          // recordActivity and `get`.
          if (updated.length === 0) throw new ChannelNotFoundError(channelId);

          /*
           * Announced to this member alone.
           *
           * A pin is a fact about one membership row, so `memberIds` holds the person who made it
           * and nobody else. The hub delivers by that list, which is what carries the pin across
           * this person's own tabs and replicas without putting it on anybody else's roster.
           */
          const event: ChannelActivityEvent = {
            channelId,
            memberIds: [actor.id],
            lastMessage: null,
            lastMessageAt: null,
            lastMessageAgentId: null,
            pinned,
          };
          await transaction.execute(
            sql`select pg_notify(${CHANNEL_ACTIVITY_TOPIC}, ${JSON.stringify(event)})`,
          );
        },
        { isolationLevel: "read committed" },
      );
    },

    async markRead(actor, channelId) {
      const updated = await database
        .update(channelMemberships)
        .set({
          /*
           * The later of this clock and the channel's own last-message stamp. last_message_at is
           * written from the reporting browser's clock and is not bounded; a marker stamped
           * plainly "now" by a server running behind it would leave the row reading as unseen for
           * every member, re-lighting the dot on each refetch until wall clock catches up.
           */
          lastReadAt: sql`greatest(now(), coalesce((select ${channels.lastMessageAt} from ${channels} where ${channels.id} = ${channelMemberships.channelId}), now()))`,
        })
        .where(
          and(
            eq(channelMemberships.channelId, channelId),
            eq(channelMemberships.userId, actor.id),
            // A deleted channel is not there to read. The same guard `setPinned` carries, for the
            // same reason: the row is gone from every roster, so nothing about it is markable.
            exists(
              database
                .select({ one: sql`1` })
                .from(channels)
                .where(
                  and(eq(channels.id, channelId), isNull(channels.deletedAt)),
                ),
            ),
          ),
        )
        .returning({ channelId: channelMemberships.channelId });
      // Not a member, or no such channel: the same answer either way, matching setPinned.
      if (updated.length === 0) throw new ChannelNotFoundError(channelId);
    },

    /**
     * Every conversation this person is in, stamped read, in one statement.
     *
     * The same UPDATE as `markRead` without the channel filter, and the same clock rule: the stamp
     * is the later of `now()` and the channel's own last-message time, because that one is written
     * by the reporting browser and a plain "now" from a server behind it would leave the row reading
     * as unseen.
     *
     * ONLY THE ROWS THAT WOULD CHANGE. Without this, a second press rewrites every membership and
     * answers with how many rows exist, which is not what "marked" means — the count is the person's
     * proof the dot went out, and on a phone with a slow link they press twice. A row whose stamp
     * already covers its channel's last message is left alone for the same reason `attention`
     * counts it as read (activity/activity.ts: "a Bot spoke after this person last looked").
     *
     * A deleted channel is not there to read: the same `exists` guard `markRead` carries, asked
     * once for the whole statement rather than per channel.
     */
    async markAllRead(actor) {
      const updated = await database
        .update(channelMemberships)
        .set({
          lastReadAt: sql`greatest(now(), coalesce((select ${channels.lastMessageAt} from ${channels} where ${channels.id} = ${channelMemberships.channelId}), now()))`,
        })
        .where(
          and(
            eq(channelMemberships.userId, actor.id),
            // Not a deleted channel, and one this person is actually in: the membership row is the
            // proof of the second, so the join is only for the channel's own state.
            exists(
              database
                .select({ one: sql`1` })
                .from(channels)
                .where(
                  and(
                    eq(channels.id, channelMemberships.channelId),
                    isNull(channels.deletedAt),
                  ),
                ),
            ),
            /*
             * Already read: the channel has said nothing since this person looked.
             *
             * The channel's stamp is a correlated subquery rather than a joined column, because this
             * statement updates the memberships and a join would be the same subquery written twice.
             * `coalesce` on both sides: a membership with no marker has never been read whatever its
             * channel says, and a channel with no message has nothing for the marker to cover.
             */
            or(
              isNull(channelMemberships.lastReadAt),
              sql`coalesce((select ${channels.lastMessageAt} from ${channels} where ${channels.id} = ${channelMemberships.channelId}), 'epoch'::timestamptz) > ${channelMemberships.lastReadAt}`,
            ),
          ),
        )
        .returning({ channelId: channelMemberships.channelId });
      // Not a failure when nothing moved: a second press, or a person whose every conversation was
      // read. Unlike `markRead`, there is no single channel that could not be found.
      return updated.length;
    },

    async markUnreadFrom(userId, channelId, messageId) {
      /*
       * ONE STATEMENT, so the pointer cannot move on a message somebody deleted in between: the
       * timestamp comes from the message row itself, and a message that is not in this conversation
       * updates nothing and is reported as not found.
       */
      const moved = await database
        .update(channelMemberships)
        .set({
          lastReadAt: sql`(select ${groupMessages.createdAt} - interval '1 microsecond' from ${groupMessages} where ${groupMessages.id} = ${messageId} and ${groupMessages.channelId} = ${channelId})`,
        })
        .where(
          and(
            eq(channelMemberships.channelId, channelId),
            eq(channelMemberships.userId, userId),
            exists(
              database
                .select({ one: sql`1` })
                .from(groupMessages)
                .where(
                  and(
                    eq(groupMessages.id, messageId),
                    eq(groupMessages.channelId, channelId),
                  ),
                ),
            ),
            exists(
              database
                .select({ one: sql`1` })
                .from(channels)
                .where(
                  and(eq(channels.id, channelId), isNull(channels.deletedAt)),
                ),
            ),
          ),
        )
        .returning({ channelId: channelMemberships.channelId });
      if (moved.length === 0) throw new ChannelNotFoundError(channelId);
    },

    async markThreadUnreadFrom(userId, threadId, messageId) {
      const [mapping] = await database
        .select({ channelId: intelligenceChannelMappings.channelId })
        .from(intelligenceChannelMappings)
        .where(
          and(
            eq(intelligenceChannelMappings.threadId, threadId),
            eq(intelligenceChannelMappings.userId, userId),
          ),
        )
        .limit(1);
      // No channel of this person's behind the thread: nothing to point at, the same answer as a pruned message.
      if (!mapping) return false;
      /*
       * A ONE-BOT CONVERSATION IS NOT `group_messages` (#474, #249). Its messages live inside the
       * run's own JSON snapshot (`local_thread_run.messages`), and the first run that carries a
       * message is where it was said: the pointer moves to a microsecond before that run started.
       * While this release keeps the old snapshots (nothing is deleted), reading them first keeps
       * "mark unread" exactly as it behaved before the append-only store. The append-only row is
       * the fallback for a message newer than every snapshot (a fresh turn writes no snapshot) or
       * for a thread whose old runs were swept by retention.
       */
      const legacyRows = (await database.execute(sql`
        select run.created_at
        from local_thread_run run
        where run.thread_id = ${threadId}
          and exists (
            select 1 from jsonb_array_elements(run.messages) as message
            where message->>'id' = ${messageId}
          )
        order by run.seq asc
        limit 1`)) as unknown as { created_at: Date }[];
      let at = legacyRows[0]?.created_at;
      if (!at) {
        const appendOnlyRows = (await database.execute(sql`
          select coalesce(run.created_at, msg.created_at) as created_at
          from local_thread_message msg
          left join local_thread_run run on run.run_id = msg.run_id
          where msg.thread_id = ${threadId}
            and msg.message_id = ${messageId}
          limit 1`)) as unknown as { created_at: Date }[];
        at = appendOnlyRows[0]?.created_at;
      }
      // Pruned, or never here: nothing to point at. See the contract above.
      if (!at) return false;
      /*
       * NEVER LATER THAN THE CHANNEL'S OWN LAST MESSAGE. The dot is `lastMessageAt > lastReadAt`, and
       * `lastMessageAt` is written by the browser from what it observed — it can trail the run's own
       * clock, and a pointer taken from the run alone then sat AFTER it and the dot never lit. Taking
       * the earlier of the two keeps "before this message" true on the channel's own terms: the dot
       * lights because something was said after the person last looked, which is the question it
       * answers everywhere else.
       *
       * AND THE RUN IS THE FIRST THAT HOLDS THE MESSAGE. A run's snapshot is the whole conversation
       * as it stood, so the same message id appears in every run after it; the FIRST one is where it
       * was said, and taking the last would move the pointer past everything said since.
       */
      await database
        .update(channelMemberships)
        .set({
          lastReadAt: sql`least(${at}::timestamptz, coalesce((select ${channels.lastMessageAt} from ${channels} where ${channels.id} = ${mapping.channelId}), ${at}::timestamptz)) - interval '1 microsecond'`,
        })
        .where(
          and(
            eq(channelMemberships.channelId, mapping.channelId),
            eq(channelMemberships.userId, userId),
          ),
        );
      return true;
    },

    async rename(actor, channelId, title) {
      return await database.transaction(
        async (transaction) => {
          const [row] = await transaction
            .select({ starter: starterOf(channels.id) })
            .from(channels)
            .innerJoin(
              channelMemberships,
              and(
                eq(channelMemberships.channelId, channels.id),
                eq(channelMemberships.userId, actor.id),
              ),
            )
            .where(and(eq(channels.id, channelId), isNull(channels.deletedAt)));
          // Not a member, no such channel, or a deleted one: the same answer every way.
          if (!row) throw new ChannelNotFoundError(channelId);
          if (row.starter !== actor.id)
            throw new ChannelNotOwnerError(channelId);

          const [renamed] = await transaction
            .update(channels)
            .set({ title, updatedAt: new Date() })
            .where(and(eq(channels.id, channelId), isNull(channels.deletedAt)))
            .returning({
              name: conversationCalled,
            });
          if (!renamed) throw new ChannelNotFoundError(channelId);

          const members = await transaction
            .select({ userId: channelMemberships.userId })
            .from(channelMemberships)
            .where(eq(channelMemberships.channelId, channelId));

          // Every member, on commit, like a summary: the name is the conversation's, not one person's.
          const event: ChannelActivityEvent = {
            channelId,
            memberIds: members.map((member) => member.userId),
            lastMessage: null,
            lastMessageAt: null,
            lastMessageAgentId: null,
            summary: renamed.name,
          };
          await transaction.execute(
            sql`select pg_notify(${CHANNEL_ACTIVITY_TOPIC}, ${JSON.stringify(event)})`,
          );
          return renamed.name;
        },
        { isolationLevel: "read committed" },
      );
    },

    async addAgents(actor, channelId, requestedAgentIds) {
      const uniqueRequested = Array.from(
        new Set(requestedAgentIds.map((id) => id.trim()).filter(Boolean)),
      ).sort();
      if (uniqueRequested.length === 0) {
        throw new ChannelAgentsModificationRefusedError(
          "Agent IDs must be a non-empty array.",
        );
      }
      if (uniqueRequested.length > MAX_CHANNEL_AGENTS) {
        throw new ChannelAgentsModificationRefusedError(
          `A space can have at most ${MAX_CHANNEL_AGENTS} agents.`,
        );
      }

      const updated = await database.transaction(
        async (transaction) => {
          // Lock channel row first, then agent profiles in ascending ID order (same order as `makeChannel`, no deadlock).
          const [row] = await transaction
            .select({
              id: channels.id,
              name: channels.name,
              title: channels.title,
              projectId: channels.projectId,
              mainAgentId: channels.mainAgentId,
              lastMessageAt: channels.lastMessageAt,
              starter: starterOf(channels.id),
            })
            .from(channels)
            .innerJoin(
              channelMemberships,
              and(
                eq(channelMemberships.channelId, channels.id),
                eq(channelMemberships.userId, actor.id),
              ),
            )
            .where(and(eq(channels.id, channelId), isNull(channels.deletedAt)))
            .for("update", { of: channels });

          if (!row) throw new ChannelNotFoundError(channelId);
          if (row.starter !== actor.id)
            throw new ChannelNotOwnerError(channelId);
          if (row.mainAgentId !== null) {
            throw new ChannelAgentsModificationRefusedError(
              "Cannot add agents to a direct 1:1 conversation.",
            );
          }

          const [binding] = await transaction
            .select({ id: deliveryBindings.id })
            .from(deliveryBindings)
            .where(eq(deliveryBindings.channelId, channelId))
            .limit(1);
          if (binding) {
            throw new ChannelAgentsModificationRefusedError(
              "Cannot modify agents in a messaging or customer channel.",
            );
          }

          const existingRows = await transaction
            .select({ agentId: channelAgents.agentId })
            .from(channelAgents)
            .where(eq(channelAgents.channelId, channelId));
          const existingSet = new Set(existingRows.map((r) => r.agentId));
          const toAdd = uniqueRequested.filter((id) => !existingSet.has(id));
          const combinedIds = Array.from(
            new Set([...existingSet, ...uniqueRequested]),
          ).sort();

          if (combinedIds.length > MAX_CHANNEL_AGENTS) {
            throw new ChannelAgentsModificationRefusedError(
              `A space can have at most ${MAX_CHANNEL_AGENTS} agents.`,
            );
          }

          // Validate & lock all requested agents in ascending ID order (foreign/deleted = AgentNotFoundError 404).
          const profilesById = new Map<string, AgentProfile>();
          for (const agentId of combinedIds) {
            const profile = await profileStore.getWithin(
              transaction,
              actor,
              agentId,
            );
            if (!profile) {
              if (toAdd.includes(agentId)) {
                throw new AgentNotFoundError(agentId);
              }
              continue;
            }
            profilesById.set(agentId, profile);
          }

          if (toAdd.length > 0) {
            await transaction
              .insert(channelAgents)
              .values(toAdd.map((agentId) => ({ channelId, agentId })))
              .onConflictDoNothing();

            if (row.projectId) {
              await transaction
                .insert(projectAgents)
                .values(
                  toAdd.map((agentId) => ({
                    projectId: row.projectId as string,
                    agentId,
                    addedByUserId: actor.id,
                  })),
                )
                .onConflictDoNothing();
            }
          }

          // Recalculate automatic name from current agents without touching any user-given `title`.
          const orderedNames = combinedIds
            .map((id) => profilesById.get(id)?.name)
            .filter((name): name is string => Boolean(name));
          const nextName =
            orderedNames.length > 0 ? channelName(orderedNames) : row.name;

          if (toAdd.length > 0 || nextName !== row.name) {
            await transaction
              .update(channels)
              .set({ name: nextName, updatedAt: new Date() })
              .where(eq(channels.id, channelId));
          }

          const [mapping] = await transaction
            .select({ threadId: intelligenceChannelMappings.threadId })
            .from(intelligenceChannelMappings)
            .where(
              and(
                eq(intelligenceChannelMappings.channelId, channelId),
                eq(intelligenceChannelMappings.userId, actor.id),
              ),
            )
            .limit(1);

          if (toAdd.length > 0) {
            const members = await transaction
              .select({ userId: channelMemberships.userId })
              .from(channelMemberships)
              .where(eq(channelMemberships.channelId, channelId));
            const event: ChannelActivityEvent = {
              channelId,
              memberIds: members.map((member) => member.userId),
              lastMessage: null,
              lastMessageAt: null,
              lastMessageAgentId: null,
              agentIds: combinedIds,
              name: nextName,
            };
            await transaction.execute(
              sql`select pg_notify(${CHANNEL_ACTIVITY_TOPIC}, ${JSON.stringify(event)})`,
            );
          }

          return {
            added: toAdd,
            channel: {
              id: channelId,
              name: nextName,
              agentIds: combinedIds,
              threadId: mapping?.threadId ?? "",
              active: true,
              projectId: row.projectId,
              lastMessageAt: row.lastMessageAt,
              mainAgentId: row.mainAgentId,
            } satisfies AgentChannel,
          };
        },
        { isolationLevel: "read committed" },
      );

      const audit =
        typeof hooks.auditStore === "function"
          ? hooks.auditStore()
          : hooks.auditStore;
      if (updated.added.length > 0 && audit) {
        await recordAuditEvent(audit, {
          eventType: "configuration.changed",
          targetType: "channel",
          targetId: channelId,
          payload: {
            actor: actor.id,
            change: "channel_agents_added",
            channelId,
            agentIds: updated.added,
          },
        });
      }

      return updated.channel;
    },

    async removeAgent(actor, channelId, targetAgentId) {
      const agentId = targetAgentId.trim();
      if (!agentId) {
        throw new AgentNotFoundError(targetAgentId);
      }

      const updated = await database.transaction(
        async (transaction) => {
          const [row] = await transaction
            .select({
              id: channels.id,
              name: channels.name,
              title: channels.title,
              projectId: channels.projectId,
              mainAgentId: channels.mainAgentId,
              lastMessageAt: channels.lastMessageAt,
              starter: starterOf(channels.id),
            })
            .from(channels)
            .innerJoin(
              channelMemberships,
              and(
                eq(channelMemberships.channelId, channels.id),
                eq(channelMemberships.userId, actor.id),
              ),
            )
            .where(and(eq(channels.id, channelId), isNull(channels.deletedAt)))
            .for("update", { of: channels });

          if (!row) throw new ChannelNotFoundError(channelId);
          if (row.starter !== actor.id)
            throw new ChannelNotOwnerError(channelId);
          if (row.mainAgentId !== null) {
            throw new ChannelAgentsModificationRefusedError(
              "Cannot remove agents from a direct 1:1 conversation.",
            );
          }

          const [binding] = await transaction
            .select({ id: deliveryBindings.id })
            .from(deliveryBindings)
            .where(eq(deliveryBindings.channelId, channelId))
            .limit(1);
          if (binding) {
            throw new ChannelAgentsModificationRefusedError(
              "Cannot modify agents in a messaging or customer channel.",
            );
          }

          const existingRows = await transaction
            .select({ agentId: channelAgents.agentId })
            .from(channelAgents)
            .where(eq(channelAgents.channelId, channelId));
          const existingIds = existingRows.map((r) => r.agentId).sort();
          const wasPresent = existingIds.includes(agentId);

          if (wasPresent && existingIds.length <= 1) {
            throw new ChannelAgentsModificationRefusedError(
              "Cannot remove the last agent from a space.",
            );
          }

          const remainingIds = wasPresent
            ? existingIds.filter((id) => id !== agentId)
            : existingIds;

          // Lock remaining agent profiles in ascending ID order to compute updated automatic name.
          const orderedNames: string[] = [];
          for (const id of remainingIds) {
            const profile = await profileStore.getWithin(
              transaction,
              actor,
              id,
            );
            if (profile) orderedNames.push(profile.name);
          }

          const [mapping] = await transaction
            .select({ threadId: intelligenceChannelMappings.threadId })
            .from(intelligenceChannelMappings)
            .where(
              and(
                eq(intelligenceChannelMappings.channelId, channelId),
                eq(intelligenceChannelMappings.userId, actor.id),
              ),
            )
            .limit(1);

          const nextName =
            orderedNames.length > 0 ? channelName(orderedNames) : row.name;

          if (wasPresent) {
            await transaction
              .delete(channelAgents)
              .where(
                and(
                  eq(channelAgents.channelId, channelId),
                  eq(channelAgents.agentId, agentId),
                ),
              );

            await transaction
              .update(channels)
              .set({ name: nextName, updatedAt: new Date() })
              .where(eq(channels.id, channelId));

            if (hooks.onAgentRemoved && mapping?.threadId) {
              await hooks.onAgentRemoved(transaction, {
                channelId,
                threadId: mapping.threadId,
                agentId,
                ownerUserId: actor.id,
              });
            }

            const members = await transaction
              .select({ userId: channelMemberships.userId })
              .from(channelMemberships)
              .where(eq(channelMemberships.channelId, channelId));
            const event: ChannelActivityEvent = {
              channelId,
              memberIds: members.map((member) => member.userId),
              lastMessage: null,
              lastMessageAt: null,
              lastMessageAgentId: null,
              agentIds: remainingIds,
              name: nextName,
            };
            await transaction.execute(
              sql`select pg_notify(${CHANNEL_ACTIVITY_TOPIC}, ${JSON.stringify(event)})`,
            );
          }

          return {
            removed: wasPresent,
            channel: {
              id: channelId,
              name: nextName,
              agentIds: remainingIds,
              threadId: mapping?.threadId ?? "",
              active: true,
              projectId: row.projectId,
              lastMessageAt: row.lastMessageAt,
              mainAgentId: row.mainAgentId,
            } satisfies AgentChannel,
          };
        },
        { isolationLevel: "read committed" },
      );

      const audit =
        typeof hooks.auditStore === "function"
          ? hooks.auditStore()
          : hooks.auditStore;
      if (updated.removed && audit) {
        await recordAuditEvent(audit, {
          eventType: "configuration.changed",
          targetType: "channel",
          targetId: channelId,
          payload: {
            actor: actor.id,
            change: "channel_agent_removed",
            channelId,
            agentId,
          },
        });
      }

      return updated.channel;
    },

    async setProject(actor, channelId, projectId) {
      await database.transaction(
        async (transaction) => {
          const [row] = await transaction
            .select({ starter: starterOf(channels.id) })
            .from(channels)
            .innerJoin(
              channelMemberships,
              and(
                eq(channelMemberships.channelId, channels.id),
                eq(channelMemberships.userId, actor.id),
              ),
            )
            .where(and(eq(channels.id, channelId), isNull(channels.deletedAt)));
          if (!row) throw new ChannelNotFoundError(channelId);
          if (row.starter !== actor.id)
            throw new ChannelMoveForbiddenError(channelId);

          if (projectId) {
            /*
             * PRIVATE PROJECTS (#409). A conversation may only be filed under a project the person
             * moving it can read: owner, member or administrator. Otherwise a stranger could file
             * their conversation into somebody's project and, with it, read its instructions on the
             * next turn. Same 404 as a project that does not exist.
             */
            const [project] = await transaction
              .select({ id: projects.id, ownerUserId: projects.ownerUserId })
              .from(projects)
              .where(eq(projects.id, projectId));
            if (!project) throw new ChannelProjectNotFoundError(projectId);
            if (actor.role !== "admin" && project.ownerUserId !== actor.id) {
              const [member] = await transaction
                .select({ userId: projectMembers.userId })
                .from(projectMembers)
                .where(
                  and(
                    eq(projectMembers.projectId, projectId),
                    eq(projectMembers.userId, actor.id),
                  ),
                )
                .limit(1);
              if (!member) throw new ChannelProjectNotFoundError(projectId);
            }
          }

          await transaction
            .update(channels)
            .set({ projectId, updatedAt: new Date() })
            .where(and(eq(channels.id, channelId), isNull(channels.deletedAt)));

          if (projectId) {
            const used = await transaction
              .select({ agentId: channelAgents.agentId })
              .from(channelAgents)
              .where(eq(channelAgents.channelId, channelId));
            if (used.length > 0)
              await transaction
                .insert(projectAgents)
                .values(
                  used.map((agent) => ({
                    projectId,
                    agentId: agent.agentId,
                    addedByUserId: actor.id,
                  })),
                )
                .onConflictDoNothing();
          }
        },
        { isolationLevel: "read committed" },
      );
      const channel = await store.get(actor, channelId);
      if (!channel) throw new ChannelNotFoundError(channelId);
      return channel;
    },

    async archive(actor, channelId) {
      const [row] = await database
        .select({ packageId: channels.packageId })
        .from(channels)
        .innerJoin(
          channelMemberships,
          and(
            eq(channelMemberships.channelId, channels.id),
            eq(channelMemberships.userId, actor.id),
          ),
        )
        .where(eq(channels.id, channelId))
        .limit(1);
      if (!row) throw new ChannelNotFoundError(channelId);
      if (row.packageId !== null) throw new ChannelPackageOwnedError(channelId);
      await database
        .update(channels)
        .set({
          // Keep the moment it was first put away; archiving twice is not a new fact.
          archivedAt: sql`coalesce(${channels.archivedAt}, now())`,
          updatedAt: new Date(),
        })
        .where(and(eq(channels.id, channelId), isNull(channels.deletedAt)));
      if (hooks.onEnded) {
        const mapped = await database
          .select({ threadId: intelligenceChannelMappings.threadId })
          .from(intelligenceChannelMappings)
          .where(eq(intelligenceChannelMappings.channelId, channelId));
        const group = await database
          .select({ threadId: groupBotThreads.threadId })
          .from(groupBotThreads)
          .where(eq(groupBotThreads.channelId, channelId));
        const threads = [
          ...new Set([...mapped, ...group].map((thread) => thread.threadId)),
        ];
        for (const threadId of threads) {
          await hooks.onEnded(database, { threadId, channelId });
        }
      }
    },

    async softDelete(actor, channelId, discardFailedStart = false) {
      return await database.transaction(
        async (transaction) => {
          const [row] = await transaction
            .select({ packageId: channels.packageId })
            .from(channels)
            .innerJoin(
              channelMemberships,
              and(
                eq(channelMemberships.channelId, channels.id),
                eq(channelMemberships.userId, actor.id),
              ),
            )
            .where(eq(channels.id, channelId));
          // Not a member, or no such channel: the same answer either way.
          if (!row) throw new ChannelNotFoundError(channelId);
          // Package channels are configuration; the sync that wrote them owns them.
          if (row.packageId !== null) {
            throw new ChannelPackageOwnedError(channelId);
          }
          // The guard on deletedAt is what makes a repeat call a no-op rather than a new stamp.
          const stamped = await transaction
            .update(channels)
            .set({ deletedAt: new Date(), updatedAt: new Date() })
            .where(and(eq(channels.id, channelId), isNull(channels.deletedAt)))
            .returning({
              id: channels.id,
              lastMessageAt: channels.lastMessageAt,
            });
          /*
           * And the rest of the no-op: a repeat changed nothing, so nothing is announced. Without
           * this, every repeat told every member again, and the route wrote another
           * `channel.deleted` row to an append-only trail for a deletion that had not happened.
           */
          if (stamped.length === 0) return false;

          // A failed start can delete its newly created, still-empty conversation.
          // Release only that account's matching claim, never a used tour.
          if (discardFailedStart && stamped[0]?.lastMessageAt === null) {
            await transaction
              .update(users)
              .set({
                preferences: sql`${users.preferences} - 'starterTourChannelId'`,
                updatedAt: new Date(),
              })
              .where(
                and(
                  eq(users.id, actor.id),
                  sql`${users.preferences}->>'starterTourChannelId' = ${channelId}`,
                ),
              );
          }

          // Read on this transaction, so the members told are the ones the channel had when it was
          // hidden. Soft leaves the membership rows in place, so this reads the same list a repeat
          // call would.
          const members = await transaction
            .select({ userId: channelMemberships.userId })
            .from(channelMemberships)
            .where(eq(channelMemberships.channelId, channelId));

          /*
           * Announced inside the transaction, so it is delivered on commit and a refused delete —
           * a channel the package owns, or one the caller is not in — announces nothing at all.
           *
           * Every member is told, because the deletion hides the channel for all of them: without
           * this, a second tab and a second replica keep rendering a row whose channel no longer
           * resolves until something else makes them refetch.
           */
          const event: ChannelActivityEvent = {
            channelId,
            memberIds: members.map((member) => member.userId),
            lastMessage: null,
            lastMessageAt: null,
            lastMessageAgentId: null,
            deleted: true,
          };
          await transaction.execute(
            sql`select pg_notify(${CHANNEL_ACTIVITY_TOPIC}, ${JSON.stringify(event)})`,
          );
          /*
           * What hung off the conversation goes with it, inside this transaction: a soft delete keeps
           * the row, so nothing else would ever collect it.
           */
          if (hooks.onDeleted) {
            /*
             * EVERY THREAD OF THE CHANNEL, not the first mapping. A channel can have one mapping
             * per member and one thread per Bot in a group; `.limit(1)` left every other member's
             * search copy behind after the channel was gone.
             */
            const mapped = await transaction
              .select({ threadId: intelligenceChannelMappings.threadId })
              .from(intelligenceChannelMappings)
              .where(eq(intelligenceChannelMappings.channelId, channelId));
            const group = await transaction
              .select({ threadId: groupBotThreads.threadId })
              .from(groupBotThreads)
              .where(eq(groupBotThreads.channelId, channelId));
            const threads = [
              ...new Set(
                [...mapped, ...group].map((thread) => thread.threadId),
              ),
            ];
            for (const threadId of threads) {
              await hooks.onDeleted(transaction, { threadId, channelId });
              await hooks.onEnded?.(transaction, { threadId, channelId });
            }
          }
          return true;
        },
        { isolationLevel: "read committed" },
      );
    },

    recordActivity(actor, channelId, activity, source) {
      return database.transaction(
        async (transaction) => {
          const [membership] = await transaction
            .select({ channelId: channelMemberships.channelId })
            .from(channelMemberships)
            // Joined rather than checked on the membership alone, so a deleted channel is refused
            // too. `get` and `list` filter on `deleted_at`, so without this a client holding a stale
            // roster row can bump `last_message` on a channel nobody can see and announce it to
            // every member, each of whom refetches their roster for an invisible row.
            .innerJoin(
              channels,
              and(
                eq(channels.id, channelMemberships.channelId),
                isNull(channels.deletedAt),
              ),
            )
            .where(
              and(
                eq(channelMemberships.channelId, channelId),
                eq(channelMemberships.userId, actor.id),
              ),
            );
          // Not a member, no such channel, or a deleted one: the same answer every way, so belonging
          // to a channel is not something an outsider can probe for.
          if (!membership) throw new ChannelNotFoundError(channelId);

          if (activity.agentId !== null) {
            const [linked] = await transaction
              .select({ agentId: channelAgents.agentId })
              .from(channelAgents)
              .where(
                and(
                  eq(channelAgents.channelId, channelId),
                  eq(channelAgents.agentId, activity.agentId),
                ),
              );
            if (!linked) throw new AgentNotFoundError(activity.agentId);
          }

          // A person's message and the agent's reply are reported separately, so they can arrive out
          // of order. Only move forwards, except to enrich the same source's placeholder.
          // The source, timestamp and text comparison is atomic across server replicas.
          const safeText =
            hooks.redactText && activity.text
              ? await hooks.redactText({
                  ownerUserId: actor.id,
                  agentId: activity.agentId,
                  text: activity.text,
                })
              : activity.text;
          const lastMessage = previewOf(safeText);
          const applied = await transaction
            .update(channels)
            .set({
              lastMessage,
              lastMessageSourceId: source?.id ?? null,
              lastMessageAt: activity.at,
              lastMessageAgentId: activity.agentId,
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(channels.id, channelId),
                or(
                  isNull(channels.lastMessageAt),
                  lt(channels.lastMessageAt, activity.at),
                  source?.enrichFrom !== undefined
                    ? and(
                        eq(channels.lastMessageAt, activity.at),
                        eq(channels.lastMessageSourceId, source.id),
                        eq(channels.lastMessage, previewOf(source.enrichFrom)),
                        ne(channels.lastMessage, lastMessage),
                        activity.agentId === null
                          ? isNull(channels.lastMessageAgentId)
                          : eq(channels.lastMessageAgentId, activity.agentId),
                      )
                    : undefined,
                ),
              ),
            )
            .returning({ id: channels.id });

          /*
           * A person's first words are what the conversation is called until it is named.
           *
           * Written whether or not the line above moved: a person's message reported after the Bot's
           * reply is stale as the last message and is still the first thing they said. Only while
           * there is none, so the first to arrive keeps it.
           */
          const opening = activity.agentId === null ? openingOf(safeText) : "";
          const opened =
            opening.length > 0 &&
            (
              await transaction
                .update(channels)
                .set({ opening })
                .where(
                  and(eq(channels.id, channelId), isNull(channels.opening)),
                )
                .returning({ id: channels.id })
            ).length > 0;

          // Nothing changed, so there is nothing to announce: a stale report is not news.
          if (applied.length === 0 && !opened) return;

          const members = await transaction
            .select({ userId: channelMemberships.userId })
            .from(channelMemberships)
            .where(eq(channelMemberships.channelId, channelId));
          const memberIds = members.map((member) => member.userId);

          // Announced inside the transaction, so it is delivered on commit and a write that rolls
          // back is never announced. The payload carries the members because the writer has already
          // resolved them; NOTIFY caps at 8000 bytes, which a 200-character preview and a first line
          // no longer than it leave room in.
          if (applied.length > 0) {
            const event: ChannelActivityEvent = {
              channelId,
              memberIds,
              lastMessage,
              lastMessageAt: activity.at.toISOString(),
              lastMessageAgentId: activity.agentId,
              ...(activity.agentId !== null
                ? {
                    firstLine: firstPlainLine(safeText, MAX_ACTIVITY_GRAPHEMES),
                  }
                : {}),
            };
            await transaction.execute(
              sql`select pg_notify(${CHANNEL_ACTIVITY_TOPIC}, ${JSON.stringify(event)})`,
            );
          }
          // On its own event, like a summary: it patches one field, and a stale message must not
          // carry its preview onto the row.
          if (opened) {
            const event: ChannelActivityEvent = {
              channelId,
              memberIds,
              lastMessage: null,
              lastMessageAt: null,
              lastMessageAgentId: null,
              opening,
            };
            await transaction.execute(
              sql`select pg_notify(${CHANNEL_ACTIVITY_TOPIC}, ${JSON.stringify(event)})`,
            );
          }
        },
        { isolationLevel: "read committed" },
      );
    },

    async signalBusy(threadId, busy, turnId) {
      // The channel this thread is shown in, if any. A scratch thread maps to nothing, so a hop
      // running there signals nowhere and the branch below returns without announcing.
      const [mapped] = await database
        .select({
          channelId: intelligenceChannelMappings.channelId,
          userId: intelligenceChannelMappings.userId,
        })
        .from(intelligenceChannelMappings)
        .where(eq(intelligenceChannelMappings.threadId, threadId))
        .limit(1);
      if (!mapped) return;
      await announceWork(
        mapped.channelId,
        { threadId, userId: mapped.userId },
        busy,
        turnId,
      );
    },

    async signalWork(threadId) {
      const [mapped] = await database
        .select({
          channelId: intelligenceChannelMappings.channelId,
          userId: intelligenceChannelMappings.userId,
        })
        .from(intelligenceChannelMappings)
        .where(eq(intelligenceChannelMappings.threadId, threadId))
        .limit(1);
      if (!mapped) return;
      await announceWork(mapped.channelId, { threadId, userId: mapped.userId });
    },

    async signalChannelBusy(actor, channelId, busy, turnId) {
      const [membership] = await database
        .select({
          userId: channelMemberships.userId,
          threadId: intelligenceChannelMappings.threadId,
        })
        .from(channelMemberships)
        .innerJoin(
          channels,
          and(
            eq(channels.id, channelMemberships.channelId),
            isNull(channels.deletedAt),
          ),
        )
        // The caller's own thread for the channel, which is the one their hops are offered from.
        .leftJoin(
          intelligenceChannelMappings,
          and(
            eq(
              intelligenceChannelMappings.channelId,
              channelMemberships.channelId,
            ),
            eq(intelligenceChannelMappings.userId, channelMemberships.userId),
          ),
        )
        .where(
          and(
            eq(channelMemberships.channelId, channelId),
            eq(channelMemberships.userId, actor.id),
          ),
        )
        .limit(1);
      // Not a member, no such channel, or a deleted one: the same refusal every way, so belonging
      // to a channel is not something an outsider can probe for.
      if (!membership) throw new ChannelNotFoundError(channelId);

      await announceWork(
        channelId,
        membership.threadId
          ? { threadId: membership.threadId, userId: membership.userId }
          : null,
        busy,
        turnId,
      );
    },

    workIn: (actor, list) =>
      workIn(
        database,
        list.map((channel) => ({ ...channel, userId: actor.id })),
      ),
  };
  return store;
}

export class ChannelNotFoundError extends Error {
  constructor(id: string) {
    super(`Channel ${id} was not found.`);
    this.name = "ChannelNotFoundError";
  }
}

/** A member asked to rename a conversation somebody else started. */
export class ChannelNotOwnerError extends Error {
  constructor(id: string) {
    super(`Channel ${id} was started by somebody else.`);
    this.name = "ChannelNotOwnerError";
  }
}

/** A space's agent roster cannot be changed (main 1:1, messaging/customer channel, last agent, or cap exceeded). */
class ChannelAgentsModificationRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChannelAgentsModificationRefusedError";
  }
}

/** A conversation was pointed at a project that does not exist. */
export class ChannelProjectNotFoundError extends Error {
  constructor(id: string) {
    super(`Project ${id} was not found.`);
    this.name = "ChannelProjectNotFoundError";
  }
}

/** A member asked to move a conversation somebody else started. */
export class ChannelMoveForbiddenError extends Error {
  constructor(id: string) {
    super(`Channel ${id} was started by somebody else.`);
    this.name = "ChannelMoveForbiddenError";
  }
}

export class ChannelPackageOwnedError extends Error {
  constructor(id: string) {
    super(`Channel ${id} is defined by the deployment package.`);
    this.name = "ChannelPackageOwnedError";
  }
}

type ChannelInputParseResult =
  | {
      ok: true;
      value: {
        agentIds: string[];
        projectId: string | null;
        /** The name the person gave the conversation at creation (`#98`, fatia 2). */
        title: string | null;
      };
    }
  | { ok: false; error: string };

type ChannelInputObject = {
  agentIds?: unknown;
  projectId?: unknown;
  title?: unknown;
};

/** How long a name a person gives a conversation may be: the same cap the naming sweep keeps to. */
export const MAX_CHOSEN_TITLE_GRAPHEMES = MAX_TITLE_GRAPHEMES;

/**
 * A rename's body: `{ title }`, one line. Blank or null clears the name, so the conversation goes
 * back to the summary it was given.
 */
export function parseTitleInput(
  input: unknown,
): { ok: true; title: string | null } | { ok: false; error: string } {
  if (!isChannelInputObject(input) || !("title" in input)) {
    return { ok: false, error: "Send the new name as title." };
  }
  const { title } = input as { title: unknown };
  if (title === null) return { ok: true, title: null };
  if (typeof title !== "string") {
    return { ok: false, error: "The name must be text." };
  }
  // The roster draws one line, so a pasted newline or tab becomes a space here rather than there.
  const line = oneLine(title, Number.MAX_SAFE_INTEGER);
  if (!line) return { ok: true, title: null };
  if (
    Array.from(new Intl.Segmenter().segment(line)).length >
    MAX_CHOSEN_TITLE_GRAPHEMES
  ) {
    return {
      ok: false,
      error: `Keep the name to ${MAX_CHOSEN_TITLE_GRAPHEMES} characters or fewer.`,
    };
  }
  return { ok: true, title: line };
}

/** Maximum number of agents allowed in a single space (#743). */
const MAX_CHANNEL_AGENTS = 20;

function parseAddChannelAgentsInput(
  input: unknown,
): { ok: true; value: { agentIds: string[] } } | { ok: false; error: string } {
  if (!isChannelInputObject(input)) {
    return { ok: false, error: "Channel input must be a JSON object." };
  }
  if (!Array.isArray(input.agentIds) || input.agentIds.length === 0) {
    return { ok: false, error: "Agent IDs must be a non-empty array." };
  }
  if (input.agentIds.length > MAX_CHANNEL_AGENTS) {
    return {
      ok: false,
      error: `A space can have at most ${MAX_CHANNEL_AGENTS} agents.`,
    };
  }
  const agentIds: string[] = [];
  for (const agentId of input.agentIds) {
    if (typeof agentId !== "string" || agentId.trim().length === 0) {
      return { ok: false, error: "Agent IDs must be non-empty strings." };
    }
    agentIds.push(agentId.trim());
  }
  const unique = Array.from(new Set(agentIds)).sort();
  return { ok: true, value: { agentIds: unique } };
}

export function parseChannelInput(input: unknown): ChannelInputParseResult {
  if (!isChannelInputObject(input)) {
    return { ok: false, error: "Channel input must be a JSON object." };
  }

  if (!Array.isArray(input.agentIds) || input.agentIds.length === 0) {
    return { ok: false, error: "Agent IDs must be a non-empty array." };
  }

  if (input.agentIds.length > MAX_CHANNEL_AGENTS) {
    return {
      ok: false,
      error: `A space can have at most ${MAX_CHANNEL_AGENTS} agents.`,
    };
  }

  const agentIds: string[] = [];
  for (const agentId of input.agentIds) {
    if (typeof agentId !== "string" || agentId.trim().length === 0) {
      return { ok: false, error: "Agent IDs must be non-empty strings." };
    }
    agentIds.push(agentId.trim());
  }

  if (new Set(agentIds).size !== agentIds.length) {
    return { ok: false, error: "Agent IDs must be unique." };
  }

  /*
   * A conversation belongs to at most one project, and the project is optional. `null` and an
   * absent field both mean "no project"; anything else has to be a non-empty id, because a blank
   * string would reach a foreign key and answer 500 instead of a 400.
   */
  let projectId: string | null = null;
  if (input.projectId !== undefined && input.projectId !== null) {
    if (
      typeof input.projectId !== "string" ||
      input.projectId.trim().length === 0
    )
      return { ok: false, error: "Project ID must be a non-empty string." };
    projectId = input.projectId.trim();
  }

  /*
   * AN OPTIONAL NAME, SET AT CREATION (#98, fatia 2). Creating a subject used to be two calls —
   * `POST /` then `PUT /:id/title` — so a failure of the second left a conversation with no name,
   * indistinguishable from the main one in the sidebar. Accepting the name here writes it in the
   * same transaction as the channel, and there is no window in which it is nameless.
   *
   * Validated with the SAME rule a rename uses (`parseTitleInput`), so a name that `PUT
   * /:id/title` would refuse is refused here too, at the moment of creation, rather than stored
   * and then rejected.
   */
  let title: string | null = null;
  if (input.title !== undefined && input.title !== null) {
    const parsedTitle = parseTitleInput({ title: input.title });
    if (!parsedTitle.ok) return { ok: false, error: parsedTitle.error };
    title = parsedTitle.title;
  }

  return {
    ok: true,
    value: { agentIds: agentIds.sort(), projectId, title },
  };
}

function isChannelInputObject(input: unknown): input is ChannelInputObject {
  return typeof input === "object" && input !== null && !Array.isArray(input);
}

type ActivityInputParseResult =
  | { ok: true; value: ChannelActivity }
  | { ok: false; error: string };

/**
 * Parse a reported message.
 *
 * `at` comes from the client that saw the message, because only it knows when the message arrived,
 * and it may say when, but not later than now. The store compares it against what is stored and
 * only ever moves forwards, and that guard is shared with every other clock in the deployment:
 * the routine runner's, a relayed handoff answer's, every other member's browser. A browser whose
 * clock ran seven minutes ahead used to stamp the row seven minutes into the future, and it was
 * not that report that got lost — every correct one for the next seven minutes was, silently: a
 * routine's reply landed in the thread and never on the roster. Clamped rather than refused,
 * because clocks are a little ahead all the time and a report a second early is still the report.
 * A stamp in the past is kept as it is, so a person's message and the reply, reported separately
 * by the same clock, still land in the order that clock saw them.
 */
/**
 * The body of `POST /:channelId/busy`: the flag, and the turn it is about when the caller names one.
 *
 * `turnId` is optional so an older browser keeps working; when it is present it must be the shape
 * this deployment publishes, and a bad one is refused rather than dropped — a caller that believes
 * it named a turn and did not would hide the wrong band on somebody else's screen.
 */
export function parseBusyInput(
  body: unknown,
):
  | { ok: true; value: { busy: boolean; turnId?: string } }
  | { ok: false; error: string } {
  const parsed = body as { busy?: unknown; turnId?: unknown } | null;
  if (typeof parsed?.busy !== "boolean") {
    return { ok: false, error: "busy must be true or false" };
  }
  if (parsed.turnId !== undefined && !isTurnId(parsed.turnId)) {
    return {
      ok: false,
      error: "turnId must match [A-Za-z0-9_-] and be at most 64 characters",
    };
  }
  return {
    ok: true,
    value: {
      busy: parsed.busy,
      ...(parsed.turnId === undefined ? {} : { turnId: parsed.turnId }),
    },
  };
}

export function parseActivityInput(
  input: unknown,
  /** The server's own clock, injectable so a test can be about a specific gap. */
  now: Date = new Date(),
): ActivityInputParseResult {
  if (!isChannelInputObject(input)) {
    return { ok: false, error: "Activity must be a JSON object." };
  }
  const object = input as { text?: unknown; agentId?: unknown; at?: unknown };

  if (typeof object.text !== "string" || object.text.trim().length === 0) {
    return { ok: false, error: "Text is required." };
  }
  if (object.agentId !== null && typeof object.agentId !== "string") {
    return { ok: false, error: "Agent ID must be a string or null." };
  }
  if (
    typeof object.agentId === "string" &&
    object.agentId.trim().length === 0
  ) {
    return { ok: false, error: "Agent ID must be a string or null." };
  }
  if (typeof object.at !== "string") {
    return { ok: false, error: "Timestamp is required." };
  }
  const reported = new Date(object.at);
  if (Number.isNaN(reported.getTime())) {
    return { ok: false, error: "Timestamp must be an ISO-8601 date." };
  }
  const at = reported.getTime() > now.getTime() ? now : reported;

  return {
    ok: true,
    value: {
      agentId:
        typeof object.agentId === "string" ? object.agentId.trim() : null,
      at,
      text: object.text,
    },
  };
}

export function createChannelRoutes(
  store: ChannelStore,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
  /** Absent in tests and wherever live updates are not wanted; the routes still work without it. */
  events?: ChannelEventHub,
  /** Where a channel's removal is written. Absent in tests that do not care about the trail. */
  auditStore?: AuditStore,
  preferences?: Pick<UserPreferencesStore, "claimStarterTour">,
  /**
   * The emoji on a conversation's messages (#474). Absent, nothing is cleaned on delete, which is
   * all this needs: the reaction routes for a group live on this store's own `/reactions` handlers,
   * and the store they read is passed separately. This one exists for the delete path, which has to
   * take a conversation's reactions with it. Appended last, for the positional reason `createApp`'s
   * parameters record.
   */
  reactions?: Pick<Reactions, "forget">,
  /** Per-conversation goal auto-continuation state (#704). Defaults to an in-memory CAS store when absent. */
  goalGaps?: PersistentGoalGapStore,
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  const goalGapStore = goalGaps ?? createPersistentGoalGapStore();

  /**
   * Write the one audit row this file ever writes, tolerantly.
   *
   * Mirrors `record` in agents/routes.ts: never fatal, because the channel is already hidden and the
   * caller has already been told so by the time this runs. A trail that is briefly unavailable is
   * not a reason to report a failure that did not happen.
   *
   * Reached only after `softDelete` resolves, so a refused delete — a channel the package owns, or
   * one the caller is not in — writes nothing. The trail records acts, not attempts.
   */
  const recordDeleted = async (
    context: Context<{ Variables: AppVariables }>,
    channelId: string,
  ): Promise<void> => {
    if (!auditStore) return;
    const actor = context.var.actor;
    try {
      await recordAuditEvent(auditStore, {
        eventType: "channel.deleted",
        targetType: "channel",
        targetId: channelId,
        /*
         * Attributed, including in single-user mode.
         *
         * The other audited surfaces drop this id when the actor is the local development one, on
         * the grounds that `audit_events.actor_user_id` has a foreign key into `users` that it would
         * violate. It has no foreign key, and `initializeDevActorUser` writes that row at start-up
         * anyway, so neither half of the reason holds. It matters here more than most: single-user
         * is the mode `.env.example` ships switched on, so an unattributed row is what a fork sees
         * by default, and "somebody deleted this conversation" is the whole point of the row.
         */
        actorUserId: actor.id,
        // Named rather than implied: the channel row and its thread are still there, and a later
        // hard delete would be a different fact about the same channel.
        payload: { mechanism: "soft" },
      });
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "channel-audit-write-failed",
          eventType: "channel.deleted",
          channelId,
          error: String(error),
        }),
      );
    }
  };

  // Before `/:channelId`, or "events" is read as a channel id.
  if (events) {
    routes.get(
      "/events",
      requireUser,
      upgradeWebSocket((context) => {
        // Resolved at upgrade, not per message: the connection belongs to whoever authenticated it,
        // and nothing it later sends can change that.
        const { id: userId } = context.var.actor;
        const deviceId = trustedRemoteDevice(context.req.raw);
        let detach = () => {};
        let unregister = () => {};
        return {
          onOpen: (_event, ws) => {
            if (deviceId) unregister = registerRemoteSocket(deviceId, ws);
            detach = events.register(userId, (payload) => ws.send(payload));
          },
          onClose: () => {
            unregister();
            detach();
          },
          onError: () => {
            unregister();
            detach();
          },
        };
      }),
    );
  }

  routes.post("/", requireUser, async (context) => {
    const parsed = parseChannelInput(
      await context.req.json().catch(() => null),
    );
    if (!parsed.ok) return context.json({ error: parsed.error }, 400);

    try {
      const channel = await store.create(
        context.var.actor,
        parsed.value.agentIds,
        undefined,
        parsed.value.projectId,
        parsed.value.title,
      );
      if (
        preferences &&
        channel.agentIds.length === 1 &&
        isStarterTourAgent(channel.agentIds[0] ?? "")
      ) {
        try {
          await preferences.claimStarterTour(context.var.actor.id, channel.id);
        } catch (error) {
          // Creation already succeeded. A preference failure must not invite a duplicate retry.
          console.error(
            JSON.stringify({
              type: "starter-tour-claim-failed",
              channelId: channel.id,
              error: String(error),
            }),
          );
        }
      }
      return context.json({ channel: channelDto(channel) }, 201);
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.get("/", requireUser, async (context) => {
    try {
      const url = new URL(context.req.url);
      /*
       * Parsed strictly, not coerced: `Number.parseInt` reads `"12abc"` as 12 and `"3.9"`
       * as 3, so a typo silently returned the wrong page. A run of digits is clamped into
       * range like the store already does; anything else is a 400 naming the parameter.
       */
      const parsed = parsePageLimit(
        url.searchParams.get("limit"),
        MAX_CHANNEL_PAGE,
      );
      if (!parsed.ok) return context.json({ error: parsed.error }, 400);
      const page = await store.list(context.var.actor, {
        ...(url.searchParams.get("cursor")
          ? { cursor: url.searchParams.get("cursor") as string }
          : {}),
        ...(parsed.limit !== undefined ? { limit: parsed.limit } : {}),
      });

      /*
       * What each row is waiting on, read with the page rather than left to the socket. A busy
       * flag that only ever arrived as an event was gone on every reload, so a conversation a Bot
       * was still answering in looked finished to anybody who refreshed.
       */
      const work = await store.workIn(context.var.actor, page.channels);
      return context.json({
        channels: page.channels.map((channel) =>
          channelSummaryDto(channel, work.get(channel.id) ?? []),
        ),
        nextCursor: page.nextCursor,
      });
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.post("/:channelId/activity", requireUser, async (context) => {
    const parsed = parseActivityInput(
      await context.req.json().catch(() => null),
    );
    if (!parsed.ok) return context.json({ error: parsed.error }, 400);
    // A whitespace channel id would reach the store and answer 500 on some backends instead of
    // a 400 for a malformed call.
    const channelId = context.req.param("channelId");
    if (!channelId.trim()) {
      return context.json({ error: "A channel id is required." }, 400);
    }

    try {
      await store.recordActivity(context.var.actor, channelId, parsed.value);
      if (parsed.value.agentId === null) {
        await goalGapStore.onHumanMessage(channelId).catch(() => undefined);
      }
      return context.body(null, 204);
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.post("/:channelId/busy", requireUser, async (context) => {
    const input = parseBusyInput(await context.req.json().catch(() => null));
    if (!input.ok) return context.json({ error: input.error }, 400);
    if (!context.req.param("channelId").trim()) {
      return context.json({ error: "A channel id is required." }, 400);
    }

    try {
      await store.signalChannelBusy(
        context.var.actor,
        context.req.param("channelId"),
        input.value.busy,
        input.value.turnId,
      );
      return context.body(null, 204);
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.put("/:channelId/pin", requireUser, async (context) => {
    const body = await context.req.json().catch(() => null);
    if (!isChannelInputObject(body)) {
      return context.json({ error: "Pin input must be a JSON object." }, 400);
    }
    const { pinned } = body as { pinned?: unknown };
    if (typeof pinned !== "boolean") {
      return context.json({ error: "Pinned must be true or false." }, 400);
    }

    try {
      await store.setPinned(
        context.var.actor,
        context.req.param("channelId"),
        pinned,
      );
      return context.json({ pinned });
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.patch("/:channelId/goal", requireUser, async (context) => {
    const body = (await context.req.json().catch(() => null)) as {
      goal?: unknown;
    } | null;
    if (
      !body ||
      !(body.goal === null || typeof body.goal === "string") ||
      (typeof body.goal === "string" && Array.from(body.goal).length > 500)
    )
      return context.json(
        { error: "Goal must be null or at most 500 characters." },
        400,
      );
    const goal =
      typeof body.goal === "string" ? body.goal.trim() || null : null;
    try {
      await store.setGoal(
        context.var.actor,
        context.req.param("channelId"),
        goal,
      );
      return context.json({ goal });
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.put("/:channelId/goal", requireUser, async (context) => {
    const body = (await context.req.json().catch(() => null)) as {
      goal?: unknown;
      status?: unknown;
    } | null;
    const goalOk =
      body !== null &&
      (body.goal === null || typeof body.goal === "string") &&
      (typeof body.goal !== "string" || Array.from(body.goal).length <= 500);
    const statusOk = body?.status === "open" || body?.status === "done";
    if (!goalOk || !statusOk)
      return context.json(
        {
          error:
            "Goal must be null or at most 500 characters, and status must be open or done.",
        },
        400,
      );
    const goal =
      typeof body.goal === "string" ? body.goal.trim() || null : null;
    const status: "open" | "done" = body.status === "done" ? "done" : "open";
    if (status === "done" && !goal)
      return context.json(
        { error: "A goal needs text before it can be concluded." },
        400,
      );
    try {
      const saved = await store.setGoalState(
        context.var.actor,
        context.req.param("channelId"),
        goal,
        status,
      );
      return context.json({
        goal: saved.goal,
        status: saved.goalStatus,
        completedAt: saved.goalCompletedAt?.toISOString() ?? null,
        completedBy: saved.goalCompletedBy,
      });
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  // Goal auto-continuation state & controls (#704), gated by channel membership.
  routes.get("/:channelId/goal/state", requireUser, async (context) => {
    const channelId = context.req.param("channelId");
    try {
      const channel = await store.get(context.var.actor, channelId);
      if (!channel) {
        return context.json({ error: "Couldn't find that conversation." }, 404);
      }
      return context.json(await goalGapStore.getState(channelId));
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.patch("/:channelId/goal/state", requireUser, async (context) => {
    const channelId = context.req.param("channelId");
    const body = (await context.req.json().catch(() => null)) as {
      enabled?: unknown;
      paused?: unknown;
      criteria?: unknown;
      subGoals?: unknown;
    } | null;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return context.json(
        { error: "Goal state patch must be a JSON object." },
        400,
      );
    }
    if (body.enabled !== undefined && typeof body.enabled !== "boolean") {
      return context.json({ error: "enabled must be a boolean." }, 400);
    }
    if (body.paused !== undefined && typeof body.paused !== "boolean") {
      return context.json({ error: "paused must be a boolean." }, 400);
    }
    const patch: Parameters<PersistentGoalGapStore["updateSettings"]>[1] = {};
    if (typeof body.enabled === "boolean") patch.enabled = body.enabled;
    if (typeof body.paused === "boolean") patch.paused = body.paused;
    if (body.criteria !== undefined) {
      if (!Array.isArray(body.criteria) || body.criteria.length > 50) {
        return context.json(
          { error: "criteria must be an array of at most 50 items." },
          400,
        );
      }
      const validatedCriteria: NonNullable<typeof patch.criteria> = [];
      for (const item of body.criteria) {
        if (!item || typeof item !== "object" || Array.isArray(item)) {
          return context.json(
            {
              error: "Each criterion must be an object with id, text, and met.",
            },
            400,
          );
        }
        const c = item as { id?: unknown; text?: unknown; met?: unknown };
        if (
          typeof c.id !== "string" ||
          !c.id.trim() ||
          c.id.length > 100 ||
          typeof c.text !== "string" ||
          !c.text.trim() ||
          c.text.length > 500 ||
          typeof c.met !== "boolean"
        ) {
          return context.json(
            {
              error:
                "Each criterion must have non-empty id, text (<= 500 chars), and boolean met.",
            },
            400,
          );
        }
        validatedCriteria.push({
          id: c.id.trim(),
          text: c.text.trim(),
          met: c.met,
        });
      }
      patch.criteria = validatedCriteria;
    }
    if (body.subGoals !== undefined) {
      if (!Array.isArray(body.subGoals) || body.subGoals.length > 50) {
        return context.json(
          { error: "subGoals must be an array of at most 50 items." },
          400,
        );
      }
      const validatedSubGoals: NonNullable<typeof patch.subGoals> = [];
      for (const item of body.subGoals) {
        if (!item || typeof item !== "object" || Array.isArray(item)) {
          return context.json(
            {
              error:
                "Each subGoal must be an object with id, title, and status.",
            },
            400,
          );
        }
        const s = item as { id?: unknown; title?: unknown; status?: unknown };
        if (
          typeof s.id !== "string" ||
          !s.id.trim() ||
          s.id.length > 100 ||
          typeof s.title !== "string" ||
          !s.title.trim() ||
          s.title.length > 500 ||
          (s.status !== "open" && s.status !== "done")
        ) {
          return context.json(
            {
              error:
                "Each subGoal must have non-empty id, title (<= 500 chars), and status 'open' or 'done'.",
            },
            400,
          );
        }
        validatedSubGoals.push({
          id: s.id.trim(),
          title: s.title.trim(),
          status: s.status,
        });
      }
      patch.subGoals = validatedSubGoals;
    }
    try {
      const channel = await store.get(context.var.actor, channelId);
      if (!channel) {
        return context.json({ error: "Couldn't find that conversation." }, 404);
      }
      return context.json(await goalGapStore.updateSettings(channelId, patch));
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.post("/:channelId/goal/stop", requireUser, async (context) => {
    const channelId = context.req.param("channelId");
    try {
      const channel = await store.get(context.var.actor, channelId);
      if (!channel) {
        return context.json({ error: "Couldn't find that conversation." }, 404);
      }
      return context.json(await goalGapStore.stop(channelId));
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.post("/:channelId/goal/pause", requireUser, async (context) => {
    const channelId = context.req.param("channelId");
    try {
      const channel = await store.get(context.var.actor, channelId);
      if (!channel) {
        return context.json({ error: "Couldn't find that conversation." }, 404);
      }
      return context.json(await goalGapStore.pause(channelId));
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.post("/:channelId/goal/resume", requireUser, async (context) => {
    const channelId = context.req.param("channelId");
    try {
      const channel = await store.get(context.var.actor, channelId);
      if (!channel) {
        return context.json({ error: "Couldn't find that conversation." }, 404);
      }
      return context.json(await goalGapStore.resume(channelId));
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.put("/:channelId/title", requireUser, async (context) => {
    const parsed = parseTitleInput(await context.req.json().catch(() => null));
    if (!parsed.ok) return context.json({ error: parsed.error }, 400);

    try {
      const summary = await store.rename(
        context.var.actor,
        context.req.param("channelId"),
        parsed.title,
      );
      return context.json({ summary });
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.post("/:channelId/agents", requireUser, async (context) => {
    const parsed = parseAddChannelAgentsInput(
      await context.req.json().catch(() => null),
    );
    if (!parsed.ok) return context.json({ error: parsed.error }, 400);

    try {
      const channel = await store.addAgents(
        context.var.actor,
        context.req.param("channelId"),
        parsed.value.agentIds,
      );
      return context.json({ channel: channelDto(channel) });
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.delete("/:channelId/agents/:agentId", requireUser, async (context) => {
    try {
      const channel = await store.removeAgent(
        context.var.actor,
        context.req.param("channelId"),
        context.req.param("agentId"),
      );
      return context.json({ channel: channelDto(channel) });
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  /**
   * Group a conversation under a project, or take it out (`projectId: null`).
   *
   * Only the person who started the conversation may move it. Being the project's owner or an
   * administrator does not: a project groups work, it does not take somebody else's conversation.
   * What the conversation is, who is in it and what was said are unchanged; entering a project also
   * adds the Bots it already uses to the project's advisory roster.
   */
  /*
   * THE WHOLE ROSTER IN ONE PRESS (#461, C1).
   *
   * Registered before the `/:channelId` routes, and on a path of its own rather than as a query on
   * one: every `/:channelId` route here takes a channel, and "read-all" is not one. The test below
   * holds the two apart so a later `put("/:channelId")` cannot quietly swallow this path.
   *
   * Answers with the count, because the person pressing it is owed the proof that the dot went out;
   * 0 is a valid answer and means it was already clear.
   */
  routes.put("/read-all", requireUser, async (context) => {
    try {
      const marked = await store.markAllRead(context.var.actor);
      return context.json({ marked });
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.put("/:channelId/read", requireUser, async (context) => {
    try {
      await store.markRead(context.var.actor, context.req.param("channelId"));
      return context.body(null, 204);
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.delete("/:channelId", requireUser, async (context) => {
    const channelId = context.req.param("channelId");
    try {
      const deleted = await store.softDelete(
        context.var.actor,
        channelId,
        context.req.query("discardFailedStart") === "true",
      );
      /*
       * A DELETED CONVERSATION TAKES ITS REACTIONS (#474 review). Only the one-Bot path was cleaning
       * them up; a group kept every emoji on messages nobody can reach any more, and the rows were
       * unreachable garbage for ever. The same cleanup the thread path runs, on this conversation's
       * kind — and only when a delete actually happened, so a repeat is still a no-op.
       */
      if (deleted !== false) {
        await reactions
          ?.forget({ kind: "channel", channelId })
          .catch(() => undefined);
        await recordDeleted(context, channelId);
      }
      return context.body(null, 204);
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  /*
   * THE CONVERSATION A BOT "LIVES" IN (§ CHAT-MAIN, CEO 15/11).
   *
   * Opens the agent into one conversation, always the same one, creating it the first time. This is
   * the only place that decides it: the screen asks here instead of making a new conversation, and a
   * delegation that names no conversation goes through the same `direct()`.
   *
   * REGISTERED BEFORE `/:channelId`, or the shorter route would take `main` for an id.
   */
  /**
   * The messages of the conversations this person can see. The query is required; an absent or
   * blank one is an empty answer rather than a scan of everything.
   */
  routes.get("/search", requireUser, async (context) => {
    try {
      const url = new URL(context.req.url);
      const query = (url.searchParams.get("q") ?? "").trim().slice(0, 200);
      if (!query) return context.json({ results: [], nextCursor: null });
      const rawLimit = url.searchParams.get("limit");
      const parsedLimit =
        rawLimit === null ? undefined : Number.parseInt(rawLimit, 10);
      if (
        parsedLimit !== undefined &&
        (!Number.isInteger(parsedLimit) || parsedLimit < 1)
      )
        return context.json({ error: "limit must be a positive integer" }, 400);
      const page = await store.search(context.var.actor, query, {
        ...(url.searchParams.get("cursor")
          ? { cursor: url.searchParams.get("cursor") as string }
          : {}),
        ...(parsedLimit !== undefined
          ? { limit: Math.min(parsedLimit, MAX_CHANNEL_SEARCH) }
          : {}),
      });
      return context.json({
        results: page.results.map((result) => ({
          ...result,
          createdAt: result.createdAt.toISOString(),
        })),
        nextCursor: page.nextCursor,
      });
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  /*
   * The main conversation's execution cards (#327): one row per routine firing, newest first, with
   * the execution conversation to open. The run row is the card; no duplicate message is written.
   * `before` is an opaque cursor from the previous page, and the endpoint is read-only.
   */
  /*
   * The main conversation's execution cards (#327): one row per routine firing, newest first, with
   * the execution conversation to open. The run row is the card; no duplicate message is written.
   * `before` is an opaque cursor from the previous page, and the endpoint is read-only.
   */
  routes.get("/:agentId/main/runs", requireUser, async (context) => {
    try {
      const page = await store.mainRuns(
        context.var.actor,
        context.req.param("agentId"),
        {
          ...(context.req.query("before")
            ? { before: context.req.query("before") }
            : {}),
          ...(context.req.query("limit")
            ? { limit: Number.parseInt(context.req.query("limit") ?? "", 10) }
            : {}),
        },
      );
      return context.json(page);
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.get("/:agentId/main", requireUser, async (context) => {
    try {
      const channel = await store.direct(
        context.var.actor,
        context.req.param("agentId"),
      );
      const work = await store.workIn(context.var.actor, [channel]);
      return context.json({
        channel: {
          ...channelDto(channel),
          ...((work.get(channel.id) ?? []).length > 0
            ? { work: work.get(channel.id) ?? [] }
            : {}),
        },
      });
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.get("/:channelId", requireUser, async (context) => {
    try {
      const channel = await store.get(
        context.var.actor,
        context.req.param("channelId"),
      );
      if (!channel) {
        return context.json({ error: "Couldn't find that conversation." }, 404);
      }
      const work = await store.workIn(context.var.actor, [channel]);
      return context.json({
        channel: {
          ...channelDto(channel),
          goal: channel.goal ?? null,
          goalStatus: channel.goalStatus ?? "open",
          goalCompletedAt: channel.goalCompletedAt?.toISOString() ?? null,
          goalCompletedBy: channel.goalCompletedBy ?? null,
          goalCompletedByName: channel.goalCompletedByName ?? null,
          work: (work.get(channel.id) ?? []).map(channelWorkDto),
        },
      });
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  return routes;
}

/** A channel as it goes over the wire: the same shape, with the date serialised. */
type ChannelWire = Omit<AgentChannel, "lastMessageAt"> & {
  lastMessageAt: string | null;
};

export function channelDto(channel: AgentChannel): ChannelWire {
  return {
    id: channel.id,
    name: channel.name,
    agentIds: channel.agentIds,
    threadId: channel.threadId,
    active: channel.active,
    projectId: channel.projectId,
    mainAgentId: channel.mainAgentId,
    ...(channel.busy ? { busy: true } : {}),
    // ISO-8601 so the browser gets a string it can compare, like the roster's copy.
    lastMessageAt: channel.lastMessageAt?.toISOString() ?? null,
  };
}

export function channelSummaryDto(
  channel: ChannelSummary,
  work: readonly ChannelWork[],
) {
  return {
    ...channelDto(channel),
    summary: channel.summary,
    opening: channel.opening,
    lastMessage: channel.lastMessage,
    lastMessageAgentId: channel.lastMessageAgentId,
    createdAt: channel.createdAt.toISOString(),
    pinned: channel.pinned,
    // Serialised as ISO-8601 like lastMessageAt, so the browser can compare the two as strings.
    lastReadAt: channel.lastReadAt?.toISOString() ?? null,
    canRename: channel.canRename,
    task: channel.task,
    work: work.map(channelWorkDto),
    /*
     * Only ever true from here. A person's own run is not on any row this can read, so a roster
     * that said false would put out the dot another tab's run had just lit.
     */
    ...(work.length > 0 ? { busy: true } : {}),
  };
}

function mapStoreError(context: Context, error: unknown): Response {
  if (error instanceof AgentNotFoundError) {
    return context.json({ error: "Couldn't find that Bot." }, 404);
  }
  if (error instanceof ChannelNotFoundError) {
    return context.json({ error: "Couldn't find that conversation." }, 404);
  }
  if (error instanceof ChannelNotOwnerError) {
    return context.json(
      {
        error: "Only the person who started this conversation can rename it.",
      },
      403,
    );
  }
  if (error instanceof ChannelProjectNotFoundError) {
    return context.json({ error: "project_not_found" }, 404);
  }
  if (error instanceof ChannelMoveForbiddenError) {
    return context.json({ error: "channel_forbidden" }, 403);
  }
  if (error instanceof ChannelAgentsModificationRefusedError) {
    return context.json({ error: error.message }, 400);
  }
  if (error instanceof ChannelPackageOwnedError) {
    return context.json(
      {
        error: "This conversation is built in and can't be deleted.",
      },
      409,
    );
  }
  throw error;
}

export {
  ChannelAgentsModificationRefusedError,
  MAX_CHANNEL_AGENTS,
  parseAddChannelAgentsInput,
};
