import {
  IconBellRinging,
  IconChevronRight,
  IconGauge,
  IconRadar,
} from "@tabler/icons-react";
import {
  keepPreviousData,
  type UseQueryResult,
  useMutation,
  useQuery,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, useState } from "react";
import { useTranslation } from "react-i18next";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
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
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import i18n from "@/i18n";
import {
  setCapabilityMutationOptions,
  setEnterpriseSettingMutationOptions,
} from "@/lib/enterprise/mutations";
import {
  type BotCheckInMetrics,
  type CheckInMetrics,
  type CheckInSkipReason,
  checkInMetricsQueryOptions,
  type EnterpriseOverview,
  enterpriseOverviewQueryOptions,
} from "@/lib/enterprise/queries";
import { queryClient } from "@/query-client";

type Days = CheckInMetrics["days"];

const PERIODS: Record<Days, string> = {
  7: "Last 7 days",
  30: "Last 30 days",
};

/** Why check-ins were skipped, in the order the page lists them. */
const SKIPPED_BECAUSE: Record<CheckInSkipReason, string> = {
  off_admin: "Turned off by an admin",
  off_person: "Turned off by the person",
  paused: "Agent paused",
  capped: "Over the daily limit",
  no_sources: "Nothing it could read",
  unreachable: "Conversation gone",
  busy: "Another one still running",
};

/** A count as people read it, with the thousands separated. */
const number = (count: number) => count.toLocaleString(i18n.language);

const plural = (count: number, one: string, many: string) =>
  `${number(count)} ${count === 1 ? one : many}`;

const percent = (share: number) => `${Math.round(share * 100)}%`;

/** Check-ins that reached the model, whatever they found. */
const ran = (bot: BotCheckInMetrics) =>
  bot.runs.quiet + bot.runs.raised + bot.runs.failed;

const skipped = (bot: BotCheckInMetrics) =>
  Object.values(bot.runs.skipped).reduce((sum, count) => sum + count, 0);

/**
 * Admin, Check-ins: the switch and the daily limit, then how each Bot's check-ins went.
 *
 * The switch is the same "Check-ins" capability Permissions lists, at the organization's
 * scope; roles and groups are set there. The numbers are counts only: the server sends no titles
 * and no people, because what a check-in raised came from somebody's own apps.
 */
export function CheckInsPage() {
  const { t } = useTranslation();
  const overview = useQuery(enterpriseOverviewQueryOptions());
  const [days, setDays] = useState<Days>(7);
  /*
   * The previous window's numbers stay up while the other loads, so switching between 7 and 30 days
   * changes the figures in place instead of emptying the section.
   */
  const metrics = useQuery({
    ...checkInMetricsQueryOptions(days),
    placeholderData: keepPreviousData,
  });

  return (
    <SettingsPage
      description={t(
        "Agents check the apps people connected and tell them when something needs them, at most once an hour. They never act without asking.",
      )}
      title={t("Check-ins")}
    >
      {overview.isPending ? null : overview.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {t("Couldn't load check-in settings. Reload the page.")}
        </p>
      ) : (
        <CheckInSettings data={overview.data} />
      )}
      <Activity days={days} metrics={metrics} onDays={setDays} />
    </SettingsPage>
  );
}

function CheckInSettings({ data }: { data: EnterpriseOverview }) {
  const { t } = useTranslation();
  const setCapability = useMutation(setCapabilityMutationOptions(queryClient));
  const setSetting = useMutation(
    setEnterpriseSettingMutationOptions(queryClient),
  );
  const [limitOpen, setLimitOpen] = useState(false);
  const capability = data.capabilities.find(
    (row) => row.capability === "proactive",
  );
  const on = capability
    ? (capability.organization ?? capability.default)
    : true;
  const overrides = capability
    ? Object.keys(capability.roles).length +
      Object.keys(capability.groups).length
    : 0;
  const saving = setCapability.isPending || setSetting.isPending;
  const failure = setCapability.error ?? setSetting.error;

  return (
    <PageSection
      description={
        <>
          {t(
            "These apply to everybody. To change who gets check-ins by role or group, use",
          )}{" "}
          <Link className="underline" to="/admin/permissions">
            {t("Permissions")}
          </Link>
          .
        </>
      }
      title={t("Settings")}
    >
      <PageRows>
        <Item size="sm">
          <ItemMedia variant="icon">
            <IconRadar />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{t("Check-ins")}</ItemTitle>
            <ItemDescription>
              {on
                ? t("Agents check in for everybody.")
                : t("Off. No agent checks in for anybody.")}
              {overrides > 0
                ? ` ${t("{{overrides}} change that for some people.", {
                    overrides: plural(
                      overrides,
                      t("role or group override"),
                      t("role or group overrides"),
                    ),
                  })}`
                : ""}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Switch
              aria-label={t("Check-ins")}
              checked={on}
              disabled={saving}
              onCheckedChange={(checked) =>
                setCapability.mutate({
                  scopeKind: "organization",
                  scopeId: "",
                  capability: "proactive",
                  allowed: checked,
                })
              }
            />
          </ItemActions>
        </Item>
        <Separator />
        <Item
          render={<button onClick={() => setLimitOpen(true)} type="button" />}
          size="sm"
        >
          <ItemMedia variant="icon">
            <IconGauge />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{t("Daily limit")}</ItemTitle>
            <ItemDescription>
              {t("Up to {{runs}} a day per agent for each person", {
                runs: plural(
                  data.settings.proactiveDailyRuns,
                  t("check-in"),
                  t("check-ins"),
                ),
              })}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <IconChevronRight className="size-4 text-muted-foreground" />
          </ItemActions>
        </Item>
      </PageRows>
      {failure ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failure.message}
        </p>
      ) : null}
      <DailyLimitDialog
        initial={data.settings.proactiveDailyRuns}
        onClose={() => setLimitOpen(false)}
        onSave={(value) =>
          setSetting.mutate(
            { key: "proactiveDailyRuns", value },
            { onSuccess: () => setLimitOpen(false) },
          )
        }
        open={limitOpen}
        saving={setSetting.isPending}
      />
    </PageSection>
  );
}

