import type { TFunction } from "i18next";
import { markFor } from "@/lib/marks";
import {
  type AccountPause,
  type AccountPauseReason,
  accountPause,
  pauseEnded,
} from "./pause";

/**
 * What the server says about the AI providers, turned into what a person picks from.
 *
 * Three rules the product decided, kept here so the first-run step, Settings and Admin agree:
 * - the five regional (`-cn`) providers are hidden until the person asks for them;
 * - a provider the server cannot test a key for (`available: false`) is not shown at all;
 * - "Sign in with the subscription" exists only where the server says `acceptsSubscription: true`.
 *   `null` means "not verified", which is neither yes nor no, so it shows only the key path.
 */
export type AccountProvider = {
  /** The card's id: one per company. For most it is the key provider's id; for ChatGPT it is `openai`. */
  vendor: string;
  label: string;
  /** The provider a key goes to, or null when the vendor has no key path. */
  keyProvider: string | null;
  /** The provider a plan sign-in goes to, or null when the vendor has none (Claude). */
  subscriptionProvider: string | null;
  keyUrl: string | null;
  perPersonKey: boolean;
  acceptsSubscription: boolean;
  available: boolean;
};

export type GroupId = "main" | "labs" | "gateways" | "code";

/**
 * The providers the CEO put first, in his order (#272). The same order is used by the featured
 * rows and by the "All" list, which then continues alphabetically; keeping it here means the two
 * cannot drift.
 */
export const FEATURED: { id: string; name: string }[] = [
  { id: "openai", name: "ChatGPT" },
  { id: "anthropic", name: "Claude" },
  { id: "xai", name: "xAI" },
  { id: "gemini", name: "Gemini" },
  { id: "opencode-go", name: "OpenCode Go" },
  { id: "deepseek", name: "DeepSeek" },
  { id: "meta-ai", name: "Meta" },
  { id: "openrouter", name: "OpenRouter" },
  { id: "ollama-cloud", name: "Ollama" },
];

/** The ids above, in the same order: the head of every provider list. */
export const PROVIDER_ORDER = FEATURED.map((item) => item.id);

/** Featured first in the CEO's order, then the remaining providers by the name a person reads. */
export function orderedProviders(
  providers: AccountProvider[],
  nameOf: (provider: AccountProvider) => string,
): AccountProvider[] {
  const rank = new Map(PROVIDER_ORDER.map((id, index) => [id, index]));
  return [...providers].sort((left, right) => {
    const leftRank = rank.get(left.vendor);
    const rightRank = rank.get(right.vendor);
    if (leftRank !== undefined || rightRank !== undefined)
      return (
        (leftRank ?? Number.POSITIVE_INFINITY) -
        (rightRank ?? Number.POSITIVE_INFINITY)
      );
    return nameOf(left).localeCompare(nameOf(right), undefined, {
      sensitivity: "base",
    });
  });
}

const GROUPS: Record<GroupId, string[]> = {
  main: FEATURED.map((item) => item.id),
  labs: [
    "zai",
    "kimi-coding",
    "minimax",
    "alibaba",
    "arcee",
    "meta-ai",
    "upstage",
    "xiaomi",
    "stepfun",
  ],
  gateways: [
    "ai-gateway",
    "huggingface",
    "deepinfra",
    "fireworks",
    "novita",
    "nebius-token-factory",
    "nvidia",
    "gmi",
    "ollama-cloud",
    "router",
  ],
  code: [
    "opencode-zen",
    "kilocode",
    "commandcode",
    "commandcode-anthropic",
    "actual",
    "alibaba-coding-plan",
    "alibaba-token-plan",
    "tencent-tokenhub",
  ],
};

export const GROUP_ORDER: GroupId[] = ["main", "labs", "gateways", "code"];

/** Which group a provider is in; one the list does not know goes with the gateways. */
export function groupOf(id: string): GroupId {
  const found = GROUP_ORDER.find((group) => GROUPS[group].includes(id));
  return found ?? "gateways";
}

