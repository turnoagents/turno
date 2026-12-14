import { queryOptions } from "@tanstack/react-query";
import { client } from "@/lib/client";

/**
 * Skills a Bot proposed and the person has not accepted (`LEARN-LOOP`, #115, fatia 2).
 *
 * WHAT THIS IS FOR. A proposal is stored `pending` and every read that OFFERS a skill filters it out —
 * the `/` menu, the catalogue, and the call that hands a skill's text to a run. That is what "nothing
 * publishes itself" means, and it has a consequence the screen must answer: without a place to accept
 * one, a proposal would be invisible for ever. This is that place.
 *
 * THE LIST COMES FROM `GET /api/plugins/skills`, which already answers `status` and already includes
 * the caller's own pending rows; filtering here rather than asking for a second route keeps one read
 * of one table. The decision is `POST /api/plugins/skills/:slug/proposal`.
 */

/** One proposed skill, as the server answers it. The text is untrusted: drawn as text, never HTML. */
export type ProposedSkill = {
  slug: string;
  title: string;
  summary: string;
  instructions: string;
  status?: "active" | "pending";
};

export const proposalKeys = {
  all: ["skill-proposals"] as const,
};

export function pendingProposalsQueryOptions() {
  return queryOptions({
    queryKey: proposalKeys.all,
    retry: false,
    queryFn: async (): Promise<ProposedSkill[]> => {
      /*
       * `GET /api/plugins/skills/proposals` answers `{ proposals: [...] }` — only the caller's own
       * pending rows. The first version of this file read `GET /api/plugins/skills`, which does not
       * exist (the only skill GET is the revision reader), and a fixture made it look as though it
       * did: the screen showed nothing in the mounted app. This is the route that exists.
       */
      const proposals = await client<ProposedSkill[]>(
        "/api/plugins/skills/proposals",
        "proposals",
        { fallback: "Couldn't load what your agents proposed." },
      ).catch(() => [] as ProposedSkill[]);
      return proposals;
    },
  });
}

/** Accept or decline a proposal. The server owns the decision; this only carries it. */
export function decideProposal(slug: string, decision: "accept" | "decline") {
  return client(
    `/api/plugins/skills/${encodeURIComponent(slug)}/proposal`,
    "proposal",
    {
      method: "POST",
      body: { decision },
      fallback: "Couldn't save that decision.",
    },
  );
}
