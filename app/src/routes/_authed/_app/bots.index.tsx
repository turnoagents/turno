import {
  IconBook,
  IconBrain,
  IconChevronRight,
  IconPlus,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { z } from "zod";
import { NewBotSheet } from "@/components/agents/new-bot-sheet";
import { ReadyAgents } from "@/components/agents/ready/ready-agents";
import { BotRoster } from "@/components/bots/bot-roster";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import i18n from "@/i18n";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { icons } from "@/lib/icons";
import { cn } from "@/lib/utils";

/** Just longer than the sheet's 200ms exit, so it has finished sliding away before the page changes. */
const SHEET_CLOSE_MS = 240;

/** Creating a Bot is a search-parameter state, so the roster stays mounted and Back closes it. */
export const Route = createFileRoute("/_authed/_app/bots/")({
  validateSearch: z.object({
    new: z.boolean().optional(),
    /** `ready`: the ready-made agents, as a tab of this page. Absent, the person's own Bots. */
    tab: z.enum(["ready"]).optional(),
    /** The ready-made area and search, carried from a card and back from its page. */
    area: z.string().max(80).optional(),
    q: z.string().max(200).optional(),
  }),
  component: BotsPage,
});

function BotsPage() {
  const { new: creating, tab, area, q } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <BotsScreen
      creating={creating === true}
      ready={tab === "ready"}
      readyArea={area}
      readyQuery={q}
      onClose={() => void navigate({ search: {} })}
      onCreated={(agentId) => {
        /*
         * Close first, then go. Navigating straight to the Bot unmounted this page with the sheet
         * still on it, so it vanished instead of sliding away. Replacing the `?new` entry means Back
         * from the new Bot lands on the roster, not on an empty sheet.
         */
        void navigate({ replace: true, search: {} });
        window.setTimeout(
          () =>
            void navigate({
              params: { agentId },
              search: {},
              to: "/bots/$agentId",
            }),
          SHEET_CLOSE_MS,
        );
      }}
    />
  );
}

/** The page itself, apart from the route's search and navigation, so a test can draw it. */
export function BotsScreen({
  creating,
  onClose,
  onCreated,
  ready = false,
  readyArea,
  readyQuery,
}: {
  creating: boolean;
  /** Whether the tab of ready-made agents is the one showing. */
  ready?: boolean;
  /** The area and search the page was opened with, so a card can carry them onward. */
  readyArea?: string;
  readyQuery?: string;
  onClose: () => void;
  onCreated: (agentId: string) => void;
}) {
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  return (
    <PageShell
      titleIcon={icons.navigation.bots}
      width="standard"
      action={
        <Button
          render={(props) => (
            <Link {...props} search={{ new: true }} to="/bots" />
          )}
          size="sm"
        >
          <IconPlus />
          {i18n.t("New agent")}
        </Button>
      }
      description={
        personal
          ? i18n.t("Your agents for everyday work.")
          : i18n.t("Manage your agents and access those shared with you.")
      }
      title={i18n.t("Agents")}
      toolbar={<BotsViews ready={ready} />}
    >
      {ready ? (
        <ReadyAgents initialArea={readyArea} initialQuery={readyQuery} />
      ) : (
        <>
          <BotRoster />
          {personal ? <WhatYourBotsKnow /> : null}
        </>
      )}
      <NewBotSheet onClose={onClose} onCreated={onCreated} open={creating} />
    </PageShell>
  );
}

/**
 * Capabilities, in the personal edition, where it is not a page of its own: what a person's Bots
 * know how to do, beneath the Bots themselves. Memory is one of them (#547).
 */
function WhatYourBotsKnow() {
  return (
    <PageSection title={i18n.t("What your agents know")}>
      <PageRows>
        <Item render={<Link to="/skills" />} size="sm">
          <ItemMedia variant="icon">
            <IconBook />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{i18n.t("Skills")}</ItemTitle>
            <ItemDescription>
              {i18n.t(
                "Step-by-step instructions you wrote or your agents learned.",
              )}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
          </ItemActions>
        </Item>
        <Item render={<Link to="/knowledge/memory" />} size="sm">
          <ItemMedia variant="icon">
            <IconBrain />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{i18n.t("Memory")}</ItemTitle>
            <ItemDescription>
              {i18n.t("What your agents remember about you and the work.")}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
          </ItemActions>
        </Item>
      </PageRows>
    </PageSection>
  );
}

/**
 * The two views of this page: the person's own Bots, and the ready-made ones to add. Two links to the
 * same page with a search parameter, so Back and a pasted address land where the person was.
 */
function BotsViews({ ready }: { ready: boolean }) {
  return (
    <nav
      aria-label={i18n.t("Agents")}
      className="flex w-fit rounded-lg border border-border p-0.5"
    >
      {(
        [
          { key: "mine", label: i18n.t("My agents"), search: {} },
          {
            key: "ready",
            label: i18n.t("Ready-made agents"),
            search: { tab: "ready" as const },
          },
        ] as const
      ).map((view) => {
        const current = (view.key === "ready") === ready;
        return (
          <Link
            aria-current={current ? "page" : undefined}
            className={cn(
              "rounded-md px-3 py-1.5 text-sm outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50",
              current
                ? "bg-muted font-medium text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
            key={view.key}
            search={view.search}
            to="/bots"
          >
            {view.label}
          </Link>
        );
      })}
    </nav>
  );
}
