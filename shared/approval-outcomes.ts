/**
 * What a Bot is told when a step it asked for was not carried out by it, and what the person sees
 * for the same step.
 *
 * The sentences below are written to the model: they say who decided, and what to do next, so the
 * Bot reports it truthfully and does not go looking for another way round. The same text came back
 * as the step's result and was drawn as it stood, in the transcript beside "Ran a command" and in
 * the Computer panel's Activity, so a person read "Do not try this action ... again" about their own
 * decision. They live here, beside {@link outcomeForPerson}, so the app can translate exactly the
 * sentences the server sends, and a change to one cannot leave the other behind.
 *
 * EVERY SENTENCE THE SERVER ANSWERS A STEP WITH IS EXPORTED FROM HERE, the fixed ones as constants
 * and the ones that carry a reason as functions. `server/tests/approval-outcomes-for-person.test.ts`
 * walks these exports and the approval service's, and fails on any that a person would still read in
 * the words written for the Bot, so a sentence added later cannot leak by being forgotten here.
 */

/**
 * What the Bot is told when the person says no. Plain, and distinct from a policy or boundary
 * refusal, so the model reports it truthfully and does not go looking for another way round it.
 */
export const DECLINED_BY_PERSON =
  "The person declined this action when you asked for their approval, so it was not done. This was their decision, not a policy or a boundary. Do not try this action, or anything equivalent, again in this conversation unless the person asks you to in words; tell them you did not do it because they declined.";
/** What a Bot retrying an action that is still waiting is told, instead of opening a second request. */
export const ALREADY_WAITING =
  "An identical request is already waiting for the person's decision on the Bot's page in Turno, so this was not done and no second request was made. Do not repeat it; wait for their answer.";
/**
 * ONE VOICE FOR EVERY STEP THAT DID NOT RUN: what happened, then the same two ways on.
 *
 * Three of these used to point three ways: "Do not assume it succeeded", "Run it again if it is
 * still needed" and "Carry on without it". A Bot told only not to assume did nothing with the gap,
 * and one told to carry on left it out of its answer without a word. Every "not run" answer now says
 * what happened and then the same thing: run it again if it is still needed, or say in the answer
 * that it could not be had. `why` is one sentence, with its full stop.
 */
export function notRun(why: string): string {
  return `Not run: ${why} Run it again if you still need it, or say in your answer that you could not get it.`;
}

export const WITHDRAWN_APPROVALS_OFF = notRun(
  "this request was withdrawn because the person switched off asking before changes.",
);
export const WITHDRAWN_RULE_ALLOWS = notRun(
  "this request was withdrawn because a rule the person saved now allows it without asking.",
);
/**
 * What a hand-off answers the Bot with once the person has done it themselves.
 *
 * Not a refusal, and the one sentence here that is not "not done": the thing was done, by the
 * person. See {@link doneByPerson}.
 */
export const HANDLED_BY_PERSON =
  "The person did this themselves. Do not repeat it; continue from what they have done.";
/**
 * An approved step that started, on a process that stopped before saving what happened. Repeating it
 * could do it twice, so it is not repeated, and the Bot is told to find out.
 */
export const OUTCOME_UNKNOWN =
  "This action was started but its outcome is unknown. It was not repeated. Check whether it happened before asking the person again.";
/** An approved step that was turned away by the check just before it ran, with no reason of its own. */
export const NOT_DONE = "Not done.";

/**
 * What "Check your folders" answers when this Bot has no folder, in the personal edition (#599).
 *
 * The sentence is written to the model, which repeats it, so it says where the person chooses a
 * folder. The app draws the same step, and must not show this sentence as it stands: its copy is in
 * {@link FOR_PERSON}, and the app translates that copy. Kept here so the server's answer and the
 * app's replacement cannot drift.
 */
export const NO_FOLDERS_PERSONAL =
  "This Bot has no folders it can read right now. A folder stays allowed until the person removes it. To give it a folder, use Choose folder in Settings → Computer.";
/** The same answer where an administrator chooses folders, not the person (#599). */
export const NO_FOLDERS_ADMIN =
  "This Bot has no folders it can read right now. A folder stays allowed until the person or an admin removes it. An admin gives a Bot a folder with Choose folder in Admin → Computers.";
/**
 * An approval that was waiting on the person's desktop when Turno reopened (#601).
 *
 * The native box lives in the desktop's own process, so a quit, a crash or an update takes it
 * away, and the operation left behind kept its run waiting: "Working…" with the person's next
 * message queued behind it, until the operation's ten minutes ran out. A desktop that reports it
 * reopened ends those operations with this, which the Bot reads as a step that did not run.
 */
