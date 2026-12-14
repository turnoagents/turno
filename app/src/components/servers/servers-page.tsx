import {
  IconArrowRight,
  IconLink,
  IconLock,
  IconMessage,
  IconMinus,
  IconPlus,
  IconServer2,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentFace } from "@/components/agents/agent-face";
import { PageShell } from "@/components/layout/page-shell";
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
import { agentListQueryOptions } from "@/lib/agents/queries";
import { addServerMutationOptions } from "@/lib/desktop/servers";
import { desktopShell } from "@/lib/desktop/shell";
import { appConfig } from "@/lib/generated/application-config";
import { PLANS } from "@/lib/onboarding/catalog";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { OtherComputerDialog } from "./new-server-dialog";

const GUIDED_PRIMARY =
  "bg-[#6d5ae6] text-white hover:bg-[#5b48d6] focus-visible:ring-[#6d5ae6]/40 dark:bg-[#6d5ae6] dark:text-white dark:hover:bg-[#7d6bf0] disabled:opacity-50";

/** The three places an agent can work: this Mac, a personal cloud server, a team one. */
type Place = "local" | "personal" | "team";

/** `US$ 39,20` in Portuguese, `US$ 39.20` in English: the separator is the page's, not the price's. */
function money(amount: number, english: boolean): string {
  const rounded = Math.round(amount * 100) / 100;
  const fixed = Number.isInteger(rounded)
    ? String(rounded)
    : rounded.toFixed(2);
  return `US$ ${english ? fixed : fixed.replace(".", ",")}`;
}

/** The plan prices, read from the catalogue so there is one place they live. */
function planPrice(plan: "personal" | "team"): number {
  const match = PLANS[plan].price.match(/(\d+(?:[.,]\d+)?)/);
  return match ? Number((match[1] as string).replace(",", ".")) : 0;
}

/** The team plan's people: two included, and each one from the sixth on costs US$ 10. */
const INCLUDED_PEOPLE = 5;
const EXTRA_PERSON = 10;

/**
 * Add a server (#387). The CEO's reference of 21/11, drawn with the app's own pieces.
 *
 * Three places, one radio group: this Mac, which is free; a personal cloud server, for one person;
 * and a team one, with a people count. The summary on the right says what the chosen place costs
 * with the beta's 20% for three months, and the button is the one way on. A place that is this Mac
 * needs no terms and no card: the button simply keeps the person on it.
 *
 * "Outras opções" in the corner is the three ways in that are not one of these plans: another
 * workspace on this computer, a server on another computer (the #392 screen), and joining a server
 * that already exists.
 */
