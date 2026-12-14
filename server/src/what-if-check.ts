/**
 * What each of OpenBot's controls decides about one action, in the order the product applies them.
 *
 * Deterministic: no model is asked anything here. "What would happen if…" (`what-if.ts`) hands this an
 * action an admin confirmed, and "Why did this happen?" hands it the facts an audit row recorded.
 *
 * NOTHING HERE DECIDES. Every verdict comes from the function the live path calls, given the facts it
 * would be given, built by the helpers it builds them with:
 *
 * An app's tool call, as `callTool` takes it (`plugins/plugin-store/calls.ts`):
 *   1. App grants. The plugin store's own `decide` (calls.ts, `this.decide` before anything else).
 *   2. The app allowlist, then 3. Permissions (Use Bots). The enterprise controls' overlay, asked
 *      first inside `evaluateActionPolicy` (calls.ts), here through `enterpriseChecks`, the same
 *      generator the overlay stops at the first refusal of (`admin/controls.ts`).
 *   4. Boundaries. The policy's own rules, `evaluateBoundaryRules`, which is what
 *      `evaluateActionPolicy` falls through to (`computer/policy.ts`), on the context
 *      `appCallPolicyContext` builds for the live call and the backtest alike.
 *   5. Safety requirements, then 6. Approvals. The approval gate's `safetyRequirement` and
 *      `decideAction` (`approvals/policy.ts`), which the gate asks last before the vendor.
 *
 * A computer action, as the gateway's `govern` takes it (`computer/gateway.ts`):
 *   1. Permissions (Use Bots, Cloud browser or computer use, Cloud network access), then 2. the
 *      network allowlist for a page being opened: the overlay again, in its order. The network check
 *      is `egressDecision`, imported from `agent-computer/src/egress.ts` by `computer/policy-network.ts`,
 *      the same matcher the computer itself runs on every connection.
 *   3. Boundaries, on the context `contextFromAuditPayload` rebuilds the gateway's with.
 *   4. Safety requirements, then 5. Approvals, asked as the gateway asks the gate
 *      (`approvalEffectOf`, `approvalScopeOf`).
 *
 * Every control is asked, not only the first that refuses, so an admin sees what each one says and
 * which one settles it. The ones a real action would never reach are marked so.
 */

import { appToolName, connectorName } from "@openbot/shared/tool-name";
import {
  say,
  type WhatIfLayer,
  type WhatIfLayerId,
  type WhatIfOutcome,
  type WhatIfResult,
  type WhatIfText,
  type WhatIfVerdict,
} from "@openbot/shared/what-if";
import type { AuditInitiator } from "@openbot/toolkit/initiator";
import {
  CAPABILITY_LABELS,
  type Capability,
  type CapabilityAnswer,
} from "./admin/capabilities";
import {
  type EnterpriseCheck,
  type EnterpriseSnapshot,
  enterpriseChecks,
} from "./admin/controls";
import {
  closedKind,
  decideAction,
  reviewable,
  safetyRequirement,
  strictestRule,
} from "./approvals/policy";
import type {
  ApprovalCandidate,
  ApprovalPolicyStore,
  ApprovalRule,
  ApprovalTeamRule,
} from "./approvals/types";
import { approvalEffectOf, approvalScopeOf } from "./computer/gateway";
import {
  type ActionPolicy,
  evaluateBoundaryRules,
  type PolicyContext,
  type PolicyDecision,
} from "./computer/policy";
import { appCallPolicyContext } from "./plugins/plugin-store/call-policy";
import type { PluginDecision } from "./plugins/plugin-store/model";