function Activity({
  days,
  metrics,
  onDays,
}: {
  days: Days;
  metrics: UseQueryResult<CheckInMetrics>;
  onDays: (days: Days) => void;
}) {
  const { t } = useTranslation();
  const [openBot, setOpenBot] = useState<string | undefined>();
  const bot = metrics.data?.bots.find((row) => row.agentId === openBot);

  return (
    <PageSection
      action={
        <Select
          onValueChange={(value) => onDays(Number(value) === 30 ? 30 : 7)}
          value={String(days)}
        >
          <SelectTrigger aria-label={t("Period")} size="sm">
            <SelectValue>{t(PERIODS[days])}</SelectValue>
          </SelectTrigger>
          <SelectContent align="end">
            <SelectGroup>
              <SelectItem value="7">{t(PERIODS[7])}</SelectItem>
              <SelectItem value="30">{t(PERIODS[30])}</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
      }
      description={t(
        "Acceptance is how many items people started, out of the ones they started or hid.",
      )}
      title={t("Activity")}
    >
      {metrics.isPending ? null : metrics.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {t("Couldn't load check-in activity. Reload the page.")}
        </p>
      ) : (
        <>
          <PageRows>
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconBellRinging />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{t("Pings sent")}</ItemTitle>
                <ItemDescription>
                  {metrics.data.pings.itemsPerPing === null
                    ? t(
                        "Each one folds a person's waiting items from every agent into one message.",
                      )
                    : t("{{average}} items in each, on average", {
                        average: metrics.data.pings.itemsPerPing.toFixed(1),
                      })}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <span className="text-sm tabular-nums">
                  {number(metrics.data.pings.sent)}
                </span>
              </ItemActions>
            </Item>
          </PageRows>
          {metrics.data.bots.length === 0 ? (
            <PageEmpty icon={IconRadar} title={t("No check-ins yet")}>
              {t("An agent starts checking in once somebody talks to it.")}
            </PageEmpty>
          ) : (
            <PageRows>
              {metrics.data.bots.map((row, index) => (
                <Fragment key={row.agentId}>
                  {index > 0 ? <Separator /> : null}
                  <BotRow bot={row} onOpen={() => setOpenBot(row.agentId)} />
                </Fragment>
              ))}
            </PageRows>
          )}
        </>
      )}
      {bot ? (
        <BotDialog
          bot={bot}
          days={days}
          onClose={() => setOpenBot(undefined)}
        />
      ) : null}
    </PageSection>
  );
}

function BotRow({
  bot,
  onOpen,
}: {
  bot: BotCheckInMetrics;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Item render={<button onClick={onOpen} type="button" />} size="sm">
      <ItemMedia>
        <AbstractAvatar
          imageUrl={bot.avatarImageUrl}
          name={bot.name}
          seed={bot.avatarSeed}
          size={28}
        />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{bot.name}</ItemTitle>
        <ItemDescription>
          {[
            plural(bot.peopleOn, t("person"), t("people")),
            plural(ran(bot), t("check-in"), t("check-ins")),
            plural(bot.items.raised, t("item"), t("items")),
          ].join(" · ")}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        {bot.acceptance === null ? (
          <span className="text-muted-foreground text-sm">
            {t("No answers yet")}
          </span>
        ) : (
          <span className="text-sm tabular-nums">
            {t("{{percent}} started", { percent: percent(bot.acceptance) })}
          </span>
        )}
        <IconChevronRight className="size-4 text-muted-foreground" />
      </ItemActions>
    </Item>
  );
}

