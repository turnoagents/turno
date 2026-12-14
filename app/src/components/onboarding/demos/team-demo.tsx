import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { DemoOrb } from "@/components/onboarding/demo-orb";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import { cn } from "@/lib/utils";
import { DemoStage } from "../demo-stage";

/** What a card needs: only a real Bot the deployment already has. */
type TeamCard = Pick<AgentProfile, "id" | "name" | "avatarSeed"> & {
  /** What it does, in a few words. */
  role: string;
};

/** The real public Bots a team card shows, and no invented stand-ins. */
export function teamCards(agents: AgentProfile[] | undefined): TeamCard[] {
  const shared =
    agents?.filter((agent) => !agent.mine && agent.visibility === "public") ??
    [];
  return shared.slice(0, 3).map((agent) => ({
    id: agent.id,
    name: agent.name,
    avatarSeed: agent.avatarSeed,
    role: agent.title,
  }));
}

/**
 * Your team of Bots: three Bots, each its own orb in its own colour, and a place for one of yours.
 * One at a time, a Bot picks something up and works on it, so the cards read as a team.
 */
export function TeamDemo() {
  const { t } = useTranslation();
  const { data: agents } = useQuery(agentListQueryOptions());
  const cards = teamCards(agents);
  const empty = cards.length === 0;
  return (
    <DemoStage
      beats={Math.max(cards.length, 1)}
      className="flex flex-col gap-2.5 p-4 sm:p-6"
      kind="team"
      label={
        empty
          ? t("Where your team of agents will appear.")
          : t("Agents you can work with: {{agents}}, and one of your own", {
              agents: cards.map((card) => card.name).join(", "),
            })
      }
      rest={-1}
    >
      {({ beat, playing }) => (
        <>
          {empty ? (
            <div
              className="flex min-w-0 items-center gap-3 rounded-xl border border-dashed border-foreground/25 p-3"
              data-team-empty=""
            >
              <span className="inline-flex shrink-0 overflow-hidden rounded-full">
                <DemoOrb
                  seed="team-empty"
                  size={44}
                  state="idle"
                  still={!playing}
                />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm truncate font-medium">
                  {t("Your agents will appear here.")}
                </p>
                <p className="text-xs truncate text-muted-foreground">
                  {t("Create an agent to get started.")}
                </p>
              </div>
            </div>
          ) : (
            cards.map((card, at) => {
              const working = at === beat;
              return (
                <div
                  className="flex min-w-0 items-center gap-3 rounded-xl bg-card p-3 ring-1 ring-border shadow-sm"
                  data-team-card={card.id}
                  data-working={working ? "" : undefined}
                  key={card.id}
                >
                  <span className="inline-flex shrink-0 overflow-hidden rounded-full">
                    <DemoOrb
                      seed={card.avatarSeed}
                      size={44}
                      state={working ? "thinking" : "idle"}
                      still={!playing}
                    />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm truncate font-medium">{card.name}</p>
                    <p className="text-xs truncate text-muted-foreground">
                      {card.role || t("Ready")}
                    </p>
                  </div>
                  <span
                    className={cn(
                      "text-xs flex shrink-0 items-center gap-1 text-blue-600 dark:text-blue-400 transition-opacity duration-300",
                      working ? "opacity-100" : "opacity-0",
                    )}
                  >
                    <span className="size-1.5 rounded-full bg-blue-500" />
                    {t("Working")}
                  </span>
                </div>
              );
            })
          )}
          {empty ? null : (
            <div className="flex min-w-0 items-center gap-3 rounded-xl border border-dashed border-foreground/25 p-3">
              <span className="size-11 shrink-0 rounded-full border border-dashed border-foreground/30" />
              <p className="text-sm truncate font-medium text-foreground/70">
                {t("Your own agent")}
              </p>
            </div>
          )}
        </>
      )}
    </DemoStage>
  );
}
