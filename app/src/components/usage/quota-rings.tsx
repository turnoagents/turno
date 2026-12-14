import { IconGauge } from "@tabler/icons-react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Component, type ReactNode, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { BrandMark } from "@/components/marks/brand-mark";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  PlanUsage,
  remainingPercent,
  usageColor,
  WINDOW_LABEL,
} from "@/components/usage/plan-usage";
import {
  accountIdentity,
  accountMarkId,
  accountName,
  accountNeedsReconnect,
  type ModelAccount,
} from "@/lib/accounts/catalogue";
import { accountsQueryOptions, type Scope } from "@/lib/accounts/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { tryClient } from "@/lib/client";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { useIsSolo } from "@/lib/deployment/use-solo";
import { type PlanQuota, planQuotas } from "@/lib/usage/model";
import { myUsageQueryOptions } from "@/lib/usage/queries";
import { cn } from "@/lib/utils";

/**
 * The provider mark's box, from the innermost ring (#264): 15 px with three rings, 21 px with two
 * or one. The free diameter is 2 × (rInner − arc/2 − 1.5) — 15.75 for r=10.5, 21.75 for r=13.5 —
 * and the class is the one the mark already accepts.
 */
export function quotaMarkClass(three: boolean): string {
  return three ? "size-[15px]" : "size-[21px]";
}

/** The mark a ring wears: the account's vendor, else its provider; never a stand-in. */
export const ringMark = (account: ModelAccount): string | null =>
  accountMarkId(account.vendor) ?? accountMarkId(account.provider);

/**
 * Brand colour for monochrome provider marks inside quota rings (Figma 138:212833): Claude's
 * terracotta starburst and OpenRouter's indigo stay coloured instead of turning monochrome grey,
 * while DeepSeek and Gemini already carry their own colours in their SVGs.
 */
const RING_MARK_TONE: Record<string, string> = {
  claude: "text-[#D97757]",
  anthropic: "text-[#D97757]",
  openrouter: "text-[#6467F2]",
};

/** Coloured SVGs that read cleanly on dark rings without a white tile behind them. */
const RING_MARK_NO_TILE = new Set(["deepseek", "gemini"]);

export function ringMarkTone(markId: string | null): string | undefined {
  return markId ? RING_MARK_TONE[markId] : undefined;
}

export function ringMarkSurface(markId: string | null): "light" | "theme" {
  return markId && RING_MARK_NO_TILE.has(markId) ? "light" : "theme";
}

/** The window with the least left, which is the one a glance at the top bar needs. */
function tightest(values: (number | null)[]): number | null {
  const known = values.filter((value): value is number => value !== null);
  return known.length ? Math.min(...known) : null;
}

/** The top bar's ring (Figma 138:212833): track, arc of what is left, mark, number. */
function MiniRing({
  left,
  mark,
  badge,
}: {
  left: number | null;
  mark: ReactNode;
  badge?: string;
}) {
  return (
    <span className="relative grid size-5 place-items-center">
      <svg
        aria-hidden="true"
        className="absolute inset-0 -rotate-90"
        height="20"
        viewBox="0 0 20 20"
        width="20"
      >
        <circle
          cx="10"
          cy="10"
          fill="none"
          opacity="0.18"
          r="9"
          stroke="currentColor"
          strokeWidth="1.5"
        />
        {left !== null ? (
          <circle
            cx="10"
            cy="10"
            data-testid="quota-progress"
            fill="none"
            pathLength="100"
            r="9"
            stroke={usageColor(left)}
            strokeDasharray={`${left} 100`}
            strokeLinecap="round"
            strokeWidth="1.75"
          />
        ) : null}
      </svg>
      {mark}
      {badge ? (
        <span
          aria-hidden="true"
          className="absolute -top-[5px] -right-[4px] font-semibold text-(--text-muted) text-[8px] tabular-nums leading-[10px]"
          data-testid="quota-ring-badge"
        >
          {badge}
        </span>
      ) : null}
    </span>
  );
}