/** Where the deciders read this OpenBot's settings from: the same stores the live path reads. */
export type GovernanceReaders = {
  /** The boundary policy in force. */
  policy: () => ActionPolicy | null | undefined;
  /**
   * The enterprise controls' snapshot, the one the overlay answers from. `null` where no controls
   * are installed (a script, a test of something else), where the overlay says nothing and the
   * boundary decides alone. `undefined` inside means installed and not loaded, which refuses.
   */
  enterprise: () => { snapshot: EnterpriseSnapshot | undefined } | null;
  /** The plugin store's `decide`: has this Bot been given this tool. */
  grant: (ref: string, botId: string) => Promise<PluginDecision>;
  /** The approval gate's settings and rules. Absent where no gate is wired, so nothing asks. */
  approvals?: {
    policy: ApprovalPolicyStore;
    rules: (ownerUserId: string) => Promise<ApprovalRule[]>;
  };
};

/** The names an answer gives the values it talks about. */
export type CheckNames = {
  /** The Bot, as a subject. A bare string is its own name; a message is words the screen translates. */
  bot: WhatIfText | string;
  /** The person, or the members of a group. */
  person: WhatIfText | string;
  app?: string;
};

/**
 * The facts one action is judged on. An app call's are `callTool`'s; a computer action's are the
 * context the gateway builds, with what it asks the approval gate about.
 */
export type CheckFacts =
  | {
      surface: "app";
      /** `<app>/<tool>`. */
      ref: string;
      botId: string;
      /** Whose authority it runs on. Empty for a member of a group, who is nobody in particular. */
      actorId: string;
      /** For "any member of this group": who the controls are asked about instead of a person. */
      group?: string;
      initiator?: AuditInitiator;
      /** The app's classification of the tool, as `callTool` makes it. */
      effect: "read" | "write";
      /** The app marks the tool destructive. */
      destructive: boolean;
    }
  | {
      surface: "computer";
      context: PolicyContext;
      group?: string;
      /** What the gateway hands the approval gate as `target` and `args`. */
      target: { pageUrl: string; element?: unknown; filePath?: string };
      args: Record<string, unknown>;
      filePath?: string;
      command?: string;
    };

/** Who a member of a group is to the controls: an id nobody holds, in that group only. */
const GROUP_MEMBER = "what-if:member-of:";

const TITLES: Record<WhatIfLayerId, string> = {
  grant: "App grants",
  app_allowlist: "App allowlist",
  capabilities: "Permissions",
  network: "Network allowlist",
  boundaries: "Boundaries",
  safety: "Safety requirements",
  approvals: "Approvals",
};

/** The controls each kind of action passes, in the order the live path asks them. */
const ORDER: Record<"app" | "computer", WhatIfLayerId[]> = {
  app: [
    "grant",
    "app_allowlist",
    "capabilities",
    "boundaries",
    "safety",
    "approvals",
  ],
  computer: ["capabilities", "network", "boundaries", "safety", "approvals"],
};

/** What a built-in safety requirement is about, for an admin rather than the person it asks. */
const SAFETY_WORDS: Record<string, WhatIfText> = {
  credentials: say("changing a password or other credential"),
  security_settings: say("changing security, sharing or access settings"),
  payments: say("paying or moving money"),
  deleting: say("deleting something"),
  sending: say("sending something to other people"),
  sharing: say("sharing something with other people"),
  publishing: say("posting or publishing something"),
};

type Layer = Omit<WhatIfLayer, "decides" | "unreached">;

function layer(
  id: WhatIfLayerId,
  verdict: WhatIfVerdict,
  summary: WhatIfText,
  extra: Partial<Layer> = {},
): Layer {
  return { id, title: TITLES[id], verdict, summary, ...extra };
}

/** Who the controls are asked about, as the policy context names them. */
function actorOf(facts: { actorId: string; group?: string }): string {
  return facts.group ? `${GROUP_MEMBER}${facts.group}` : facts.actorId;
}

/**
 * The snapshot with a member of the group in it, where the action is about any member of a group.
 * The overlay reads a person's groups from the snapshot, so this is the one way to ask it about a
 * member who is nobody in particular. Nothing else in the snapshot changes.
 */