export function ServersPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const english = i18n.language.startsWith("en");

  const agents = useQuery(agentListQueryOptions());
  const team = teamOf(agents.data);
  const [place, setPlace] = useState<Place>("personal");
  const [people, setPeople] = useState(INCLUDED_PEOPLE);
  const [accepted, setAccepted] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [otherOpen, setOtherOpen] = useState(false);

  const personalPrice = planPrice("personal");
  const teamBase = planPrice("team");
  const extras = Math.max(0, people - INCLUDED_PEOPLE);
  const teamFull = teamBase + extras * EXTRA_PERSON;
  const full = place === "team" ? teamFull : personalPrice;
  const beta = full * 0.8;
  const local = place === "local";

  return (
    <PageShell
      title={t("Add server")}
      view={<OtherOptions onAdd={setAddOpen} onOther={setOtherOpen} />}
    >
      <div className="mx-auto w-full max-w-[1040px] px-4 pb-24 sm:px-6">
        <header className="mx-auto mb-7 max-w-[62ch] text-center">
          {/* The person's own agents, above the question: the screen is about where they work. */}
          <FaceRow people={team} />
          <h1 className="mt-4 text-[26px] leading-tight font-semibold tracking-[-0.01em] text-balance">
            {t("Where will your agents work?")}
          </h1>
          <p className="mt-2 text-[15px] leading-relaxed text-pretty text-muted-foreground">
            {t(
              "On your computer it's free. In the cloud, they work around the clock, even with your computer closed.",
            )}
          </p>
        </header>

        <div className="grid overflow-hidden rounded-[18px] border border-border bg-card shadow-sm lg:grid-cols-[1.35fr_1fr]">
          <div
            aria-labelledby="servers-place-label"
            className="flex flex-col gap-2.5 p-5"
            role="radiogroup"
          >
            <p
              className="px-0.5 pb-1 text-[12px] font-semibold tracking-[0.06em] text-muted-foreground uppercase"
              id="servers-place-label"
            >
              {t("Choose a place")}
            </p>

            <PlaceRow
              checked={place === "local"}
              description={t(
                "Runs on this computer while it's on. Free for personal use; commercial use needs a paid plan.",
              )}
              name={t("Your computer")}
              onPick={() => setPlace("local")}
              price={
                <span className="text-[17px] font-semibold">{t("Free")}</span>
              }
            />

            <PlaceRow
              checked={place === "personal"}
              description={t(
                "For one person. Your own cloud server, on around the clock.",
              )}
              name={t("Cloud Personal")}
              onPick={() => setPlace("personal")}
              price={
                <Price
                  amount={personalPrice * 0.8}
                  english={english}
                  full={personalPrice}
                  perMonth={t("per month")}
                />
              }
            />

            <PlaceRow
              checked={place === "team"}
              description={t(
                "Up to 5 people on the same server. US$ 10 per person from the 6th.",
              )}
              name={
                <>
                  {t("Cloud Team")}
                  <span className="rounded-full bg-(--brand-accent)/12 px-2 py-0.5 text-[11px] font-semibold text-(--brand-accent)">
                    {t("For teams")}
                  </span>
                </>
              }
              onPick={() => setPlace("team")}
              price={
                <Price
                  amount={teamFull * 0.8}
                  english={english}
                  full={teamFull}
                  perMonth={t("per month")}
                />
              }
            >
              {place === "team" ? (
                <span className="mt-3 flex items-center gap-2.5 text-[13px] text-foreground tabular-nums">
                  <Stepper
                    label={t("One person fewer")}
                    onClick={() => setPeople(Math.max(2, people - 1))}
                    sign="minus"
                    disabled={people <= 2}
                  />
                  <span className="min-w-16 text-center">
                    {t("{{count}} people", { count: people })}
                  </span>
                  <Stepper
                    label={t("One more person")}
                    onClick={() => setPeople(people + 1)}
                    sign="plus"
                  />
                </span>
              ) : null}
            </PlaceRow>
          </div>

          <aside
            aria-live="polite"
            className="flex flex-col border-t border-border bg-(--ws-sidebar) p-5 lg:border-t-0 lg:border-l"
          >
            <div className="flex flex-col gap-2.5 text-[14px] tabular-nums">
              {local ? (
                <SummaryLine amount={t("Free")} label={t("Your computer")} />
              ) : (
                <>
                  {/*
                   * The plan's own price, then the extra people as their own line, then the
                   * discount over both — the reference's layout for a team of six.
                   */}
                  <SummaryLine
                    amount={money(
                      place === "team" ? teamBase : personalPrice,
                      english,
                    )}
                    label={
                      place === "team"
                        ? t("Cloud Team, up to {{count}} people", {
                            count: INCLUDED_PEOPLE,
                          })
                        : t("Cloud Personal")
                    }
                  />
                  {extras > 0 ? (
                    <SummaryLine
                      amount={money(extras * EXTRA_PERSON, english)}
                      label={t(
                        extras === 1
                          ? "{{count}} extra person"
                          : "{{count}} extra people",
                        { count: extras },
                      )}
                    />
                  ) : null}
                  <SummaryLine
                    amount={`−${money(full * 0.2, english)}`}
                    discount
                    label={t("Beta discount (20%)")}
                  />
                </>
              )}
            </div>
            <div className="mt-4 flex items-baseline gap-2 border-t border-border pt-4 tabular-nums">
              <b className="text-[34px] leading-none font-bold tracking-[-0.02em]">
                {local ? t("Free") : money(beta, english)}
              </b>
              {local ? null : (
                <span className="text-[13px] text-muted-foreground">
                  {t("per month")}
                </span>
              )}
            </div>
            <p className="mt-1 text-[12.5px] text-muted-foreground tabular-nums">
              {local
                ? t("No card. Change your mind anytime.")
                : t("For 3 months. Then {{price}} per month.", {
                    price: money(full, english),
                  })}
            </p>
            <WhoWorks here={team} local={local} />
            <div className="min-h-5 flex-1" />
            {local ? null : (
              <label className="mt-4 flex items-start gap-2.5 text-[13px] leading-relaxed">
                <input
                  checked={accepted}
                  className="mt-0.5 size-4 accent-(--brand-accent)"
                  onChange={(event) => setAccepted(event.target.checked)}
                  type="checkbox"
                />
                <span>
                  {t("I accept the")}{" "}
                  <a
                    className="underline underline-offset-3"
                    href="https://turnoagents.com/privacidade"
                    rel="noopener noreferrer"
                    target="_blank"
                  >
                    {t("privacy policy")}
                  </a>{" "}
                  {t("and the")}{" "}
                  <a
                    className="underline underline-offset-3"
                    href="https://turnoagents.com/termos"
                    rel="noopener noreferrer"
                    target="_blank"
                  >
                    {t("terms of use")}
                  </a>
                  .
                </span>
              </label>
            )}
            <Button
              className={cn(
                "mt-3 h-11 w-full rounded-xl text-[14.5px]",
                // The reference's violet for a paid place, and the plain strong colour for this
                // Mac, which costs nothing and needs no terms.
                local
                  ? "bg-foreground text-background hover:bg-foreground/85"
                  : GUIDED_PRIMARY,
              )}
              data-testid="servers-create"
              disabled={!desktopShell() || (!local && !accepted)}
              onClick={() => {
                // This Mac is the workspace it already is: nothing to buy, back where they were.
                if (local) void navigate({ to: "/" });
                // A cloud plan starts the server it names; the licence and the card are the
                // paywall's own screen, which this one hands over to.
                else void navigate({ to: "/settings/this-computer" });
              }}
            >
              {local ? t("Keep using my computer") : t("Create server")}
              <IconArrowRight aria-hidden="true" className="size-4" />
            </Button>
            {local ? null : (
              <p className="mt-2.5 flex items-center justify-center gap-1.5 text-[12px] text-muted-foreground">
                <IconLock aria-hidden="true" className="size-3" stroke={2} />
                {t("Secure payment by Stripe. Cancel anytime.")}
              </p>
            )}
          </aside>
        </div>

        <section className="mt-3.5 flex flex-col items-start gap-3 rounded-[14px] border border-border bg-card px-5 py-4 sm:flex-row sm:items-center">
          <div className="min-w-0 flex-1">
            <h2 className="text-[14px] font-semibold">{t("Business")}</h2>
            <p className="mt-0.5 text-[13px] text-muted-foreground">
              {t(
                "Integration with your company's systems (ERP, CRM and single sign-on), a dedicated server and support with response times.",
              )}
            </p>
          </div>
          <Button className="h-9 w-full shrink-0 sm:w-auto" variant="outline">
            <IconMessage aria-hidden="true" className="size-3.5" stroke={2} />
            {t("Talk to us")}
          </Button>
        </section>
      </div>

      <AddServerDialog onOpenChange={setAddOpen} open={addOpen} />
      <OtherComputerDialog onOpenChange={setOtherOpen} open={otherOpen} />
    </PageShell>
  );
}