export const isRegional = (id: string) => id.endsWith("-cn");

/** The mark file (in `shared/marks`) for a provider id; none where its owner publishes none. */
const MARKS: Record<string, string> = {
  openai: "openai",
  "openai-api": "openai",
  anthropic: "claude",
  "claude-code": "claude",
  gemini: "gemini",
  // The plan's accounts carry the CLI's provider id; the mark is still Gemini's.
  "antigravity-plan": "gemini",
  xai: "xai",
  openrouter: "openrouter",
  deepseek: "deepseek",
  "opencode-go": "opencode",
  "opencode-zen": "opencode",
  zai: "zai",
  qwen: "qwen",
  kimi: "kimi",
  nous: "nous",
  "kimi-coding": "kimi",
  "kimi-coding-cn": "kimi",
  minimax: "minimax",
  "minimax-cn": "minimax",
  // The subscription (OAuth) pools of the same vendors: the picker's column and rows name these, and
  // without an alias each drew an empty box (#372).
  "minimax-oauth": "minimax",
  "xai-oauth": "xai",
  "qwen-oauth": "qwen",
  "openai-codex": "openai",
  // Gateways' and makers' other spellings of a vendor that has a mark (#372).
  mistralai: "mistral",
  moonshot: "kimi",
  moonshotai: "kimi",
  zhipu: "zai",
  zhipuai: "zai",
  alibaba: "qwen",
  "alibaba-cn": "qwen",
  "alibaba-coding-plan": "alibabacloud",
  "alibaba-coding-plan-cn": "alibabacloud",
  "alibaba-token-plan": "alibabacloud",
  "alibaba-token-plan-cn": "alibabacloud",
  arcee: "arcee",
  "meta-ai": "meta",
  upstage: "upstage",
  xiaomi: "xiaomimimo",
  stepfun: "stepfun",
  "ai-gateway": "vercel",
  huggingface: "huggingface",
  deepinfra: "deepinfra",
  fireworks: "fireworks",
  novita: "novita",
  "nebius-token-factory": "nebius",
  nvidia: "nvidia",
  gmi: "gmicloud",
  "ollama-cloud": "ollama",
  kilocode: "kilocode",
  commandcode: "commandcode",
  "commandcode-anthropic": "commandcode",
  "tencent-tokenhub": "tencent",
  "tencent-tokenplan": "tencent",
  lmstudio: "lmstudio",
  "azure-foundry": "microsoftazure",
  actual: "actual",
  router: "router",
};

export const markIdOf = (id: string): string | null => MARKS[id] ?? null;

/**
 * THE MARK FOR AN ACCOUNT'S PROVIDER, FROM ANY OF ITS NAMES (#317). The server calls a plan's
 * provider `opencode-go` or `claude-code`, the file is `opencode.svg` or `claude.svg`, and a model
 * row carries the first while a brand's mark is the second: the lookup through `MARKS` first, then
 * the id itself when a mark of that name exists. Null only where the owner publishes none, and then
 * the caller draws the name alone rather than a stand-in (`shared/marks/README.md`).
 */
export function accountMarkId(id: string | null | undefined): string | null {
  if (!id) return null;
  return markIdOf(id) ?? (markFor(id) ? id : null);
}

/** Names a person knows, where the server's label is a developer's. Others keep the server's. */
export function providerName(provider: AccountProvider, t: TFunction): string {
  const names: Record<string, string> = {
    openai: t("ChatGPT / OpenAI"),
    anthropic: t("Claude / Anthropic"),
    gemini: t("Gemini (Google AI Studio)"),
    zai: t("GLM (Z.AI)"),
    "kimi-coding": t("Kimi (Moonshot)"),
    alibaba: t("Qwen (Alibaba Cloud)"),
    "alibaba-coding-plan": t("Alibaba Cloud · coding plan"),
    "alibaba-token-plan": t("Alibaba Cloud · token plan"),
    // The server sends this vendor's own machine name, which is lowercase and not a brand anybody
    // reads. The name a person knows is the one on the provider's own site (CEO 15/11, #130).
    commandcode: "CommandCode",
    "commandcode-anthropic": t("CommandCode (Claude models)"),
    "opencode-go": "OpenCode Go",
    "meta-ai": "Meta",
    "ollama-cloud": "Ollama",
  };
  return names[provider.vendor] ?? provider.label;
}