function snapshotFor(
  snapshot: EnterpriseSnapshot | undefined,
  group: string | undefined,
): EnterpriseSnapshot | undefined {
  if (!snapshot || !group) return snapshot;
  const groupsByUser = new Map(snapshot.groupsByUser);
  groupsByUser.set(`${GROUP_MEMBER}${group}`, [group]);
  return { ...snapshot, groupsByUser };
}

/** Where a capability's answer came from, in words. */
function capabilitySource(answer: CapabilityAnswer): WhatIfText {
  switch (answer.decidedBy) {
    case "group":
      return say("set by the group {{group}}", { group: answer.scopeId });
    case "role":
      return answer.scopeId === "admin"
        ? say("set for admins")
        : say("set for members");
    case "organization":
      return say("set for everybody");
    default:
      return say("Turno's default");
  }
}

function capabilityLayer(
  checks: Extract<EnterpriseCheck, { control: "capability" }>[],
  who: WhatIfText | string,
): Layer {
  const off = checks.find((check) => !check.answer.allowed);
  // The permission's own name, in quotes: a word the screen translates, inside the quotation marks.
  const title = (capability: Capability): WhatIfText =>
    say('"{{name}}"', { name: say(CAPABILITY_LABELS[capability].title) });
  if (off)
    return layer(
      "capabilities",
      "refuses",
      say("{{permission}} is off for {{who}}, {{source}}.", {
        permission: title(off.capability),
        who,
        source: capabilitySource(off.answer),
      }),
      {
        basis: say(CAPABILITY_LABELS[off.capability].title),
        page: "/admin/permissions",
      },
    );
  const [only] = checks;
  return layer(
    "capabilities",
    "allows",
    checks.length === 1 && only
      ? say("{{permission}} is on for {{who}}, {{source}}.", {
          permission: title(only.capability),
          who,
          source: capabilitySource(only.answer),
        })
      : say("{{permissions}} are on for {{who}}.", {
          permissions: listed(checks.map((check) => title(check.capability))),
          who,
        }),
    { page: "/admin/permissions" },
  );
}

/** "a", "a and b", "a, b and c": the joins are words, so the screen can say them its own way. */
function listed(items: WhatIfText[]): WhatIfText {
  const [first, second, ...rest] = items;
  if (!first) return say("");
  if (!second) return first;
  if (rest.length === 0) return say("{{a}} and {{b}}", { a: first, b: second });
  return say("{{first}}, {{rest}}", { first, rest: listed([second, ...rest]) });
}

/**
 * The enterprise controls' layers, from the overlay's own checks. With no controls installed the
 * overlay says nothing, and these say so rather than inventing an answer.
 */
