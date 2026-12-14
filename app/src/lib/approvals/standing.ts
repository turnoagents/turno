import { offersStandingRule } from "@openbot/shared/standing-rule";

type ApprovalPolicy = {
  source: string;
  behaviour?: string;
  closed?: boolean;
  reason?: string;
};

/**
 * Whether a standing answer ("Allow for this conversation", "Always allow here") could decide this
 * action.
 *
 * `offersStandingRule` is the shared declaration, and it is right about everything the server puts
 * on a request as a flag. One server condition is not a flag: a tool that sets `requiresApproval`
 * asks on every call, before any saved rule or conversation answer is read (see
 * `server/src/approvals/policy.ts`). Its request says so in the policy's own reason, which is the
 * only place the browser can read it, and offering a standing answer there would save a rule the
 * next call ignores.
 */
const ALWAYS_ASKS = /\balways asks\b/i;

import { GONE_BOT } from "@/lib/agents/bot-names";

export function offersStandingAnswer(action: {
  toolRef: string;
  policy?: ApprovalPolicy | undefined;
}): boolean {
  return (
    !ALWAYS_ASKS.test(action.policy?.reason ?? "") && offersStandingRule(action)
  );
}

/**
 * The standing-allow label names the Bot the rule actually covers (#811): the server saves the
 * rule for `botId` across every conversation of that Bot, never scoped to one thread. When the
 * Bot's name is not yet known or the Bot is gone, it falls back to "this agent".
 */
function knownBotName(
  botName: string | undefined,
  t: (key: string, options?: Record<string, string>) => string,
): string | undefined {
  const trimmed = botName?.trim();
  if (
    !trimmed ||
    trimmed === GONE_BOT ||
    trimmed === t(GONE_BOT) ||
    trimmed === "Your agent" ||
    trimmed === t("Your agent")
  )
    return undefined;
  return trimmed;
}

export function alwaysAllowLabel(
  botName: string | undefined,
  t: (key: string, options?: Record<string, string>) => string,
): string {
  const name = knownBotName(botName, t);
  return name
    ? t("Always allow for {{bot}}", { bot: name })
    : t("Always allow for this agent");
}

export function alwaysAllowedLabel(
  botName: string | undefined,
  t: (key: string, options?: Record<string, string>) => string,
): string {
  const name = knownBotName(botName, t);
  return name
    ? t("Always allowed for {{bot}}", { bot: name })
    : t("Always allowed for this agent");
}