/** The short brand name for the featured six and for a heading, without the "(key)" tail. */
export function brandName(provider: AccountProvider, t: TFunction): string {
  const featured = FEATURED.find((item) => item.id === provider.vendor);
  return featured?.name ?? providerName(provider, t);
}

/** A vendor with a key path that can be tested, or a plan sign-in, is one a person can use. */
export const usable = (provider: AccountProvider) =>
  (provider.keyProvider !== null && provider.available) ||
  canSubscribe(provider);

/** Everything a person may pick: tested providers only, regional ones only when asked for. */
export function pickable(
  providers: AccountProvider[],
  options: { regional: boolean },
): AccountProvider[] {
  return providers.filter(
    (provider) =>
      usable(provider) && (options.regional || !isRegional(provider.vendor)),
  );
}

/** How many regional providers exist and could be tested, for the switch's count. */
export const regionalCount = (providers: AccountProvider[]) =>
  providers.filter((p) => usable(p) && isRegional(p.vendor)).length;

export const featured = (providers: AccountProvider[]): AccountProvider[] =>
  FEATURED.map((item) =>
    providers.find(
      (provider) => provider.vendor === item.id && usable(provider),
    ),
  ).filter((provider): provider is AccountProvider => provider != null);

/**
 * Whether "Sign in with the plan" is offered: only where the server gave the vendor a plan provider
 * (`acceptsSubscription`). Claude has none and never shows it.
 */
export const canSubscribe = (provider: AccountProvider) =>
  provider.acceptsSubscription === true &&
  provider.subscriptionProvider !== null;

/** Whether a key can be added: the vendor has a key provider this server can test. */
export const canKey = (provider: AccountProvider) =>
  provider.keyProvider !== null && provider.available;

/** OpenCode Go is a plan for coding agents; it gets a plain warning before it is connected. */
export const isCodingPlan = (id: string) => id === "opencode-go";

export type Strategy = "fill_first" | "round_robin" | "least_used";
export const STRATEGIES: Strategy[] = [
  "fill_first",
  "round_robin",
  "least_used",
];

/** One account as the server keeps it. The key is never in it. */
export type ModelAccount = {
  id: string;
  provider: string;
  /** The vendor the account belongs to: the card it is drawn in. */
  vendor: string;
  label: string;
  kind: "api_key" | "subscription";
  priority: number;
  status: string;
  /** When a paused account comes back, ISO; null when the provider did not say. */
  pausedUntil: string | null;
  /** Why it is paused (#690), from the server's closed vocabulary. */
  pauseReason?: AccountPauseReason | null;
  /** The reason and the instant together, as the server sends them now. */
  pause?: AccountPause | null;
  lastError: string | null;
  /** The e-mail of a subscription account; null for a key. Never a secret. */
  accountIdentifier: string | null;
  createdAt?: string;
  /** Claude plan rows only: the server's code for why the login is unusable (#467). */
  needsReconnect?: boolean;
  reconnectReason?: string | null;
};

/**
 * The real account behind a row, or null when the row carries no identifier.
 *
 * The same ChatGPT plan can be connected twice — once by the person and once for the company — with
 * one e-mail. The provider plus the identifier is what makes them one account; a key, or a row the
 * server could not name, has no identity to share.
 */
export function accountIdentity(
  account: Pick<ModelAccount, "provider" | "accountIdentifier">,
): string | null {
  const identifier = account.accountIdentifier?.trim().toLowerCase();
  return identifier ? `${account.provider}\u0000${identifier}` : null;
}

/**
 * Whether the account has to be connected again before its usage can be read.
 *
 * `invalid` is the older word for the same state; #197 made an account with no vault entry
 * `reconnect`, and both mean no quota and "Needs reconnecting" on screen.
 */