function enterpriseLayers(
  readers: GovernanceReaders,
  context: PolicyContext,
  group: string | undefined,
  names: CheckNames,
): Partial<Record<WhatIfLayerId, Layer>> {
  const installed = readers.enterprise();
  const isApp = Boolean(context.mcp?.server);
  if (!installed) {
    const none = say("No admin controls are set up on this Turno.");
    return {
      capabilities: layer("capabilities", "allows", none),
      ...(isApp
        ? { app_allowlist: layer("app_allowlist", "allows", none) }
        : context.intent === "navigate"
          ? { network: layer("network", "allows", none) }
          : {}),
    };
  }
  const checks = [
    ...enterpriseChecks(snapshotFor(installed.snapshot, group), context),
  ];
  const layers: Partial<Record<WhatIfLayerId, Layer>> = {};
  const capabilities: Extract<EnterpriseCheck, { control: "capability" }>[] =
    [];
  for (const check of checks) {
    if (check.control === "unavailable") {
      layers.capabilities = layer(
        "capabilities",
        "refuses",
        say(
          "The admin controls haven't loaded, so Turno refuses every action until they do.",
        ),
        { page: "/admin/permissions" },
      );
    } else if (check.control === "app_allowlist") {
      // An app's name is the catalogue's word where the catalogue has one, so the screen may translate it.
      const app = say(names.app ?? connectorName(check.server));
      layers.app_allowlist = check.refusal
        ? layer(
            "app_allowlist",
            "refuses",
            say(
              "{{app}} isn't on the approved list, and only approved apps can be called.",
              { app },
            ),
            { basis: say("Only approved servers"), page: "/admin/plugins" },
          )
        : layer(
            "app_allowlist",
            "allows",
            !check.enabled
              ? say(
                  "The allowlist is off, so any app a Bot has been given can be called.",
                )
              : check.builtIn
                ? say(
                    "{{app}} is built in, so the allowlist never holds it back.",
                    {
                      app,
                    },
                  )
                : say("{{app}} is on the approved list.", { app }),
            { page: "/admin/plugins" },
          );
    } else if (check.control === "capability") {
      capabilities.push(check);
    } else if (check.control === "network") {
      // "none" is no allowlist at all, which lets everything through: `NO_NETWORK_POLICY`.
      const group = check.policy.from.startsWith("group:")
        ? check.policy.from.slice(6)
        : null;
      const where: WhatIfText | null =
        check.policy.from === "organization"
          ? say("the network allowlist for everybody")
          : group !== null
            ? say("the network allowlist for the group {{group}}", { group })
            : null;
      const host = check.host;
      layers.network = !check.decision
        ? layer(
            "network",
            "allows",
            say(
              "Only the Bot's computer can decide this, when it connects: {{where}} names IP ranges, and {{host}}'s address isn't known until then.",
              { where: where ?? say("the network allowlist"), host },
            ),
            {
              page: "/admin/computers",
              caveat: say(
                "The computer checks the address when it connects, and refuses it there if it's outside every allowed range.",
              ),
            },
          )
        : layer(
            "network",
            check.decision.allowed ? "allows" : "refuses",
            !where
              ? check.decision.allowed
                ? say(
                    "No network allowlist applies here, so {{host}} can be opened.",
                    {
                      host,
                    },
                  )
                : // The computer's own reason is worded for the Bot. With no list to name, only two
                  // things refuse: the person's network permission is off, or the address is one OpenBot never opens.
                  check.policy.from === "capability"
                  ? say(
                      "{{host}} can't be opened, because network access is turned off for this person.",
                      { host },
                    )
                  : say(
                      "{{host}} can't be opened: it's a cloud metadata or link-local address, which Turno never opens.",
                      { host },
                    )
              : // One whole sentence for each, because "by" and the name that follows it agree in the
                // person's language and cannot be joined from pieces.
                group !== null
                ? check.decision.allowed
                  ? say(
                      "{{host}} is allowed by the network allowlist for the group {{group}}.",
                      { host, group },
                    )
                  : say(
                      "{{host}} isn't allowed by the network allowlist for the group {{group}}.",
                      { host, group },
                    )
                : check.decision.allowed
                  ? say(
                      "{{host}} is allowed by the network allowlist for everybody.",
                      { host },
                    )
                  : say(
                      "{{host}} isn't allowed by the network allowlist for everybody.",
                      { host },
                    ),
            {
              ...(where
                ? {
                    basis:
                      group !== null
                        ? say("The group {{group}}", { group })
                        : say("Everybody"),
                  }
                : {}),
              page: "/admin/computers",
            },
          );
    }
  }
  if (capabilities.length > 0 && !layers.capabilities)
    layers.capabilities = capabilityLayer(capabilities, names.person);
  return layers;
}

