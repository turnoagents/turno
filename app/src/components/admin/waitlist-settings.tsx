import {
  WAITLIST_AI_LABELS,
  WAITLIST_AREA_LABELS,
  WAITLIST_AREAS,
  WAITLIST_CHANNEL_LABELS,
  WAITLIST_CHANNELS,
  WAITLIST_OBJECTIVE_LABELS,
  WAITLIST_PROFILE_LABELS,
  WAITLIST_PROFILES,
  waitlistChoiceLabel,
} from "@openbot/shared/waitlist-profile";
import {
  IconClock,
  IconMail,
  IconMailCheck,
  IconUserPlus,
  IconUsers,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  InviteDialog,
  type InviteFlow,
  RemoveInviteDialog,
} from "@/components/beta/invite-dialogs";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { Badge, type Tone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import i18n from "@/i18n";
import {
  type BetaInvite,
  type BetaInviteStatus,
  betaInviteStatus,
  betaInvitesQueryOptions,
  type WaitlistEntry,
  type WaitlistFilters,
  waitlistQueryOptions,
} from "@/lib/beta/queries";
import { emailStatusQueryOptions } from "@/lib/people/queries";

/** The beta form asks a language; the older company forms did not, and their email is bilingual. */
function localeLabel(locale: string | null): string {
  if (locale === "en") return i18n.t("English");
  if (locale === "pt-BR") return i18n.t("Portuguese");
  return i18n.t("Bilingual");
}

/** The form an entry came from, as the person who reads the list knows it. */
function originLabel(origin: string): string {
  if (origin === "site-beta") return i18n.t("Site beta");
  if (origin === "empresas-ia-inclusa")
    return i18n.t("Companies · AI included");
  if (origin === "empresas-tarde-de-prova")
    return i18n.t("Companies · trial afternoon");
  return origin;
}

function formatMoment(value: string): string {
  return new Date(value).toLocaleString(i18n.language, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

/**
 * THE OPTIONAL SECOND STEP, ON THE ROW (#615).
 *
 * The four answers the person clicked, in their words, and the free field as they wrote it. A row
 * that never answered shows nothing here: the list is read by a person looking for who is waiting,
 * and an empty "profile: —" would only add noise to the majority of rows.
 *
 * The labels come from `shared/waitlist-profile.ts`, so the admin screen, the site and the server
 * agree on every slug; a row written before the list existed, or by a newer site, shows its slug
 * rather than an invented word.
 */
function ProfileFacts({ entry }: { entry: WaitlistEntry }) {
  const { t } = useTranslation();
  const profile = waitlistChoiceLabel(WAITLIST_PROFILE_LABELS, entry.profile);
  const area = waitlistChoiceLabel(WAITLIST_AREA_LABELS, entry.area);
  const channel = waitlistChoiceLabel(WAITLIST_CHANNEL_LABELS, entry.channel);
  const objectives = (entry.objectives ?? [])
    .map((slug) => waitlistChoiceLabel(WAITLIST_OBJECTIVE_LABELS, slug))
    .filter((label): label is string => Boolean(label));
  const ai = (entry.aiTools ?? [])
    .map((slug) => waitlistChoiceLabel(WAITLIST_AI_LABELS, slug))
    .filter((label): label is string => Boolean(label));
  const campaign = [
    entry.utmSource,
    entry.utmMedium,
    entry.utmCampaign,
    entry.utmContent,
  ]
    .filter((part): part is string => Boolean(part))
    .join(" · ");
  if (
    !profile &&
    !area &&
    !channel &&
    objectives.length === 0 &&
    ai.length === 0 &&
    !entry.note &&
    !campaign
  )
    return null;
  return (
    <div className="mt-1.5 flex flex-col gap-1.5">
      {profile || area || channel ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {profile ? <Badge>{t(profile)}</Badge> : null}
          {area ? <Badge>{t(area)}</Badge> : null}
          {channel ? (
            <Badge>
              {t("Found us through {{channel}}", { channel: t(channel) })}
            </Badge>
          ) : null}
        </div>
      ) : null}
      {objectives.length > 0 ? (
        <p className="text-muted-foreground text-xs">
          {t("Wants first: {{list}}", {
            list: objectives.map((l) => t(l)).join(" · "),
          })}
        </p>
      ) : null}
      {ai.length > 0 ? (
        <p className="text-muted-foreground text-xs">
          {t("Already pays for: {{list}}", {
            list: ai.map((l) => t(l)).join(" · "),
          })}
        </p>
      ) : null}
      {entry.note ? (
        <p className="line-clamp-3 whitespace-pre-line text-xs">
          “{entry.note}”
        </p>
      ) : null}
      {campaign ? (
        <p className="truncate text-muted-foreground text-xs">
          {t("Campaign: {{campaign}}", { campaign })}
        </p>
      ) : null}
    </div>
  );
}

const STATUS_TONE: Record<BetaInviteStatus, Tone> = {
  pending: "caution",
  used: "positive",
  expired: "negative",
};

const STATUS_LABEL: Record<BetaInviteStatus, string> = {
  pending: "Pending",
  used: "Used",
  expired: "Expired",
};

function StatusBadge({ status }: { status: BetaInviteStatus }) {
  const { t } = useTranslation();
  return <Badge tone={STATUS_TONE[status]}>{t(STATUS_LABEL[status])}</Badge>;
}

/** The list is small and administrator-only; both tabs read once and stay in step. */
function LoadingRows() {
  return (
    <div className="mt-4 flex flex-col gap-3">
      <Skeleton className="h-14 w-full" />
      <Skeleton className="h-14 w-full" />
      <Skeleton className="h-14 w-full" />
    </div>
  );
}

function WaitlistRow({
  entry,
  invite,
  onApprove,
  onResend,
}: {
  entry: WaitlistEntry;
  invite: BetaInvite | undefined;
  onApprove: (entry: WaitlistEntry) => void;
  onResend: (invite: BetaInvite) => void;
}) {
  const { t } = useTranslation();
  const status = invite ? betaInviteStatus(invite) : null;
  const title =
    entry.email ?? entry.company ?? entry.name ?? t("Waitlist entry");
  return (
    <Item size="sm">
      <ItemMedia variant="icon">
        <IconUserPlus />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{title}</ItemTitle>
        {/*
         * ON A PHONE THE DATE GETS ITS OWN LINE (#615). Inline at 390 it wrapped after "·",
         * leaving a separator alone at the end of the line; the dot before it is only drawn where
         * the two share a line, and the name or company follows the date the same way.
         */}
        <ItemDescription className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span>{localeLabel(entry.locale)}</span>
          <span aria-hidden="true">·</span>
          <span>{originLabel(entry.origin)}</span>
          <span aria-hidden="true" className="hidden sm:inline">
            ·
          </span>
          <span className="basis-full sm:basis-auto">
            {formatMoment(entry.createdAt)}
          </span>
          {entry.company && entry.email ? (
            <>
              <span aria-hidden="true" className="hidden sm:inline">
                ·
              </span>
              <span className="basis-full truncate sm:basis-auto">
                {entry.company}
              </span>
            </>
          ) : null}
          {!entry.email && entry.name ? (
            <>
              <span aria-hidden="true" className="hidden sm:inline">
                ·
              </span>
              <span className="basis-full truncate sm:basis-auto">
                {entry.name}
              </span>
            </>
          ) : null}
          {status ? <StatusBadge status={status} /> : null}
        </ItemDescription>
        <ProfileFacts entry={entry} />
      </ItemContent>
      {/* The button goes on its own line on a phone, as a guest row's pair does (#615). */}
      <ItemActions className="max-sm:basis-full">
        {status === "used" ? null : invite && status ? (
          <Button onClick={() => onResend(invite)} size="sm" variant="outline">
            {t("Resend")}
          </Button>
        ) : (
          <Button onClick={() => onApprove(entry)} size="sm">
            {t("Approve")}
          </Button>
        )}
      </ItemActions>
    </Item>
  );
}

function GuestRow({
  invite,
  onResend,
  onRemove,
}: {
  invite: BetaInvite;
  onResend: (invite: BetaInvite) => void;
  onRemove: (invite: BetaInvite) => void;
}) {
  const { t } = useTranslation();
  const status = betaInviteStatus(invite);
  return (
    <Item size="sm">
      <ItemMedia variant="icon">
        {status === "used" ? (
          <IconMailCheck />
        ) : status === "expired" ? (
          <IconClock />
        ) : (
          <IconMail />
        )}
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{invite.email}</ItemTitle>
        <ItemDescription className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <StatusBadge status={status} />
          <span>{formatMoment(invite.createdAt)}</span>
          {/*
           * ON A PHONE THE DATE DOES NOT END IN A DOT. The "·" only separates two things that share
           * a line; here "Invited by" moves to its own line, so the separator would sit alone at the
           * end of the date.
           */}
          <span aria-hidden="true" className="hidden sm:inline">
            ·
          </span>
          <span className="basis-full truncate sm:basis-auto">
            {t("Invited by {{name}}", { name: invite.invitedBy })}
          </span>
        </ItemDescription>
      </ItemContent>
      {/*
       * THE BUTTONS GO ON THEIR OWN LINE ON A PHONE, WHATEVER THEIR NUMBER. A used invitation has
       * only "Remove"; left in the row it stayed beside the address while every other row wrapped
       * its two buttons below, so the same list changed shape from one line to the next.
       */}
      <ItemActions className="max-sm:basis-full">
        {status === "used" ? null : (
          <Button onClick={() => onResend(invite)} size="sm" variant="outline">
            {t("Resend")}
          </Button>
        )}
        <Button
          onClick={() => onRemove(invite)}
          size="sm"
          variant="destructive"
        >
          {t("Remove")}
        </Button>
      </ItemActions>
    </Item>
  );
}

/**
 * The three filters over the waitlist (#615): who the agents are for, the area, and how the person
 * found Turno. Each list is closed and shared with the server, so the menu cannot offer a value the
 * form does not accept.
 *
 * The bar wraps rather than scrolls: three short triggers fit one line at 1440 and two lines at 390,
 * and a hidden "Clear filters" is the only control that appears, so the section never jumps.
 */
const ANY = "any";

function FilterBar({
  filters,
  onChange,
  utm,
  onUtm,
}: {
  filters: Required<WaitlistFilters>;
  onChange: (next: Required<WaitlistFilters>) => void;
  /** What is typed in the post filter; the screen holds it so Clear can empty it too. */
  utm: string;
  onUtm: (value: string) => void;
}) {
  const { t } = useTranslation();
  const active = Boolean(
    filters.profile || filters.area || filters.channel || filters.utmContent,
  );
  const pick = (
    name: keyof WaitlistFilters,
    labels: Record<string, string>,
    list: readonly string[],
    all: string,
    label: string,
  ) => (
    <Select
      onValueChange={(value) =>
        onChange({ ...filters, [name]: value === ANY ? null : value })
      }
      value={filters[name] ?? ANY}
    >
      <SelectTrigger aria-label={label} size="sm">
        <SelectValue>
          {filters[name] ? t(labels[filters[name] as string]) : t(all)}
        </SelectValue>
      </SelectTrigger>
      <SelectContent align="start">
        <SelectGroup>
          <SelectItem value={ANY}>{t(all)}</SelectItem>
          {list.map((value) => (
            <SelectItem key={value} value={value}>
              {t(labels[value])}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
  return (
    <div className="mt-4 flex flex-wrap items-center gap-2">
      {pick(
        "profile",
        WAITLIST_PROFILE_LABELS,
        WAITLIST_PROFILES,
        "Everyone",
        t("Filter by profile"),
      )}
      {pick(
        "area",
        WAITLIST_AREA_LABELS,
        WAITLIST_AREAS,
        "Every area",
        t("Filter by area"),
      )}
      {pick(
        "channel",
        WAITLIST_CHANNEL_LABELS,
        WAITLIST_CHANNELS,
        "Every channel",
        t("Filter by channel"),
      )}
      {/*
       * THE POST'S ID IS TYPED, NOT PICKED (#615): the campaign names each one (li-01-manifesto),
       * and the list only knows the ones already used. The field matches part of a value, so
       * "li-01" finds every post of the first day.
       */}
      <Input
        aria-label={t("Filter by post")}
        className="h-7 w-44 rounded-[min(var(--radius-md),10px)]"
        onChange={(event) => onUtm(event.target.value)}
        placeholder="li-01-manifesto"
        value={utm}
      />
      {active ? (
        <Button
          onClick={() => {
            onUtm("");
            onChange({
              profile: null,
              area: null,
              channel: null,
              utmContent: null,
            });
          }}
          size="sm"
          variant="ghost"
        >
          {t("Clear filters")}
        </Button>
      ) : null}
    </div>
  );
}

/**
 * THE CONTENT of the Admin waitlist, without its Settings shell (#358).
 *
 * The old `/admin/waitlist` route keeps rendering it under `SettingsPage`, and the new
 * People and access page embeds the same component, so no query, dialog or rule is duplicated.
 */
export function WaitlistSettings() {
  const { t } = useTranslation();
  const [flow, setFlow] = useState<InviteFlow | null>(null);
  const [removing, setRemoving] = useState<BetaInvite | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // The filters are the server's: the list is bounded, and a client-side filter over the newest
  // 200 rows would answer "not there" for a person who is (#615).
  const [filters, setFilters] = useState<Required<WaitlistFilters>>({
    profile: null,
    area: null,
    channel: null,
    utmContent: null,
  });
  /*
   * The post filter waits for the typing to stop (#615): a request per keystroke would put six
   * queries in flight for one id, and the list would flicker through every prefix of it.
   */
  const [utm, setUtm] = useState("");
  useEffect(() => {
    const typed = utm.trim();
    if (typed === (filters.utmContent ?? "")) return;
    const timer = setTimeout(() => {
      setFilters((current) => ({ ...current, utmContent: typed || null }));
    }, 300);
    return () => clearTimeout(timer);
  }, [utm, filters.utmContent]);
  const filtering = Boolean(
    filters.profile || filters.area || filters.channel || filters.utmContent,
  );
  const waitlist = useQuery(waitlistQueryOptions(filters));
  const invites = useQuery(betaInvitesQueryOptions());
  const emailStatus = useQuery(emailStatusQueryOptions());

  const entries = waitlist.data ?? [];
  const guests = invites.data ?? [];
  const byEmail = useMemo(
    () => new Map(guests.map((invite) => [invite.email, invite])),
    [guests],
  );

  return (
    <>
      {notice ? (
        <p className="mt-4 text-muted-foreground text-sm" role="status">
          {notice}
        </p>
      ) : null}
      {emailStatus.data && !emailStatus.data.configured ? (
        <p className="mt-4 text-muted-foreground text-sm" role="status">
          {t(
            "Email delivery isn't set up. Approving shows a link to copy and send yourself.",
          )}
        </p>
      ) : null}

      {/*
        THE TWO LISTS SIT ONE UNDER THE OTHER, as the design draws the tab: the waitlist is what
        needs a decision, and the invitations are the record of the ones already sent. They used
        to be two tabs, which hid the second list behind a click nobody had a reason to make.
      */}
      <PageSection
        description={t(
          "Approve an address to send a single-use invitation. It is good for seven days.",
        )}
        title={t("Waitlist")}
      >
        <FilterBar
          filters={filters}
          onChange={setFilters}
          onUtm={setUtm}
          utm={utm}
        />
        {waitlist.isPending ? (
          <LoadingRows />
        ) : waitlist.error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {t("Couldn't load the waitlist.")}
          </p>
        ) : entries.length === 0 ? (
          <PageEmpty
            icon={IconUsers}
            title={
              filtering
                ? t("No one matches these filters")
                : t("No one is waiting")
            }
          >
            {filtering
              ? t("Clear the filters to see everyone on the list.")
              : t("Requests from the site's beta form show here.")}
          </PageEmpty>
        ) : (
          <PageRows>
            {entries.map((entry, index) => (
              <div key={entry.id}>
                <WaitlistRow
                  entry={entry}
                  invite={
                    entry.email
                      ? byEmail.get(entry.email.toLowerCase())
                      : undefined
                  }
                  onApprove={(chosen) => {
                    setNotice(null);
                    setFlow({ kind: "approve", entry: chosen });
                  }}
                  onResend={(invite) => {
                    setNotice(null);
                    setFlow({ kind: "resend", invite });
                  }}
                />
                {index !== entries.length - 1 ? <Separator /> : null}
              </div>
            ))}
          </PageRows>
        )}
      </PageSection>

      <PageSection
        description={t(
          "Every address on the beta guest list, with the state of its invitation.",
        )}
        title={t("Invitations")}
      >
        {invites.isPending ? (
          <LoadingRows />
        ) : invites.error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {t("Couldn't load the guest list.")}
          </p>
        ) : guests.length === 0 ? (
          <PageEmpty icon={IconMail} title={t("No invitations yet")}>
            {t(
              "Approve someone from the waitlist, and their invitation shows here.",
            )}
          </PageEmpty>
        ) : (
          <PageRows>
            {guests.map((invite, index) => (
              <div key={invite.email}>
                <GuestRow
                  invite={invite}
                  onRemove={(chosen) => {
                    setNotice(null);
                    setRemoving(chosen);
                  }}
                  onResend={(chosen) => {
                    setNotice(null);
                    setFlow({ kind: "resend", invite: chosen });
                  }}
                />
                {index !== guests.length - 1 ? <Separator /> : null}
              </div>
            ))}
          </PageRows>
        )}
      </PageSection>

      {flow ? (
        <InviteDialog
          flow={flow}
          key={
            flow.kind === "approve"
              ? `approve-${flow.entry.id}`
              : `resend-${flow.invite.email}`
          }
          onClose={() => setFlow(null)}
          onSent={(outcome) => {
            if (outcome.delivery.sent)
              setNotice(
                t("Invite sent to {{email}}.", {
                  email: outcome.invite.email,
                }),
              );
          }}
        />
      ) : null}
      {removing ? (
        <RemoveInviteDialog
          invite={removing}
          key={removing.email}
          onClose={() => setRemoving(null)}
          onRemoved={(email) =>
            setNotice(
              t("{{email}} was removed from the guest list.", { email }),
            )
          }
        />
      ) : null}
    </>
  );
}