export const APPROVAL_LOST_ON_RESTART = notRun(
  "the approval was lost when Turno reopened before it was answered.",
);
/**
 * A step asked for in the same breath as one that waited for the person, which the turn stopped
 * before running. The turn picks up again with an answer for every step it asked for, so a Bot that
 * waits for all of them before it goes on (the Claude Agent SDK's does) is not left waiting for ever.
 */
export const NOT_RUN_WHILE_WAITING = notRun(
  "the turn stopped before this step to wait for the person on another step asked for at the same time.",
);

/**
 * A call nothing answered before the conversation went on: the browser never took the step (its page
 * was not listening when the run ended), or the turn moved on without it. Nothing turned it away, so
 * a person reads it as a step that didn't run, never as one that was blocked.
 *
 * Ported from CopilotKit/OpenBot, #2278 (MIT); see NOTICE and LICENSE-MIT-COPILOTKIT.
 */
export const NOT_RUN_UNANSWERED = notRun(
  "no result came back for this call before the conversation moved on.",
);

/**
 * An approved step that the check just before it ran turned away. `why` is one sentence, with its
 * full stop, written for whoever reads it ("The rule that allowed this was removed before it ran.").
 */
export function notDoneOnRecheck(why: string): string {
  return `Not done: ${why} Ask the person again if it is still needed.`;
}

/** An approved step whose work ran out of tries, with what stopped it. */
export function notCarriedOut(reason: string): string {
  return `Not done: this action could not be carried out (${reason.slice(0, 300)}). Check whether it happened before asking the person again.`;
}

const FOR_PERSON = new Map<string, string>([
  [DECLINED_BY_PERSON, "You declined it."],
  [ALREADY_WAITING, "It's already waiting for your answer."],
  [WITHDRAWN_APPROVALS_OFF, "Withdrawn. You turned off asking before changes."],
  [WITHDRAWN_RULE_ALLOWS, "Withdrawn. A rule you saved now allows it."],
  [HANDLED_BY_PERSON, "You did it yourself."],
  [
    NOT_RUN_WHILE_WAITING,
    "Not done. The Bot stopped to wait for you on another step.",
  ],
  [NOT_RUN_UNANSWERED, "Not done. It didn't run before the Bot went on."],
  [
    OUTCOME_UNKNOWN,
    "It started, but Turno can't tell whether it finished. It wasn't run again.",
  ],
  /*
   * #599: a Bot with no folder answered by naming the setting and what ends the access, which is
   * for the model. A person reads what happened and the one place to fix it.
   */
  [
    NO_FOLDERS_PERSONAL,
    "This agent can't read any folder on this computer. Give it one in Settings → Computer.",
  ],
  [
    NO_FOLDERS_ADMIN,
    "This agent can't read any folder on this computer. Ask an admin to give it one in Admin → Computers.",
  ],
  /*
   * #601: the person's answer never reached the step because the desktop reopened first. They
   * read what happened and what to do, not the Bot's instruction to try again by itself.
   */
  [
    APPROVAL_LOST_ON_RESTART,
    "The approval was lost when Turno restarted. Ask the agent to try again if you still need it.",
  ],
]);

/**
 * The sentence a person reads for a step the Bot did not carry out. A known sentence is replaced
 * whole. Any other "Not done: <why>." or "Not run: <why>." keeps its first sentence and loses what follows it, which is
 * the Bot's next step ("Ask the person again if it is still needed."). Anything else is a boundary
 * or the computer speaking, already written for a person, and is returned as it is.
 */
export function outcomeForPerson(text: string): string {
  const known = FOR_PERSON.get(text.trim());
  if (known) return known;
  // A step whose run was cut off before it answered, in the words the server tells the Bot that with.
  if (text.trim().startsWith("Outcome unknown:"))
    return FOR_PERSON.get(OUTCOME_UNKNOWN) ?? text;
  if (!text.startsWith("Not done:") && !text.startsWith("Not run:"))
    return text;
  const end = firstSentenceEnd(text);
  return end === -1 ? text : text.slice(0, end + 1);
}

/**
 * Whether a step's answer says the person did it themselves. That step was done, by them, and is
 * drawn as done, not as refused: nothing was turned away.
 */
export function doneByPerson(text: string): boolean {
  return text.trim() === HANDLED_BY_PERSON;
}

/**
 * Whether a step's answer says the person declined it. Refused like a boundary's no, but the
 * person's own decision, so it is said as theirs.
 */
export function declinedByPerson(text: string): boolean {
  return text.trim() === DECLINED_BY_PERSON;
}

/** Where the first sentence ends: a full stop followed by a space, outside any parentheses. */
function firstSentenceEnd(text: string): number {
  let depth = 0;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === "(") depth += 1;
    else if (character === ")") depth = Math.max(0, depth - 1);
    else if (character === "." && depth === 0 && text[index + 1] === " ")
      return index;
  }
  return -1;
}