/** The boundary's own rules on the action. A rule by its name where the Boundaries page gives one. */
export function boundaryLayer(decision: PolicyDecision): Layer {
  // A whole subject, so an unnamed rule reads "A rule with no name allows it", never "The rule a rule".
  const named: WhatIfText = decision.ruleName
    ? say('The rule "{{name}}"', { name: decision.ruleName })
    : decision.matched
      ? say("A rule with no name")
      : say("A rule");
  const extra = {
    page: "/admin/boundaries" as const,
    ...(decision.ruleName ? { basis: decision.ruleName } : {}),
    ...(decision.matched ? { rule: decision.matched } : {}),
  };
  if (decision.allowed)
    return layer(
      "boundaries",
      "allows",
      say("{{rule}} allows it.", { rule: named }),
      extra,
    );
  const trial = decision.forward;
  const why =
    decision.source === "deny"
      ? say("{{rule}} refuses it.", { rule: named })
      : say("No rule allows it, and an action no rule allows is refused.");
  return layer(
    "boundaries",
    trial ? "trial" : "refuses",
    trial
      ? say(
          "{{why}} Boundaries are in trial mode, so it's recorded and let through.",
          { why },
        )
      : why,
    extra,
  );
}

/** The approval gate on the action: its safety floor, then the rules and the person's settings. */
async function approvalLayers(
  readers: GovernanceReaders,
  candidate: ApprovalCandidate,
  group: string | undefined,
  appName: (id: string) => string = connectorName,
): Promise<{ safety: Layer; approvals: Layer }> {
  const safety = safetyRequirement(candidate);
  const words: WhatIfText = safety
    ? (SAFETY_WORDS[safety.id] ?? say("this"))
    : say("");
  // Before the approvals are read: a kind OpenBot always hands to the person, or none at all.
  const fixedSafety: Layer | undefined = !safety
    ? layer(
        "safety",
        "allows",
        candidate.effect === "read"
          ? say(
              "It only reads, and no built-in safety requirement applies to a read.",
            )
          : say("No built-in safety requirement applies."),
      )
    : safety.behaviour === "hand_off"
      ? layer(
          "safety",
          "hands_off",
          say("Built in: {{what}} is always done by the person.", {
            what: words,
          }),
        )
      : undefined;
  /*
   * A kind of action that asks (deleting, sending, sharing, posting, paying, account changes) is open
   * by default: it asks unless an allow saved from that kind's card covers it, and an admin can close
   * it to ask every time or to leave it to the person. So this layer is read from what the gate did.
   */
  const kindLayer = (
    outcome: Awaited<ReturnType<typeof decideAction>>,
    actionKinds: Parameters<typeof closedKind>[1],
  ): Layer => {
    if (fixedSafety) return fixedSafety;
    const id = safety?.id as Parameters<typeof closedKind>[0];
    const closed = closedKind(id, actionKinds);
    if (closed?.behaviour === "hand_off")
      return layer(
        "safety",
        "hands_off",
        say("The team set {{what}} to be left to the person.", { what: words }),
        { page: "/admin/approvals", basis: say("Actions that ask first") },
      );
    if (closed)
      return layer(
        "safety",
        "asks",
        say(
          "The team set {{what}} to ask every time, with Allow once and Deny only.",
          { what: words },
        ),
        { page: "/admin/approvals", basis: say("Actions that ask first") },
      );
    const asksFirst = safety?.reason.startsWith("The app marks")
      ? say(
          "the app marks this tool as deleting or overwriting something, so it asks the person first",
        )
      : say("{{what}} asks the person first", { what: words });
    if (outcome.source === "safety")
      return layer(
        "safety",
        "asks",
        say(
          "Built in: {{asksFirst}}. They can allow it once, for the conversation, or always.",
          { asksFirst },
        ),
      );
    // A rule, or an allow the person saved for this kind, decides it: the approvals layer says which.
    return layer(
      "safety",
      "allows",
      say(
        "Built in: {{asksFirst}}, unless a rule or an allow saved for it decides. Here one does.",
        { asksFirst },
      ),
    );
  };

  if (!readers.approvals)
    return {
      safety:
        fixedSafety ??
        layer(
          "safety",
          "asks",
          say("Built in: {{what}} asks the person first.", { what: words }),
        ),
      approvals: layer(
        "approvals",
        "allows",
        say("Approvals aren't set up on this Turno."),
      ),
    };

  const { policy } = readers.approvals;
  const owner = group ? "" : candidate.actorId;
  const [preferences, team, teamRules, personal] = await Promise.all([
    policy.preferences(owner),
    policy.teamSettings(),
    policy.teamRules(),
    owner ? readers.approvals.rules(owner) : Promise.resolve([]),
  ]);
  /*
   * The gate's own decision, as `approvals/service.ts` asks it, without the AI reviewer: it needs
   * the person's request in that run, which a what-if doesn't have. Whether it would look is said
   * beside the answer.
   */
  const outcome = await decideAction({
    candidate,
    team: teamRules,
    personal,
    customRulesEnabled: team.customRulesEnabled,
    autoReview: false,
    askBeforeChanges: preferences.enabled,
    actionKinds: team.actionKinds,
  });
  const reviewer =
    (preferences.autoReview || team.enforceAutoReview) && reviewable(candidate)
      ? say(
          "The AI reviewer also looks at this when it runs, and can ask the person first.",
        )
      : undefined;
  const matched = strictestRule(
    candidate,
    teamRules,
    team.customRulesEnabled ? personal : [],
    safety && safety.behaviour !== "hand_off" ? { kind: safety.id } : {},
  );
  const whose =
    matched?.layer === "team_rule"
      ? say("A team rule")
      : say("A personal rule");
  const ruleText = matched ? ruleWords(matched.rule, appName) : undefined;
  const ruleExtra = {
    page: "/admin/approvals" as const,
    ...(ruleText ? { basis: ruleText } : {}),
    ...(reviewer ? { caveat: reviewer } : {}),
  };

  let approvals: Layer;
  if (outcome.source === "safety") {
    /*
     * The safety floor settled it before any rule was read, so this layer is never reached. What the
     * rules would say is still worth seeing, from the rule the gate would have found.
     */
    approvals = matched
      ? layer(
          "approvals",
          behaviourVerdict(matched.rule.behaviour),
          say("{{whose}} would {{do}}.", {
            whose,
            do: behaviourWords(matched.rule.behaviour),
          }),
          ruleExtra,
        )
      : layer(
          "approvals",
          "allows",
          say("No rule asks about this."),
          ruleExtra,
        );
  } else if (
    outcome.ruleId &&
    matched?.rule.behaviour === "pre_approved" &&
    outcome.behaviour === "ask"
  ) {
    approvals = layer(
      "approvals",
      "asks",
      say(
        "{{whose}} lets it run only when the person asked for exactly this in that run. Otherwise it asks.",
        { whose },
      ),
      ruleExtra,
    );
  } else if (outcome.ruleId) {
    approvals = layer(
      "approvals",
      behaviourVerdict(outcome.behaviour),
      say("{{whose}} {{does}}.", {
        whose,
        does: behaviourWords(outcome.behaviour, true),
      }),
      ruleExtra,
    );
  } else if (outcome.behaviour === "ask") {
    approvals = layer(
      "approvals",
      "asks",
      group
        ? say("This member's settings ask before changes.")
        : say("This person asks to review changes before they happen."),
      { ...ruleExtra, basis: say("Ask before making changes") },
    );
  } else {
    approvals = layer(
      "approvals",
      "allows",
      group
        ? say(
            "No rule asks about this, with Turno's default settings for a member.",
          )
        : say("No rule or setting asks about this."),
      ruleExtra,
    );
  }
  return { safety: kindLayer(outcome, team.actionKinds), approvals };
}