export function QuotaRing({
  account,
  quota,
  unavailable = false,
  alsoCompany = false,
  badge,
  compact = false,
  emphasis,
  to,
  showMark = true,
  mini = false,
}: {
  /**
   * The window's top bar (Figma 138:212833, "Uso das contas"): one 20 px ring for the tightest
   * window, the provider's 10 px mark inside and the account number as a small figure at its
   * corner. The full drawing stays in the hint, the drawer and the conversation's header.
   */
  mini?: boolean;
  account: ModelAccount;
  quota?: PlanQuota;
  unavailable?: boolean;
  /** The same real account is connected for the person and for the company. */
  alsoCompany?: boolean;
  /** A short mark when two accounts of one provider would otherwise be the same icon. */
  badge?: string;
  /**
   * The ring at 28 px instead of 36, for the conversation's header. Only the size changes: the same
   * drawing scaled, so the arcs and the mark keep their proportions.
   */
  compact?: boolean;
  /** In the header: the provider the conversation runs on is `active`, the others `quiet`. */
  emphasis?: "active" | "quiet";
  /** Where a click goes (Settings › Usage). Without it the ring is the hint's trigger alone. */
  to?: string;
  /**
   * Whether the provider's mark is drawn inside the ring. In the header with one provider it is
   * not: the model button right beside it already wears the same mark, and two side by side read as
   * a repeat (#376, D14). With more than one, the mark is what tells the rings apart.
   */
  showMark?: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  /** A tap opened the hint: the touch also ends the hover Base UI thought it had. */
  const touched = useRef(false);
  // An account with no vault entry is `reconnect`, and the older `invalid`: no quota at all.
  const reconnect = accountNeedsReconnect(account);
  const windows = unavailable || reconnect ? [] : (quota?.windows ?? []);
  /*
   * TWO RINGS, ONE PER WINDOW (`SCRUM`, CEO 14/11; the reference is
   * `CLAUDE-UI-ref/image-2.png`). The session (5 h) is the INNER ring and the week the OUTER one,
   * so the two are read at a glance the way the reference draws them. Each has its own arc and its
   * own colour: one window near its limit must not paint the other red, or a person would read a
   * full session as a full week.
   *
   * The arcs draw what is LEFT, like the tooltip's bars and text: a week with 6% left is a short
   * red arc, not a nearly full one. A window the provider did not report is `usedPercent: null`,
   * and it draws NO arc rather than an arc at zero: "nothing left" and "nothing said" are different
   * answers.
   */
  const session = windows.find(
    (window) => window.key === "session" && window.usedPercent !== null,
  );
  const week = windows.find(
    (window) => window.key === "week" && window.usedPercent !== null,
  );
  /*
   * The month is the third, outermost ring, drawn only when the provider reports it (the OpenCode Go
   * plan does; the CommandCode reader does too). Without it the drawing stays the two rings it was:
   * a third empty track would read as a window with nothing left.
   */
  const month = windows.find(
    (window) => window.key === "month" && window.usedPercent !== null,
  );
  const clamp = (percent: number | null | undefined): number | null =>
    percent != null && Number.isFinite(percent)
      ? Math.max(0, Math.min(100, percent))
      : null;
  const leftSession = clamp(session ? remainingPercent(session) : null);
  const leftWeek = clamp(week ? remainingPercent(week) : null);
  const leftMonth = clamp(month ? remainingPercent(month) : null);
  /** The one an arc is drawn for, kept for the tests that read a single value. */
  const left = leftSession ?? leftWeek ?? leftMonth;
  const arcColor = (value: number | null) =>
    value === null ? "transparent" : usageColor(value);
  const color = arcColor(left);
  /*
   * THE RINGS SHARE ONE GEOMETRY: with a month, 16.5 / 13.5 / 10.5 from the outside in (month,
   * week, session); without it, 16.5 / 13.5 (week, session). The 3 px between centre lines leaves
   * 0.75 px of visible gap with the 2.25 px arcs, so two windows never read as one thick band.
   */
  const three = leftMonth !== null;
  const rOuter = 16.5;
  const rInner = three ? 10.5 : 13.5;
  const rWeek = three ? 13.5 : 16.5;
  /*
   * THE RING IS THICKER THAN THE MARK (#264, CEO 17/11). The strokes used to be 1.5 for the tracks
   * and the outer arcs and 2 for the session; at 32 px they read as hairlines. The mark is sized from
   * the innermost ring, so it can never cross it: free diameter is twice the inner radius minus half
   * the arc and half a pixel and a half of breathing room.
   */
  const TRACK_STROKE = 1.75;
  const ARC_STROKE = 2.25;
  const markClass = quotaMarkClass(three);
  const name = accountName(account);
  const identifier = account.accountIdentifier?.trim();
  /*
   * The account's own name, with its identifier when the name alone would not tell two accounts
   * apart. The ring is 36 px: the visible label is the badge, and this full name goes to the hint
   * and to the drawer.
   */
  const fullName =
    identifier && identifier !== name ? `${name} · ${identifier}` : name;
  /*
   * The tooltip is headed by the product the person subscribes to ("ChatGPT"), as in the CEO's
   * reference (15/11); the account itself is named in the ring's label and in My AI accounts.
   */
  const providerName = PLAN_NAMES[account.provider] ?? name;
  const empty = reconnect
    ? t("Needs reconnecting")
    : unavailable
      ? t("Usage is not available for this account")
      : t("This account's usage is not available");
  // The same drawing the account's own row uses (`PlanUsage`), so both say the same thing.
  const description = windows
    .filter((window) => window.usedPercent !== null)
    .map(
      (window) =>
        `${t(WINDOW_LABEL[window.key])}: ${t("{{percent}}% left", {
          percent: Math.round(100 - (window.usedPercent ?? 0)),
        })}`,
    )
    .join("\n");
  return (
    <Tooltip
      open={open}
      onOpenChange={(next, details) => {
        if (
          !next &&
          (details.reason === "trigger-press" ||
            (touched.current && details.reason === "trigger-hover"))
        )
          return;
        if (!next) touched.current = false;
        setOpen(next);
      }}
    >
      {/*
       * A phone has no hover. A tap opens the same hint and never a second surface. The handlers
       * sit on the wrapper in the capture phase because the trigger itself owns those events, and
       * they wait a moment so the trigger's own press handling cannot close the hint again.
       */}
      <span
        className="contents"
        onPointerUpCapture={(event) => {
          if (event.pointerType === "touch") {
            touched.current = true;
            window.setTimeout(() => setOpen(true), 50);
          }
        }}
        onTouchEndCapture={() => {
          touched.current = true;
          window.setTimeout(() => setOpen(true), 50);
        }}
      >
        <TooltipTrigger
          aria-label={`${fullName}: ${description || empty}${
            alsoCompany ? `. ${t("You and the company")}` : ""
          }`}
          className={cn(
            "relative grid shrink-0 place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-ring",
            mini
              ? "size-7 rounded-md hover:bg-(--bg-hover)"
              : compact
                ? "size-8"
                : "size-9",
            emphasis === "active" && "bg-muted/70 ring-1 ring-border",
            emphasis === "quiet" &&
              "opacity-60 transition-opacity hover:opacity-100 focus-visible:opacity-100",
          )}
          data-emphasis={emphasis}
          data-testid="quota-ring"
          render={to ? <Link to={to} /> : undefined}
        >
          {mini ? (
            <MiniRing
              badge={badge}
              left={tightest([leftSession, leftWeek, leftMonth])}
              mark={
                showMark ? (
                  <BrandMark
                    className={cn(
                      "size-[11px]",
                      ringMarkTone(ringMark(account)),
                    )}
                    id={ringMark(account)}
                    name={name}
                    surface={ringMarkSurface(ringMark(account))}
                  />
                ) : null
              }
            />
          ) : (
            /* A header ring is the same 36 px drawing, scaled down inside a smaller button. */
            <span
              className={cn(
                "grid size-9 place-items-center",
                compact &&
                  "pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 scale-[0.8]",
              )}
            >
              <svg
                aria-hidden="true"
                className="absolute inset-0 -rotate-90"
                height="36"
                viewBox="0 0 36 36"
                width="36"
              >
                {/*
                 * THE TWO TRACKS, DRAWN FIRST SO BOTH ARCS SIT ON THEIR OWN TRACK. The inner ring is
                 * the session and the outer one the week, matching the reference: a person reads them
                 * from the middle out, and a week that has barely moved should not hide a session that
                 * is nearly spent.
                 */}
                {leftMonth !== null && (
                  <circle
                    cx="18"
                    cy="18"
                    fill="none"
                    opacity="0.15"
                    r={rOuter}
                    stroke="currentColor"
                    strokeWidth={TRACK_STROKE}
                  />
                )}
                {leftWeek !== null && (
                  <circle
                    cx="18"
                    cy="18"
                    fill="none"
                    opacity="0.15"
                    r={rWeek}
                    stroke="currentColor"
                    strokeWidth={TRACK_STROKE}
                  />
                )}
                {leftSession !== null && (
                  <circle
                    cx="18"
                    cy="18"
                    fill="none"
                    opacity="0.15"
                    r={rInner}
                    stroke="currentColor"
                    strokeWidth={TRACK_STROKE}
                  />
                )}
                {/*
                 * THE MONTH, OUTERMOST, and only when the provider said. An arc at zero would be the
                 * claim "nothing left this month", which is not what a missing window means.
                 */}
                {leftMonth !== null && (
                  <circle
                    cx="18"
                    cy="18"
                    data-testid="quota-progress-month"
                    fill="none"
                    pathLength="100"
                    r={rOuter}
                    stroke={arcColor(leftMonth)}
                    strokeDasharray={`${leftMonth} 100`}
                    strokeWidth={ARC_STROKE}
                  />
                )}
                {/*
                 * The week, and only when the provider said. An arc at zero would be the claim
                 * "nothing left this week", which is not what a missing window means.
                 */}
                {leftWeek !== null && (
                  <circle
                    cx="18"
                    cy="18"
                    data-testid="quota-progress-week"
                    fill="none"
                    pathLength="100"
                    r={rWeek}
                    stroke={arcColor(leftWeek)}
                    strokeDasharray={`${leftWeek} 100`}
                    strokeWidth={ARC_STROKE}
                  />
                )}
                {/* The session, innermost with a month and second with two rings. */}
                <circle
                  cx="18"
                  cy="18"
                  data-testid="quota-progress"
                  fill="none"
                  pathLength="100"
                  r={rInner}
                  stroke={color}
                  strokeDasharray={`${left ?? 0} 100`}
                  strokeWidth={ARC_STROKE}
                />
              </svg>
              {showMark ? (
                <BrandMark
                  className={cn(markClass, ringMarkTone(ringMark(account)))}
                  id={ringMark(account)}
                  name={name}
                  surface={ringMarkSurface(ringMark(account))}
                />
              ) : null}
              {badge ? (
                <span
                  aria-hidden="true"
                  className="absolute -top-1 -right-1 z-10 grid min-w-4 place-items-center rounded-full border border-border bg-background px-1 text-[9px] font-semibold leading-4 text-muted-foreground"
                  data-testid="quota-ring-badge"
                >
                  {badge}
                </span>
              ) : null}
            </span>
          )}
        </TooltipTrigger>
      </span>
      <TooltipContent
        side={compact ? "bottom" : "right"}
        className="w-80 max-w-[calc(100vw-2rem)] border border-border bg-popover p-3 text-popover-foreground shadow-md [&>[data-side]]:bg-popover [&>[data-side]]:fill-popover"
      >
        <div className="w-full">
          <p className="mb-2 flex items-center gap-1.5 text-sm font-semibold">
            <IconGauge aria-hidden="true" className="size-4 shrink-0" />
            {t("Usage")}
          </p>
          <p className="mb-2 truncate text-xs text-muted-foreground">
            {fullName}
          </p>
          <PlanUsage
            className="w-full"
            layout="row"
            empty={empty}
            markId={ringMark(account)}
            name={providerName}
            windows={windows}
          />
          {alsoCompany ? (
            <p className="mt-1.5 text-xs text-muted-foreground">
              {t("You and the company")}
            </p>
          ) : null}
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

/** The product a plan account belongs to, as a person names it. Brand names: not translated. */
const PLAN_NAMES: Record<string, string> = {
  "openai-codex": "ChatGPT",
  "claude-code": "Claude",
  anthropic: "Claude",
  xai: "Grok",
  "xai-oauth": "Grok",
};

/** The providers whose plan usage this ring reads from the server. */
/**
 * The providers whose plan usage this ring reads from the server.
 *
 * CommandCode is here in both spellings the pool uses: without the provider in this list the first
 * read is never asked for, and the account would sit with no ring until something else did.
 */
/**
 * THE SERVER ANSWERS AT ONCE NOW (#436) and reads in the background, so a first answer can be "not
 * read yet" or an old reading. Ask again soon until it is fresh, for at most a minute (15 tries),
 * then fall back to the five-minute rhythm. Shared with the accounts screen, which reads the same
 * query and used to wait five minutes on a first reading (#467).
 */
export function quotaRefetchInterval(query: {
  state: { data: PlanQuota | null | undefined; dataUpdateCount: number };
}): number {
  const quota = query.state.data as
    | (PlanQuota & { stale?: boolean })
    | null
    | undefined;
  const waiting =
    quota?.unavailableReason === "not_read_yet" || quota?.stale === true;
  return waiting && query.state.dataUpdateCount < 15 ? 4_000 : 300_000;
}

export const QUOTA_PROVIDERS = [
  "openai-codex",
  "opencode-go",
  "claude-code",
  "commandcode",
  "commandcode-anthropic",
];

export type ScopedAccount = { account: ModelAccount; scope: Scope };

export type QuotaAccountGroup = ScopedAccount & {
  /** The same real account is connected in both scopes. */
  alsoCompany: boolean;
  /** The row whose quota is read: the person's, else the company's; null for a current duplicate. */
  read: ScopedAccount | null;
};

/**
 * One ring per real account (ACCOUNT-DUP, #201).
 *
 * A person and the company can connect the same ChatGPT plan with one e-mail; the server keeps two
 * rows, so the ring used to draw twice and read the quota twice. Provider plus `accountIdentifier`
 * is the real account, and the person's row is the one drawn and read. Accounts with no identifier
 * keep the old rule exactly: no merging, and a second row of one provider in one scope is drawn as
 * a duplicate with no reading.
 */
export function groupQuotaAccounts(
  ordered: readonly ScopedAccount[],
): QuotaAccountGroup[] {
  const groups: QuotaAccountGroup[] = [];
  const byIdentity = new Map<string, QuotaAccountGroup>();
  const scopesByIdentity = new Map<string, Set<Scope>>();
  ordered.forEach((entry, index) => {
    const identity = accountIdentity(entry.account);
    if (!identity) {
      const duplicate = ordered
        .slice(0, index)
        .some(
          (other) =>
            other.scope === entry.scope &&
            other.account.provider === entry.account.provider,
        );
      groups.push({
        ...entry,
        alsoCompany: false,
        read: duplicate ? null : entry,
      });
      return;
    }
    const scopes = scopesByIdentity.get(identity) ?? new Set<Scope>();
    scopes.add(entry.scope);
    scopesByIdentity.set(identity, scopes);
    const existing = byIdentity.get(identity);
    if (!existing) {
      const group: QuotaAccountGroup = {
        ...entry,
        alsoCompany: false,
        read: entry,
      };
      byIdentity.set(identity, group);
      groups.push(group);
      return;
    }
    /*
     * The group's position is where its first row appeared; its face and its reading are the
     * person's row, wherever that row fell in the order.
     */
    if (existing.scope !== "me" && entry.scope === "me") {
      existing.account = entry.account;
      existing.scope = entry.scope;
      existing.read = entry;
    }
    existing.alsoCompany = scopes.size === 2;
  });
  return groups;
}

export type QuotaRingsVariant = "rail" | "drawer" | "bar" | "top";

/**
 * One ring per account, in the rail (icons with a small number when two accounts of one provider
 * would otherwise be the same icon) or in the phone's drawer (the same rings with the account's
 * name and identifier beside them).
 */
export function QuotaRings({
  variant = "rail",
  activeAccountId,
  activeProvider,
}: {
  variant?: QuotaRingsVariant;
  /** `bar` only: the account the conversation's model runs on, which is drawn first and lit. */
  activeAccountId?: string | null;
  /** `bar` only: the provider of that model, when its account is not among the rings. */
  activeProvider?: string | null;
} = {}) {
  const { t } = useTranslation();
  const user = useQuery(currentUserQueryOptions());
  const personal = useQuery(accountsQueryOptions("me"));
  const deployment = useQuery(deploymentCapabilitiesQueryOptions());
  const solo = useIsSolo();
  const company = useQuery({
    ...accountsQueryOptions("company"),
    enabled:
      deployment.data !== undefined && !solo && user.data?.role === "admin",
  });
  const usage = useQuery(myUsageQueryOptions());
  const quotas = planQuotas(usage.data);
  const ordered = [
    ...(personal.data?.accounts ?? []).map((account) => ({
      account,
      scope: "me" as const,
    })),
    ...(solo ? [] : (company.data?.accounts ?? [])).map((account) => ({
      account,
      scope: "company" as const,
    })),
  ].sort(
    (a, b) =>
      (a.account.createdAt ?? "").localeCompare(b.account.createdAt ?? "") ||
      a.account.id.localeCompare(b.account.id),
  );
  /*
   * Wait for the person's list before grouping. The company's list can arrive first, and a
   * company-only group would read the quota from its endpoint and then read it again when the
   * person's row arrived to take over. The person's list is the one every scope waits for.
   */
  const groups = personal.data === undefined ? [] : groupQuotaAccounts(ordered);
  /*
   * The mark tells which provider; the number tells which account when the person has two of the
   * same provider. A merged pair (person + company, same login) is one ring already, so it needs no
   * number.
   */
  const byMark = new Map<string, QuotaAccountGroup[]>();
  for (const group of groups) {
    const key = ringMark(group.account) ?? group.account.provider;
    byMark.set(key, [...(byMark.get(key) ?? []), group]);
  }
  const badges = new Map<QuotaAccountGroup, string>();
  for (const sameMark of byMark.values()) {
    if (sameMark.length < 2) continue;
    for (const [index, group] of sameMark.entries()) {
      badges.set(group, String(index + 1));
    }
  }
  const readable = groups.flatMap((group) =>
    group.read && QUOTA_PROVIDERS.includes(group.account.provider)
      ? [{ group, read: group.read }]
      : [],
  );
  const refreshed = useQueries({
    queries: readable.map(({ read }) => ({
      queryKey: ["quota-ring", read.scope, read.account.id],
      staleTime: 300_000,
      refetchInterval: quotaRefetchInterval,
      retry: false,
      queryFn: async (): Promise<PlanQuota | null> => {
        const base =
          read.scope === "me"
            ? "/api/me/model-accounts"
            : "/api/admin/model-accounts";
        const response = await tryClient(
          `${base}/${encodeURIComponent(read.account.id)}/quota`,
          { method: "POST" },
        );
        return response.ok
          ? ((await response.json()) as { quota: PlanQuota }).quota
          : null;
      },
    })),
  });
  if (personal.data === undefined) return null;

  const ringFor = (group: QuotaAccountGroup) => {
    const { account, alsoCompany, read } = group;
    const readIndex = readable.findIndex((item) => item.group === group);
    const quota =
      (readIndex >= 0 ? refreshed[readIndex]?.data : undefined) ??
      quotas.find((q) => q.accountId === account.id);
    return {
      account,
      quota,
      unavailable: !read,
      alsoCompany,
      badge: badges.get(group),
    };
  };

  if (variant === "drawer") {
    return (
      <div className="grid w-full gap-2" data-testid="quota-rings-drawer">
        {groups.map((group) => {
          const name = accountName(group.account);
          const identifier = group.account.accountIdentifier?.trim();
          return (
            <div
              className="flex min-w-0 items-center gap-2"
              key={`${group.scope}-${group.account.id}`}
            >
              <QuotaRing {...ringFor(group)} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-(--app-nav-ink) text-[12px]">
                  {name}
                </span>
                {identifier && identifier !== name ? (
                  <span className="block truncate text-(--app-faint) text-[10px]">
                    {identifier}
                  </span>
                ) : null}
                {group.alsoCompany ? (
                  <span className="block truncate text-(--app-faint) text-[10px]">
                    {t("You and the company")}
                  </span>
                ) : null}
              </span>
            </div>
          );
        })}
      </div>
    );
  }

  if (variant === "top") {
    // The window's top bar (Figma 138:212833): every account, same weight, mark always on.
    if (groups.length === 0) return null;
    return (
      <div
        className="flex shrink-0 items-center gap-0.5 max-sm:hidden"
        data-testid="quota-rings-top"
      >
        {groups.map((group) => (
          <QuotaRing
            key={`${group.scope}-${group.account.id}`}
            {...ringFor(group)}
            mini
            to="/settings/usage"
          />
        ))}
      </div>
    );
  }

  if (variant === "bar") {
    /*
     * THE CONVERSATION'S HEADER (#317): one compact ring per connected provider, the one the model
     * in use runs on first and lit, the others quiet. Nothing at all, not even a gap, with no AI
     * connected; and below 640 px the rings leave the header (they stay in the account menu).
     */
    if (groups.length === 0) return null;
    const byAccount = groups.some(
      (group) =>
        activeAccountId != null && group.account.id === activeAccountId,
    );
    const isActive = (group: QuotaAccountGroup) =>
      byAccount
        ? group.account.id === activeAccountId
        : activeProvider != null &&
          (group.account.provider === activeProvider ||
            group.account.vendor === activeProvider);
    const shown = [
      ...groups.filter(isActive),
      ...groups.filter((group) => !isActive(group)),
    ];
    return (
      <div
        className="flex shrink-0 items-center gap-0.5 max-sm:hidden"
        data-testid="quota-rings-bar"
      >
        {shown.map((group) => (
          <QuotaRing
            key={`${group.scope}-${group.account.id}`}
            {...ringFor(group)}
            compact
            /*
             * ONE PROVIDER, ONE MARK (#376, D14). The model button sits right beside these rings
             * and already wears the provider's mark, so with a single account the ring drew the
             * same logo twice, side by side. The ring keeps its arcs and its hint; with two or more
             * accounts the marks stay, because then they are what tells the rings apart.
             */
            showMark={shown.length > 1}
            emphasis={
              shown.length > 1
                ? isActive(group)
                  ? "active"
                  : "quiet"
                : undefined
            }
            to="/settings/usage"
          />
        ))}
      </div>
    );
  }

  return (
    <>
      {groups.map((group) => (
        <QuotaRing
          key={`${group.scope}-${group.account.id}`}
          {...ringFor(group)}
        />
      ))}
    </>
  );
}

/**
 * A reading that fails must never take the header down with it (skill "leitura de cota de
 * provedores"): the queries already end in "no ring", and this is the net under anything that
 * throws while drawing one.
 */
class QuotaBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** The usage rings of the conversation's header, beside the model picker. */
export function HeaderQuotaRings({
  top = false,
  ...props
}: {
  activeAccountId?: string | null;
  activeProvider?: string | null;
  /** The window's top bar rather than a conversation's header. */
  top?: boolean;
}) {
  return (
    <QuotaBoundary>
      <QuotaRings variant={top ? "top" : "bar"} {...props} />
    </QuotaBoundary>
  );
}
