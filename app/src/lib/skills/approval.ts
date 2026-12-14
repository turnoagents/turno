import { queryOptions } from "@tanstack/react-query";
import { client } from "@/lib/client";

/**
 * Whether this deployment's administrator makes every skill revision wait for approval (`SKILL-AUTO`).
 *
 * THE SAME SHAPE AS THE CHECK-IN SWITCH (`lib/proactive.ts`): an administrator's ceiling over each
 * person's own choice. `true` means the person's switch cannot be turned off, and the screen says who
 * turned it on rather than pretending the choice is theirs. `false` is the default: a revision the
 * person can undo from the chat is a change they already control.
 *
 * READS THE ROUTE ITSELF, not the cached enterprise overview. That overview is a heavy admin document
 * with its own staleness rules; borrowing its cache would let a value read for another screen decide
 * this switch, and a ceiling belongs to the run that enforces it, not to a page somebody opened.
 *
 * A member asking gets a 403 — the ceiling is an administrator's setting and the route is theirs —
 * and that answers "nobody has forced this on you".
 */
export function skillRevisionApprovalRequiredQueryOptions() {
  return queryOptions({
    queryKey: ["settings", "skill-revision-approval"] as const,
    queryFn: async (): Promise<boolean> => {
      const response = await client("/api/admin/enterprise", {
        fallback:
          "Não foi possível ler a configuração de revisão de habilidades.",
      }).catch(() => null);
      if (!response) return false;
      const body = (await response.json()) as {
        settings?: { skillsReviseRequireApproval?: boolean };
      };
      return body.settings?.skillsReviseRequireApproval === true;
    },
    // A ceiling changes when an administrator changes it, not while somebody watches this screen.
    staleTime: 60_000,
  });
}