function behaviourVerdict(
  behaviour: ApprovalRule["behaviour"] | "deny",
): WhatIfVerdict {
  if (behaviour === "allow") return "allows";
  if (behaviour === "hand_off") return "hands_off";
  if (behaviour === "deny") return "refuses";
  return "asks";
}

function behaviourWords(
  behaviour: ApprovalRule["behaviour"] | "deny",
  present = false,
): WhatIfText {
  switch (behaviour) {
    case "allow":
      return present
        ? say("lets it run without asking")
        : say("let it run without asking");
    case "hand_off":
      return present
        ? say("hands it to the person to do")
        : say("hand it to the person to do");
    case "pre_approved":
      return present
        ? say("lets it run only when the person asked for it")
        : say("let it run only when the person asked for it");
    case "deny":
      return present ? say("refuses it") : say("refuse it");
    default:
      return present
        ? say("asks the person first")
        : say("ask the person first");
  }
}

/** A rule as an admin reads it on the Approvals page: what it covers. */
function ruleWords(
  rule: Pick<ApprovalTeamRule, "botId" | "toolRef" | "effect" | "scope">,
  appName: (id: string) => string,
): WhatIfText {
  const slash = rule.toolRef.indexOf("/");
  const app = rule.toolRef.slice(0, slash);
  const tool: WhatIfText | string =
    rule.toolRef === "*"
      ? say("any action")
      : rule.toolRef.endsWith("/*")
        ? say("anything on {{app}}", { app: say(appName(app)) })
        : slash > 0
          ? say('"{{tool}}" on {{app}}', {
              tool: say(appToolName(app, rule.toolRef.slice(slash + 1)).label),
              app: say(appName(app)),
            })
          : rule.toolRef;
  const effect =
    rule.effect === "write"
      ? say("changes only")
      : rule.effect === "read"
        ? say("reads only")
        : null;
  const bot = rule.botId === "*" ? say("any Bot") : say("one Bot");
  return effect
    ? say("{{tool}}, {{effect}}, {{bot}}", { tool, effect, bot })
    : say("{{tool}}, {{bot}}", { tool, bot });
}