export function accountNeedsReconnect(
  account: Pick<ModelAccount, "status">,
): boolean {
  return account.status === "invalid" || account.status === "reconnect";
}

export type AccountState =
  | "ok"
  | "no-balance"
  | "paused"
  | "reconnect"
  | "check";

/**
 * A status as a person reads it. The server's set is closed (ok, paused, no_balance, invalid);
 * anything else is read as "invalid", which is "needs attention", never a guess at good news.
 */
export function accountState(account: ModelAccount): AccountState {
  if (account.status === "ok") return "ok";
  if (account.status === "paused") return "paused";
  if (account.status === "no_balance") return "no-balance";
  if (account.status === "reconnect") return "reconnect";
  return "check";
}

/**
 * The state as of `now`: a pause whose instant has passed is already back, even before the server
 * is asked again (#690). The row says "working" at the second it returns; the panel refreshes the
 * account list at the same instant.
 */
export function accountStateAt(
  account: ModelAccount,
  now: number,
): AccountState {
  const state = accountState(account);
  if (state !== "paused") return state;
  const pause = accountPause(account);
  return pause && pauseEnded(pause, now) ? "ok" : state;
}

/**
 * What a new account is called until its owner names it.
 *
 * "Conta 2" rather than a product word like "Main account": a person can keep several accounts with
 * one provider, and calling every one of them "Main" is what made the list unreadable. The number is
 * the next free one for that provider, so two rows never read "Conta 1".
 */
export function nextAccountLabel(t: TFunction, existing: number): string {
  return t("Account {{number}}", { number: existing + 1 });
}

/**
 * What the row is called: the name its owner gave it, or the account's own identifier.
 *
 * THE NAME COMES FIRST (#129). This was `accountIdentifier ?? label`, and that made renaming look
 * broken: a subscription account (a Claude plan, a ChatGPT plan, an xAI plan) carries the e-mail its
 * sign-in used as `accountIdentifier`, so the person typed a new name, the server saved it, the row
 * was re-read from the server with the new label — and the screen drew the e-mail over it. The name
 * only appeared on an account that had no identifier at all, which is why it looked like the save
 * never happened rather than like a display rule. The identifier is still shown, as the second line
 * that tells two accounts apart; it just cannot win over a name the person chose.
 */
export const accountName = (account: ModelAccount) => {
  const label = account.label.trim();
  // A label the app gave by itself ("Main account", "Conta 2") is not a name somebody chose: the
  // identifier tells more, as it did before (Sentinel's main check after #129).
  if (account.accountIdentifier && (!label || GENERATED_LABEL.test(label)))
    return account.accountIdentifier;
  return label || (account.accountIdentifier ?? "");
};

/** The labels the app writes on its own: the old "Main account" and the numbered "Account N". */
const GENERATED_LABEL =
  /^(main account|conta principal|account \d+|conta \d+)$/i;

/** Accounts of one provider, in queue order. */
export const queueOf = (accounts: ModelAccount[], provider: string) =>
  accounts
    .filter((account) => account.provider === provider)
    .sort((a, b) => a.priority - b.priority);

/** The accounts a new one will sit beside, for the default name and for the queue. */
export const accountsOfProvider = (
  accounts: ModelAccount[],
  provider: string,
) => accounts.filter((account) => account.provider === provider);

export type Pool = { provider: string; accounts: ModelAccount[] };

/** One card per vendor; its queues are the pools (the key's and the subscription's) it has. */
export function groupByVendor(accounts: ModelAccount[]) {
  const vendors = [...new Set(accounts.map((a) => a.vendor))];
  return vendors.map((vendor) => ({
    vendor,
    pools: [
      ...new Set(
        accounts.filter((a) => a.vendor === vendor).map((a) => a.provider),
      ),
    ].map(
      (provider): Pool => ({ provider, accounts: queueOf(accounts, provider) }),
    ),
  }));
}