/** One Bot's whole breakdown for the window. */
function BotDialog({
  bot,
  days,
  onClose,
}: {
  bot: BotCheckInMetrics;
  days: Days;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const reasons = (Object.keys(SKIPPED_BECAUSE) as CheckInSkipReason[]).filter(
    (reason) => bot.runs.skipped[reason] > 0,
  );
  return (
    <Dialog onOpenChange={(next) => (next ? undefined : onClose())} open>
      <DialogContent>
        <DialogHeader>
          <div className="flex items-center gap-3">
            <AbstractAvatar
              imageUrl={bot.avatarImageUrl}
              name={bot.name}
              seed={bot.avatarSeed}
              size={32}
            />
            <div className="flex min-w-0 flex-col gap-0.5">
              <DialogTitle>{bot.name}</DialogTitle>
              <DialogDescription>
                {t(
                  bot.peopleOn === 1
                    ? "{{period}}. 1 person has check-ins on now."
                    : "{{period}}. {{people}} people have check-ins on now.",
                  {
                    period: t(PERIODS[days]),
                    people: bot.peopleOn,
                  },
                )}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <DialogBody className="mt-4 gap-6 overflow-y-auto">
          <div className="grid grid-cols-3 gap-4">
            <Stat
              label={t("Acceptance")}
              value={
                bot.acceptance === null
                  ? t("None yet")
                  : percent(bot.acceptance)
              }
            />
            <Stat label={t("Items raised")} value={number(bot.items.raised)} />
            <Stat label={t("Sent in a ping")} value={number(bot.pinged)} />
          </div>
          <Breakdown
            rows={[
              [t("Found nothing"), bot.runs.quiet],
              [t("Raised something"), bot.runs.raised],
              [t("Couldn't finish"), bot.runs.failed],
              [t("Skipped before looking"), skipped(bot)],
              ...reasons.map(
                (reason) =>
                  [
                    t(SKIPPED_BECAUSE[reason]),
                    bot.runs.skipped[reason],
                    true,
                  ] as [string, number, boolean],
              ),
            ]}
            title={t("Check-ins")}
          />
          <Breakdown
            rows={[
              [t("Started"), bot.items.started],
              [t("Hidden"), bot.items.hidden],
              [t("Cleared by the agent"), bot.items.cleared],
              [t("Still open"), bot.items.open],
            ]}
            title={t("Items")}
          />
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={onClose} size="sm" type="button">
            {t("Done")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <p className="truncate text-muted-foreground text-xs">{label}</p>
      <p className="mt-0.5 font-semibold text-xl tabular-nums">{value}</p>
    </div>
  );
}

/** A heading over label and count pairs. A third `true` indents a row under the one before it. */
function Breakdown({
  rows,
  title,
}: {
  rows: (readonly [string, number] | readonly [string, number, boolean])[];
  title: string;
}) {
  return (
    <section>
      <h3 className="font-medium text-sm">{title}</h3>
      <dl className="mt-2 grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1.5 text-sm">
        {rows.map(([label, count, nested]) => (
          <Fragment key={label}>
            <dt
              className={
                nested
                  ? "truncate pl-4 text-muted-foreground"
                  : "truncate text-muted-foreground"
              }
            >
              {label}
            </dt>
            <dd className="text-right tabular-nums">{number(count)}</dd>
          </Fragment>
        ))}
      </dl>
    </section>
  );
}

function DailyLimitDialog({
  initial,
  onClose,
  onSave,
  open,
  saving,
}: {
  initial: number;
  onClose: () => void;
  onSave: (value: number) => void;
  open: boolean;
  saving: boolean;
}) {
  const { t } = useTranslation();
  const [value, setValue] = useState(String(initial));
  const parsed = Number(value);
  const valid =
    value.trim() !== "" &&
    Number.isInteger(parsed) &&
    parsed >= 1 &&
    parsed <= 1440;
  return (
    <Dialog
      onOpenChange={(next) => (next ? setValue(String(initial)) : onClose())}
      open={open}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Daily limit")}</DialogTitle>
        </DialogHeader>
        <DialogBody className="mt-4 gap-2">
          <Label htmlFor="check-in-daily-limit">
            {t("Check-ins a day per agent, for each person")}
          </Label>
          <Input
            id="check-in-daily-limit"
            inputMode="numeric"
            onChange={(event) => setValue(event.target.value)}
            value={value}
          />
          <p className="text-muted-foreground text-xs">
            {t("24 is once an hour. Skipped check-ins don't count.")}
          </p>
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={onClose} size="sm" type="button" variant="outline">
            {t("Cancel")}
          </Button>
          <Button
            disabled={!valid || saving}
            onClick={() => onSave(parsed)}
            size="sm"
            type="button"
          >
            {saving ? t("Saving…") : t("Save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
