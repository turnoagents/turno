import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Building2 } from "lucide-react";
import { useState } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { Button } from "@/components/ui/button";
import i18n from "@/i18n";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { openTeamFeatures } from "./team-features-dialog";

/**
 * Closed for thirty days (#628). The link is an offer, not a setting: "Not now" puts it away and it
 * comes back a month later, which is long enough not to nag and short enough to be seen again.
 *
 * The desktop window hides when closed rather than quitting, so the date is what survives a restart;
 * it is the person's own browser, not the account, that remembers it.
 */
const DISMISSED_UNTIL = "openbot:business-link-dismissed-until";
const DAY_MS = 24 * 60 * 60 * 1000;
const DISMISS_FOR_MS = 30 * DAY_MS;

function readDismissed(): boolean {
  try {
    const until = Number(localStorage.getItem(DISMISSED_UNTIL) ?? "0");
    return Number.isFinite(until) && until > Date.now();
  } catch {
    // Storage refused (a locked-down browser): show it, and closing still works for this page.
    return false;
  }
}

/**
 * Whether this deployment offers the link and the person has not put it away. The home asks before
 * giving the card a place: an empty wrapper with `mt-8` was leaving 32 px of dead space at the end
 * of the list.
 */
export function useBusinessLink(): {
  visible: boolean;
  dismiss: () => void;
} {
  const { data: capabilities } = useQuery(deploymentCapabilitiesQueryOptions());
  const [dismissed, setDismissed] = useState(readDismissed);
  const dismiss = () => {
    try {
      localStorage.setItem(
        DISMISSED_UNTIL,
        String(Date.now() + DISMISS_FOR_MS),
      );
    } catch {
      // Closed for this page only.
    }
    setDismissed(true);
  };
  return {
    visible: capabilities?.edition === "personal" && !dismissed,
    dismiss,
  };
}

/**
 * The home page's invitation to Turno for Business (#628): the same agents, for the whole team.
 *
 * A horizontal card: the faces of the agents this person already has, the mark and the three things
 * a team gets, and "Not now" beside "Learn more". Personal edition only, and hidden until the
 * deployment says which edition it is, so it never flashes on a team deployment.
 *
 * The faces are the real ones from the roster, not a drawing: the offer is that these same agents
 * are shared with a team, and the roster is what says who "these" are.
 */
export function BusinessLink() {
  const { visible, dismiss } = useBusinessLink();
  const agents = useQuery({ ...agentListQueryOptions(), enabled: visible });
  if (!visible) return null;

  const faces = (agents.data ?? []).slice(0, 4);
  return (
    <section
      className="flex w-full flex-wrap items-center gap-x-6 gap-y-4 rounded-xl border border-border bg-[color-mix(in_oklab,var(--brand-violet)_8%,var(--bg-surface))] px-5 py-4 text-left"
      data-testid="business-link"
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-5">
        {faces.length > 0 ? (
          <div aria-hidden className="flex shrink-0 -space-x-2">
            {faces.map((agent) => (
              <span
                className="rounded-full ring-2 ring-[color-mix(in_oklab,var(--brand-violet)_8%,var(--bg-surface))]"
                key={agent.id}
              >
                <AbstractAvatar
                  imageUrl={agent.avatarImageUrl}
                  name={agent.name}
                  seed={agent.avatarSeed || agent.id}
                  size={32}
                />
              </span>
            ))}
          </div>
        ) : (
          <span
            aria-hidden
            className="grid size-9 shrink-0 place-items-center rounded-lg bg-(--tint-info) text-(--status-info)"
          >
            <Building2 size={18} strokeWidth={1.75} />
          </span>
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="font-semibold text-(--brand-violet) text-[11px] uppercase tracking-[0.1em]">
            {i18n.t("Turno for Business")}
          </p>
          <p className="font-semibold text-(--text-strong) text-[15px] leading-[22px]">
            {i18n.t("The same agents, for the whole team")}
          </p>
          <p className="text-[13px] leading-5 text-muted-foreground">
            {i18n.t("Shared agents, team approvals, one bill")}
          </p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1 max-sm:w-full max-sm:justify-end">
        <Button onClick={dismiss} size="sm" variant="ghost">
          {i18n.t("Not now")}
        </Button>
        <Button onClick={openTeamFeatures} size="sm">
          {i18n.t("Learn more", { context: "business" })}
          <ArrowRight aria-hidden className="size-4" />
        </Button>
      </div>
    </section>
  );
}
