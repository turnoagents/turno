import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  decideProposal,
  type ProposedSkill,
  pendingProposalsQueryOptions,
  proposalKeys,
} from "@/lib/learning/proposals";
import { pluginKeys } from "@/lib/plugins/queries";

/**
 * The skills a Bot proposed, waiting for the person (`LEARN-LOOP`, #115, fatia 2).
 *
 * WHY THIS EXISTS AT ALL. A proposal is stored `pending`, and every read that offers a skill — the
 * `/` menu, the catalogue, the call that hands its text to a run — filters pending out. Without a
 * place to accept one, a Bot's proposal would be invisible for ever and the feature would do nothing.
 * This is that place, and it reuses the shape the Hermes suggestions already use: a bordered block
 * per proposal, the text behind a disclosure, and Approve/Reject under it.
 *
 * THE TEXT IS UNTRUSTED. It is a Bot's own words: drawn as text (React escapes it), never as HTML,
 * and never run.
 */
export function PendingSkillProposals() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const proposals = useQuery(pendingProposalsQueryOptions());
  // An accepted proposal becomes one of the person's skills, so the skills list reads again too;
  // otherwise it leaves this list and appears nowhere until a reload.
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: proposalKeys.all }),
      queryClient.invalidateQueries({ queryKey: pluginKeys.all }),
    ]);
  const decide = useMutation({
    mutationFn: (input: { slug: string; decision: "accept" | "decline" }) =>
      decideProposal(input.slug, input.decision),
    onSettled: refresh,
  });

  if (proposals.isPending) return null;
  const items = proposals.data ?? [];
  // Nothing waiting is the normal case, and it draws nothing: the page already says what it is.
  if (items.length === 0) return null;

  return (
    <ul className="flex flex-col gap-3" data-testid="pending-skill-proposals">
      {items.map((item: ProposedSkill) => (
        <li className="rounded-lg border bg-card p-4" key={item.slug}>
          <p className="font-medium text-sm">{item.title}</p>
          {item.summary ? (
            <p className="text-muted-foreground text-xs">{item.summary}</p>
          ) : null}
          <details className="mt-2">
            <summary className="cursor-pointer text-muted-foreground text-sm">
              {t("See what it proposes")}
            </summary>
            <p className="mt-2 whitespace-pre-wrap break-words text-sm">
              {item.instructions}
            </p>
          </details>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              disabled={decide.isPending}
              onClick={() =>
                decide.mutate({ slug: item.slug, decision: "accept" })
              }
              size="sm"
            >
              {t("Approve")}
            </Button>
            <Button
              disabled={decide.isPending}
              onClick={() =>
                decide.mutate({ slug: item.slug, decision: "decline" })
              }
              size="sm"
              variant="outline"
            >
              {t("Reject")}
            </Button>
          </div>
          {decide.isError ? (
            <p className="mt-2 text-destructive text-sm" role="alert">
              {t("Couldn't save that decision. Try again.")}
            </p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