/**
 * Who settles the action, and how. The first control that doesn't let it through settles it; a
 * boundary in trial mode records and lets it through, so it settles nothing.
 */
function settle(layers: Layer[]): {
  outcome: WhatIfOutcome;
  decidedBy: WhatIfLayerId | null;
} {
  for (const entry of layers) {
    if (entry.verdict === "refuses")
      return { outcome: "refused", decidedBy: entry.id };
    if (entry.verdict === "asks")
      return { outcome: "asks", decidedBy: entry.id };
    if (entry.verdict === "hands_off")
      return { outcome: "hands_off", decidedBy: entry.id };
  }
  return { outcome: "allowed", decidedBy: null };
}

const OUTCOME_WORDS: Record<WhatIfOutcome, WhatIfText> = {
  allowed: say("Allowed"),
  refused: say("Refused"),
  asks: say("Asks the person first"),
  hands_off: say("The person has to do it"),
};

function finish(
  surface: "app" | "computer",
  found: Partial<Record<WhatIfLayerId, Layer>>,
  notChecked: WhatIfText[],
  effect?: "read" | "write",
): WhatIfResult {
  const ordered = ORDER[surface]
    .map((id) => found[id])
    .filter((entry): entry is Layer => entry !== undefined);
  const { outcome, decidedBy } = settle(ordered);
  const at = decidedBy
    ? ordered.findIndex((entry) => entry.id === decidedBy)
    : -1;
  const layers: WhatIfLayer[] = ordered.map((entry, index) => ({
    ...entry,
    decides: index === at,
    unreached: at !== -1 && index > at,
  }));
  const decider = layers.find((entry) => entry.decides);
  const trial = layers.find((entry) => entry.verdict === "trial");
  const headline = decider
    ? say(
        decider.title.endsWith("s")
          ? "{{outcome}}. {{control}} decide it."
          : "{{outcome}}. {{control}} decides it.",
        { outcome: OUTCOME_WORDS[outcome], control: say(decider.title) },
      )
    : trial
      ? say(
          "Allowed. A boundary in trial mode would refuse it, and records that.",
        )
      : say("Allowed. Every control lets it through.");
  const applies = new Set(ORDER[surface]);
  return {
    outcome,
    decidedBy,
    headline,
    layers,
    notApplicable: (Object.keys(TITLES) as WhatIfLayerId[])
      .filter((id) => !applies.has(id))
      .map((id) => TITLES[id]),
    notChecked,
    ...(effect ? { effect } : {}),
  };
}