/**
 * "Outras opções": the three ways in that are not one of the plans. On a phone the label goes and
 * the dots stay, as the reference draws it.
 */
function OtherOptions({
  onAdd,
  onOther,
}: {
  onAdd: (open: boolean) => void;
  onOther: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex justify-end">
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <button
              aria-label={t("Other options")}
              className="inline-flex h-8 min-w-8 items-center justify-center gap-1.5 rounded-md px-2.5 text-[13px] font-medium text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              data-testid="servers-other-options"
              type="button"
            />
          }
        >
          <span className="hidden sm:inline">{t("Other options")}</span>
          <svg
            aria-hidden="true"
            fill="none"
            height="14"
            stroke="currentColor"
            strokeLinecap="round"
            strokeWidth="2"
            viewBox="0 0 24 24"
            width="14"
          >
            <circle cx="5" cy="12" r="1" />
            <circle cx="12" cy="12" r="1" />
            <circle cx="19" cy="12" r="1" />
          </svg>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-[286px] p-1.5">
          {/* "Novo servidor neste computador" opened the join-by-address window (there is no way to make a
              second workspace on this Mac yet), so it is gone until there is (CEO, 13/12). */}
          <DropdownMenuItem
            className="items-start gap-2.5 px-2.5 py-2"
            onClick={() => onOther(true)}
          >
            <IconServer2
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0 text-muted-foreground"
              stroke={1.8}
            />
            <span className="min-w-0">
              <span className="block text-[13px] leading-snug">
                {t("New server on another computer")}
              </span>
              <span className="block text-[12px] leading-snug text-muted-foreground">
                {t("Your Linux box or VPS, with one command.")}
              </span>
            </span>
          </DropdownMenuItem>
          <DropdownMenuItem
            className="items-start gap-2.5 px-2.5 py-2"
            onClick={() => onAdd(true)}
          >
            <IconLink
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0 text-muted-foreground"
              stroke={1.8}
            />
            <span className="min-w-0">
              <span className="block text-[13px] leading-snug">
                {t("Join a server")}
              </span>
              <span className="block text-[12px] leading-snug text-muted-foreground">
                {t("By its address, with your account.")}
              </span>
            </span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** The most faces either the row or the summary draws, as the reference does. */
const TEAM_FACES = 4;

/**
 * The reference's own four, for a person who has no agents yet: the screen still shows what a team
 * looks like, and never an empty row. They are labels, not people who exist.
 */
const EXAMPLE_TEAM: readonly TeamMember[] = [
  { name: "Turno", seed: "turno2:circle:calm:none:blue" },
  { name: "Vendas", seed: "turno2:squircle:bright:none:coral" },
  { name: "Atendimento", seed: "turno2:egg:calm:none:teal" },
  { name: "Finanças", seed: "turno2:square:smile:none:amber" },
];

type TeamMember = {
  name: string;
  seed: string;
  imageUrl?: string | null;
};

/**
 * Up to four of the person's own agents, by the seed the roster already draws them from. A seed
 * carries its own expression; passing one of the old names ("happy", "wink") leaves the eyes blank
 * in the turno2 family, so nothing here sets an expression.
 */
function teamOf(
  agents:
    | readonly {
        name: string;
        avatarSeed: string;
        avatarImageUrl?: string | null;
      }[]
    | undefined,
): {
  members: readonly TeamMember[];
  extra: number;
  real: boolean;
} {
  const real = (agents ?? []).filter((agent) => agent.name.trim() !== "");
  if (real.length === 0) {
    return { members: EXAMPLE_TEAM, extra: 0, real: false };
  }
  return {
    members: real.slice(0, TEAM_FACES).map((agent) => ({
      name: agent.name,
      seed: agent.avatarSeed,
      imageUrl: agent.avatarImageUrl,
    })),
    extra: Math.max(0, real.length - TEAM_FACES),
    real: true,
  };
}

/** The queue of faces above the question. */
function FaceRow({
  people,
}: {
  people: { members: readonly TeamMember[]; extra: number; real: boolean };
}) {
  const { t } = useTranslation();
  return (
    <ul
      aria-label={t("Who will work")}
      className="mx-auto flex items-center justify-center"
      data-testid="servers-faces"
    >
      {people.members.map((member, index) => (
        <li
          className={cn("relative", index > 0 && "-ml-2.5")}
          key={`${member.seed}:${member.name}`}
          style={{ zIndex: people.members.length - index }}
        >
          <span className="block rounded-full bg-card p-0.5 ring-1 ring-border">
            <AgentFace
              imageUrl={member.imageUrl}
              name={member.name}
              seed={member.seed}
              size={38}
            />
          </span>
        </li>
      ))}
      {people.extra > 0 ? (
        <li className="relative -ml-2.5 grid size-[42px] place-items-center rounded-full bg-card text-[11px] font-semibold ring-1 ring-border">
          +{people.extra}
        </li>
      ) : null}
    </ul>
  );
}

/** The summary's "Quem vai trabalhar": the same faces, smaller, and what happens to them. */
function WhoWorks({
  here,
  local,
}: {
  here: { members: readonly TeamMember[]; extra: number; real: boolean };
  local: boolean;
}) {
  const { t } = useTranslation();
  const [first, ...rest] = here.members;
  const names = rest.map((member) => member.name);
  return (
    <div
      className="mt-5 border-t border-border pt-4"
      data-testid="servers-who-works"
    >
      <p className="text-[12px] font-semibold tracking-[0.04em] text-muted-foreground uppercase">
        {t("Who will work")}
      </p>
      <div className="mt-2 flex items-center gap-1">
        {here.members.slice(0, TEAM_FACES).map((member, index) => (
          <span
            className={cn(index > 0 && "-ml-1.5")}
            key={`${member.seed}:${member.name}`}
          >
            <span className="block rounded-full bg-(--ws-sidebar) p-0.5 ring-1 ring-border">
              <AgentFace
                imageUrl={member.imageUrl}
                name={member.name}
                seed={member.seed}
                size={24}
              />
            </span>
          </span>
        ))}
        {here.extra > 0 ? (
          <span className="ml-1 text-[12px] font-medium text-muted-foreground tabular-nums">
            +{here.extra}
          </span>
        ) : null}
      </div>
      <p className="mt-2 text-[13px] leading-relaxed text-pretty text-muted-foreground">
        {local
          ? t("They work while this computer is on.")
          : t("{{names}} start as soon as the server is ready.", {
              names: [first?.name, ...names].filter(Boolean).join(", "),
            })}
      </p>
    </div>
  );
}

/** One place, as a radio the whole card presses. */
function PlaceRow({
  checked,
  children,
  description,
  name,
  onPick,
  price,
}: {
  checked: boolean;
  children?: React.ReactNode;
  description: string;
  name: React.ReactNode;
  onPick: () => void;
  price: React.ReactNode;
}) {
  return (
    <label
      className={cn(
        "relative grid cursor-pointer grid-cols-[20px_minmax(0,1fr)] items-start gap-3.5 rounded-[14px] border p-4 transition-colors lg:grid-cols-[20px_minmax(0,1fr)_auto]",
        checked
          ? "border-(--brand-accent)/45 bg-(--brand-accent)/8"
          : "border-border hover:border-(--ws-chevron)",
      )}
    >
      <input
        checked={checked}
        className="sr-only"
        name="servers-place"
        onChange={onPick}
        type="radio"
        value={checked ? "on" : "off"}
      />
      <span
        aria-hidden="true"
        className={cn(
          "mt-0.5 grid size-[18px] place-items-center rounded-full border-[1.5px]",
          checked ? "border-(--brand-accent)" : "border-(--ws-chevron)",
        )}
      >
        {checked ? (
          <span className="size-2 rounded-full bg-(--brand-accent)" />
        ) : null}
      </span>
      <span className="min-w-0">
        <span className="flex flex-wrap items-center gap-2 text-[15px] font-semibold">
          {name}
        </span>
        <span className="mt-1 block text-[13px] leading-relaxed text-muted-foreground">
          {description}
        </span>
        {children}
      </span>
      <span className="col-start-2 text-left whitespace-nowrap lg:col-start-3 lg:text-right">
        {price}
      </span>
    </label>
  );
}

/** `US$ 29` struck through and `US$ 23,20` beside it, with the period under it. */
function Price({
  amount,
  english,
  full,
  perMonth,
}: {
  amount: number;
  english: boolean;
  full: number;
  perMonth: string;
}) {
  return (
    <>
      <s className="mr-1.5 text-[13px] text-muted-foreground tabular-nums">
        {money(full, english)}
      </s>
      <b className="text-[20px] font-semibold tracking-[-0.01em] tabular-nums">
        {money(amount, english)}
      </b>
      <small className="ml-1 inline text-[12px] font-normal text-muted-foreground lg:mt-0.5 lg:ml-0 lg:block">
        {perMonth}
      </small>
    </>
  );
}

function Stepper({
  disabled,
  label,
  onClick,
  sign,
}: {
  disabled?: boolean;
  label: string;
  onClick: () => void;
  sign: "minus" | "plus";
}) {
  const Glyph = sign === "minus" ? IconMinus : IconPlus;
  return (
    <button
      aria-label={label}
      className="grid size-7 place-items-center rounded-lg border border-border bg-card outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40"
      disabled={disabled}
      onClick={(event) => {
        event.preventDefault();
        onClick();
      }}
      type="button"
    >
      <Glyph aria-hidden="true" className="size-3.5" stroke={2} />
    </button>
  );
}

function SummaryLine({
  amount,
  discount = false,
  label,
}: {
  amount: string;
  discount?: boolean;
  label: string;
}) {
  return (
    <div className="flex justify-between gap-3">
      <span className="text-foreground">{label}</span>
      <span
        className={cn(
          "font-medium",
          discount ? "text-[--ok]" : "text-foreground",
        )}
      >
        {amount}
      </span>
    </div>
  );
}

/** Join a server: its address, and the account's sign-in for it. */
function AddServerDialog({
  onOpenChange,
  open,
}: {
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const { t } = useTranslation();
  const [address, setAddress] = useState("");
  const add = useMutation(addServerMutationOptions(queryClient));
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Join a server")}</DialogTitle>
          <DialogDescription>
            {t("The address of a {{product}} that already exists.", {
              product: appConfig.brand.productName,
            })}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Input
            aria-label={t("Server address")}
            autoFocus
            onChange={(event) => setAddress(event.target.value)}
            placeholder="app.turnoagents.com"
            value={address}
          />
          {add.error ? (
            <p className="mt-2 text-sm text-destructive" role="alert">
              {t(
                "Couldn't reach that server. Check the address and try again.",
              )}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button onClick={() => onOpenChange(false)} variant="ghost">
            {t("Cancel")}
          </Button>
          <Button
            disabled={address.trim() === "" || add.isPending}
            onClick={() => add.mutate(address.trim())}
          >
            {t("Sign in")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
