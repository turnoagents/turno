import { ApprovalRefusedError } from "./types";

/**
 * Four eyes on a consequential action (#123, #125): the person who asked for it does not also
 * approve it.
 *
 * WHY. An approval exists so that a second look happens before something irreversible. When the
 * same person asks the Bot to send the mail and then answers their own request, no second look
 * happened — the card was a formality with one person on both sides. The rule comes from the study
 * of `agentes.chat` (`approval-requests.ts`, `requesterDecides`), and it holds on every channel
 * because it lives here, on the server, not in a screen: the card's button, `POST /:id/decision`
 * and a reply of "1" in WhatsApp all pass through this one check.
 *
 * THE EXEMPTION IS THE ADMIN, and it is what keeps the product usable: a deployment with one person
 * (`OPENBOT_SINGLE_USER`) makes that person its administrator, so their own Bot's requests still have
 * an answer. In a team, a member's own request needs an administrator to decide it — which is the
 * whole point of the rule.
 *
 * The requester is the approval's own `actorId`: the person whose account the Bot was acting for
 * when it asked. The decider is whoever is answering now. Anything else — a routine, a hand-off, a
 * deployment acting on its own — is not a person asking, and is left to the other rules.
 */

export type Decider = {
  id: string;
  role: "admin" | "user";
};

/** The refusal's sentence when this person may not decide this request, or null when they may. */
export function selfApprovalRefusal(input: {
  requesterId: string | null | undefined;
  decider: Decider;
}): string | null {
  const { requesterId, decider } = input;
  // No requester on the row: an older approval, or one no person asked for. Nothing to refuse.
  if (!requesterId) return null;
  if (requesterId !== decider.id) return null;
  if (decider.role === "admin") return null;
  return "You asked for this action, so somebody else has to approve it.";
}

/** The same rule, as a throw: the store and every route refuse it in one place. */
export function refuseSelfApproval(input: {
  requesterId: string | null | undefined;
  decider: Decider | undefined;
}): void {
  if (!input.decider) return;
  const refusal = selfApprovalRefusal({
    requesterId: input.requesterId,
    decider: input.decider,
  });
  if (refusal) throw new ApprovalRefusedError(refusal);
}