/** Every control's answer about one action, and which one settles it. */
export async function checkAction(
  facts: CheckFacts,
  readers: GovernanceReaders,
  names: CheckNames,
): Promise<WhatIfResult> {
  if (facts.surface === "app") {
    const [server = "", ...rest] = facts.ref.split("/");
    const tool = rest.join("/");
    const actor = actorOf(facts);
    const appTitle = names.app ?? connectorName(server);
    const toolWords = say('"{{tool}}" on {{app}}', {
      tool: say(appToolName(server, tool).label),
      app: say(appTitle),
    });
    const grant = await readers.grant(facts.ref, facts.botId);
    const found: Partial<Record<WhatIfLayerId, Layer>> = {
      grant: grant.allowed
        ? layer(
            "grant",
            "allows",
            say("{{bot}} has been given {{tool}}.", {
              bot: names.bot,
              tool: toolWords,
            }),
            { page: "/admin/plugins" },
          )
        : layer(
            "grant",
            "refuses",
            say(
              "{{bot}} hasn't been given {{tool}}, and a Bot can only use the tools it's given.",
              { bot: names.bot, tool: toolWords },
            ),
            {
              basis: say("{{app}}: {{tool}}", {
                app: say(appTitle),
                tool,
              }),
              page: "/admin/plugins",
            },
          ),
    };
    const context = appCallPolicyContext({
      ref: facts.ref,
      botId: facts.botId,
      actorId: actor,
      effect: facts.effect,
      ...(facts.initiator ? { initiator: facts.initiator } : {}),
    });
    Object.assign(
      found,
      enterpriseLayers(readers, context, facts.group, names),
    );
    found.boundaries = boundaryLayer(
      evaluateBoundaryRules(readers.policy(), context),
    );
    /*
     * As `callTool` asks the gate, with nothing in the arguments: what a call would send is not
     * known here, and the safety floor is read from the tool's name, which is.
     */
    Object.assign(
      found,
      await approvalLayers(
        readers,
        {
          actorId: actor,
          botId: facts.botId,
          toolRef: facts.ref,
          effect: facts.effect,
          scope: server,
          args: {},
          ...(facts.destructive ? { destructive: true as const } : {}),
        },
        facts.group,
        (id) => (id === server && names.app ? names.app : connectorName(id)),
      ),
    );
    return finish(
      "app",
      found,
      [
        say(
          "Whether what it sends holds a password or a key. A call that does is refused.",
        ),
        ...(facts.effect === "write"
          ? [
              say(
                "Who it sends to. Sending private information to somebody new asks the owner first.",
              ),
              say("Who can reach the Bot, for an app with one shared account."),
            ]
          : []),
        say("What the person already answered in that conversation."),
      ],
      facts.effect,
    );
  }

  const { context } = facts;
  const found = enterpriseLayers(readers, context, facts.group, names);
  found.boundaries = boundaryLayer(
    evaluateBoundaryRules(readers.policy(), context),
  );
  Object.assign(
    found,
    await approvalLayers(
      readers,
      {
        actorId: context.actor.id,
        botId: context.bot.id,
        toolRef: context.tool.name,
        effect: approvalEffectOf(context.intent),
        scope: approvalScopeOf({
          filePath: facts.filePath,
          command: facts.command,
          pageUrl: facts.target.pageUrl,
        }),
        args: facts.args,
        target: facts.target,
      },
      facts.group,
    ),
  );
  return finish("computer", found, [
    ...(context.element?.name || context.intent === "navigate"
      ? []
      : [
          say(
            "What's on the page when it acts. A rule about a button's or a field's label can only match one you name.",
          ),
        ]),
    say("What the person already answered in that conversation."),
  ]);
}
