import { useQuery } from "@tanstack/react-query";
import { accountNeedsReconnect } from "@/lib/accounts/catalogue";
import { accountsQueryOptions } from "@/lib/accounts/queries";
import { PICKED_HARNESS_AGENT_ID } from "@/lib/agents/default-agent";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { type StartProgress, startProgress } from "@/lib/start-steps";

/**
 * The checklist's state from the session itself: the person's profile, their AI accounts, their
 * agents and their own connected apps. `undefined` until every answer is in, so the card never
 * flashes "0 of 4" and then jumps. A read that fails counts as not done rather than as done: the
 * person is told to do the step instead of being told they have finished something that we could
 * not check.
 */
export function useStartProgress(leaderId: string | undefined): {
  progress: StartProgress | undefined;
  /** No AI account works: nobody answers in this chat yet. */
  noAi: boolean;
} {
  const user = useQuery(currentUserQueryOptions());
  const accounts = useQuery(accountsQueryOptions("me"));
  const agents = useQuery(agentListQueryOptions());

  const settled =
    user.isSuccess &&
    agents.isSuccess &&
    (accounts.isSuccess || accounts.isError);
  if (!settled) return { progress: undefined, noAi: false };

  // `null`: this deployment offers no account to connect, so there is nothing for the person to do.
  const aiDone =
    accounts.data === null ||
    (accounts.data?.accounts ?? []).some(
      (account) => !accountNeedsReconnect(account),
    );
  const progress = startProgress({
    planDone: false,
    agentsDone: (agents.data ?? []).some(
      /*
       * `mine`, not merely "in the list": an administrator sees everybody's Bots, and the
       * checklist is about the agents THIS person chose. Counting the roster made a new
       * administrator's first-run card start already complete (#543).
       */
      (agent) =>
        agent.mine &&
        agent.id !== leaderId &&
        agent.id !== PICKED_HARNESS_AGENT_ID,
    ),
    aiDone,
    /*
     * The phone step belongs to #302. Until its state reaches the app, false is the only honest
     * answer: nothing is marked connected that nobody confirmed. It is OPTIONAL in start-steps
     * (#503): agents + AI finish the card, and the normal Home's PhoneCard offers the phone.
     */
    phoneDone: false,
  });
  return { progress, noAi: !aiDone };
}
