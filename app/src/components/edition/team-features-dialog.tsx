import {
  type Icon,
  IconAdjustments,
  IconArrowUpRight,
  IconChecks,
  IconDeviceDesktop,
  IconHistory,
  IconListCheck,
  IconLogin2,
  IconMessages,
  IconSchool,
  IconUsers,
  IconUsersGroup,
} from "@tabler/icons-react";
import { Link, type LinkProps } from "@tanstack/react-router";
import type * as React from "react";
import { useEffect, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { feltSeed } from "@/components/agents/bot-face-seed";
import { BotTurnoFace } from "@/components/agents/bot-turno-face";
import { ProviderLogo } from "@/components/auth/provider-logo";
import { TurnoAppIcon } from "@/components/brand/turno-app-icon";
import { buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import i18n from "@/i18n";
import { appConfig } from "@/lib/generated/application-config";
import { markFor } from "@/lib/marks";
import type { NavigationItem } from "@/lib/navigation";
import { businessLinks } from "@/lib/openbot-for-business";
import { cn } from "@/lib/utils";

/**
 * What the team edition has and the personal edition does not, one short line each, in the three
 * things a team gets: its people, where its Bots work, and control over both.
 *
 * Shown where Admin would be: the list, and one way to ask about it.
 */
export const TEAM_FEATURE_GROUPS: readonly {
  title: string;
  features: readonly { title: string; icon: Icon }[];
}[] = [
  {
    title: "For your whole team",
    features: [
      { title: "Sign-in with Google, Microsoft or Okta", icon: IconLogin2 },
      { title: "People, roles and admins", icon: IconUsers },
      { title: "Agents shared with your whole team", icon: IconUsersGroup },
      { title: "Learning shared across the team", icon: IconSchool },
    ],
  },
  {
    title: "Where your agents work",
    features: [
      { title: "Agents in Slack and Microsoft Teams", icon: IconMessages },
      { title: "A computer for each agent", icon: IconDeviceDesktop },
    ],
  },
  {
    title: "In control",
    features: [
      {
        title: "Controls over models, apps and networks",
        icon: IconAdjustments,
      },
      { title: "Rules every agent follows", icon: IconListCheck },
      { title: "Governance for everyone", icon: IconChecks },
      { title: "A full audit trail, with export", icon: IconHistory },
    ],
  },
];

export const TEAM_FEATURES = TEAM_FEATURE_GROUPS.flatMap(
  (group) => group.features,
);

/** Three example rows for the dialog's panel; the badge says what they are. */
/** The felt characters of the first-run tour's team (031, 033, 009), so the two screens match. */
const EXAMPLE_AGENTS = [
  { name: "Marina Alves", role: "Head of sales", seed: feltSeed(31) },
  { name: "Rafael Costa", role: "Account executive", seed: feltSeed(33) },
  { name: "Júlia Nunes", role: "Sales development", seed: feltSeed(9) },
] as const;

/** The official marks of the apps the team feature list names. Okta has none in shared/marks. */
const PANEL_MARKS = [
  { label: "Google", src: markFor("google-color") },
  { label: "Microsoft", src: markFor("microsoft") },
  { label: "Slack", src: markFor("slack") },
  { label: "Microsoft Teams", src: markFor("microsoft-teams") },
] as const;

/*
 * Open or closed, for the one dialog the signed-in layout mounts. Module state so any navigation
 * entry in any skin can open it without a provider of its own.
 */
let open = false;
const listeners = new Set<() => void>();

function setOpen(next: boolean) {
  open = next;
  for (const listener of listeners) listener();
}

export function openTeamFeatures() {
  setOpen(true);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function TeamFeaturesDialog() {
  const isOpen = useSyncExternalStore(subscribe, () => open);
  const { i18n: activeI18n } = useTranslation();
  const links = businessLinks(activeI18n.language);
  // Closed when the layout holding it goes (signing out), so it never reopens by itself later.
  useEffect(() => () => setOpen(false), []);
  return (
    <Dialog onOpenChange={setOpen} open={isOpen}>
      {/*
       * Design System v1.1, §7: 880 wide, the list at the left and a 340 art panel in brand/violet
       * at the right. On a phone it is the whole screen and the art steps aside.
       */}
      <DialogContent className="gap-0 overflow-hidden p-0 sm:max-w-[880px]">
        <div className="grid min-h-0 max-sm:grid-cols-1 sm:grid-cols-[minmax(0,1fr)_340px]">
          <div className="flex min-h-0 flex-col gap-4 overflow-y-auto p-6">
            <DialogHeader className="pr-0">
              <DialogTitle className="pr-8 text-title-page">
                {i18n.t("OpenBot for Business")}
              </DialogTitle>
              <DialogDescription className="text-body-small">
                {i18n.t("Everything you have here, for your whole team.")}
              </DialogDescription>
            </DialogHeader>
            {TEAM_FEATURE_GROUPS.map((group) => (
              <section className="flex flex-col gap-2" key={group.title}>
                <h3 className="text-caption-micro text-(--text-muted) uppercase">
                  {i18n.t(group.title)}
                </h3>
                <ul className="flex flex-col gap-2">
                  {group.features.map((feature) => (
                    <li
                      className="flex items-center gap-2.5 text-body-small text-(--text-default)"
                      key={feature.title}
                    >
                      <feature.icon
                        aria-hidden="true"
                        className="size-4 shrink-0 text-(--icon-active)"
                      />
                      {i18n.t(feature.title)}
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            <p className="text-body-small text-(--text-muted)">
              {i18n.t("And much more…")}
            </p>
            {/* Anchors, not Button: Base UI gives a rendered anchor role="button", and these are links. */}
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <a
                className={buttonVariants()}
                href={links.sales}
                rel="noopener noreferrer"
                target="_blank"
              >
                {i18n.t("Talk to sales")}
              </a>
              <a
                className={buttonVariants({ variant: "ghost" })}
                href={links.plans}
                rel="noopener noreferrer"
                target="_blank"
              >
                {i18n.t("See plans")}
                <IconArrowUpRight aria-hidden="true" />
              </a>
            </div>
          </div>
          {/*
           * The 340px panel is made of the app's own pieces (Design System v1.1, §7): the Turno
           * mark, a card with three example agent rows, and the official marks of the apps a team
           * already uses. It is not the OpenBot orb, which belongs to OpenBot and not to the app.
           */}
          <div className="relative hidden min-h-0 flex-col overflow-hidden border-l border-(--border-default) bg-(--bg-sunken) p-6 sm:flex">
            <div className="flex items-center gap-2.5">
              <TurnoAppIcon size={28} />
              <span className="text-title-section text-(--text-strong)">
                {appConfig.brand.productName}
              </span>
            </div>

            <div className="flex min-h-0 flex-1 flex-col justify-center gap-4 py-6">
              <div className="flex flex-col gap-3 rounded-xl border border-(--border-default) bg-(--bg-surface) p-4 shadow-card">
                <ul className="flex flex-col gap-2.5">
                  {EXAMPLE_AGENTS.map((agent) => (
                    <li
                      className="flex h-9 items-center gap-2.5"
                      key={agent.name}
                    >
                      <span className="relative flex size-6 shrink-0">
                        <BotTurnoFace
                          decorative
                          name={agent.name}
                          seed={agent.seed}
                          size={24}
                        />
                        <span
                          aria-hidden
                          className="absolute -top-px -right-px size-1.5 rounded-full bg-(--status-online) ring-2 ring-(--bg-surface)"
                        />
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-title-item text-(--text-strong)">
                          {agent.name}
                        </span>
                        <span className="truncate text-caption text-(--text-muted)">
                          {i18n.t(agent.role)}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
                <span className="inline-flex h-6 w-fit items-center rounded-full bg-(--bg-muted) px-2.5 text-caption text-(--text-muted)">
                  {i18n.t("Sales team · {{count}} agents", {
                    count: EXAMPLE_AGENTS.length,
                  })}
                </span>
              </div>

              <div>
                <p className="mb-2 text-caption text-(--text-muted)">
                  {i18n.t("Works with")}
                </p>
                <fieldset
                  aria-label={i18n.t("Works with")}
                  className="m-0 flex min-w-0 flex-wrap items-center gap-2 border-0 p-0"
                >
                  {PANEL_MARKS.map((mark) =>
                    mark.src ? (
                      <span
                        aria-label={mark.label}
                        className="grid size-8 place-items-center rounded-md border border-(--border-default) bg-(--bg-surface) shadow-card"
                        key={mark.label}
                        role="img"
                        title={mark.label}
                      >
                        <img alt="" className="size-5" src={mark.src} />
                      </span>
                    ) : null,
                  )}
                  <span
                    aria-label="Okta"
                    className="grid size-8 place-items-center rounded-md border border-(--border-default) bg-(--bg-surface) shadow-card"
                    role="img"
                    title="Okta"
                  >
                    <ProviderLogo
                      className="size-5 text-(--text-strong)"
                      provider="okta"
                    />
                  </span>
                </fieldset>
              </div>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The element a navigation entry is drawn as, for a `render` prop: a link to its page, or for the
 * team features entry a button that opens the dialog. Every frame that draws the navigation list
 * goes through here, so a skin cannot draw that entry as a link to nowhere.
 */
export function navigationRender(
  item: NavigationItem,
  props: NavigationTargetProps = {},
): React.ReactElement {
  if (item.kind === "dialog") {
    /*
     * A real button. A Base UI menu item drawing it has to be told (`nativeButton`), or it treats
     * the element as a non-button and drops the click event its own handler reads. Full width,
     * because a button shrinks to its text where the links beside it fill their row.
     */
    return (
      <button
        {...props}
        className={cn("w-full text-left", props.className)}
        onClick={(event) => {
          props.onClick?.(event);
          openTeamFeatures();
        }}
        type="button"
      />
    );
  }
  return <Link {...props} to={item.to} />;
}

type NavigationTargetProps = {
  /** For a page only: how the link looks while it is the current page. */
  activeProps?: LinkProps["activeProps"];
  "aria-current"?: "page";
  "aria-label"?: string;
  children?: React.ReactNode;
  className?: string;
  onClick?: (event: React.MouseEvent<HTMLElement>) => void;
};

/** The same, as a component, for a frame that draws an entry with children of its own. */
export function NavigationTarget({
  activeProps,
  item,
  onClick,
  ...props
}: NavigationTargetProps & { item: NavigationItem }) {
  if (item.kind === "dialog") {
    return (
      <button
        {...props}
        className={cn("w-full text-left", props.className)}
        onClick={(event) => {
          onClick?.(event);
          openTeamFeatures();
        }}
        type="button"
      />
    );
  }
  return (
    <Link {...props} activeProps={activeProps} onClick={onClick} to={item.to} />
  );
}

/** The personal edition's way to learn about a computer for each Bot. */
export function BusinessComputerLink() {
  const { sales } = businessLinks(i18n.language);
  return (
    <a
      className="text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground"
      href={sales}
      rel="noopener noreferrer"
      target="_blank"
    >
      {i18n.t("Give each agent its own computer with OpenBot for Business.")}
    </a>
  );
}
