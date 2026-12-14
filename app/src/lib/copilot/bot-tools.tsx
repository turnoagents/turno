import { useMutation, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { z } from "zod";
import {
  type CreatedBot,
  type ProposedBotAppOption,
  ProposedBotCard,
  type ProposedBotCreateOptions,
  type ProposedBotModelOption,
} from "@/components/agents/proposed-bot";
import {
  answerListBotSkills,
  answerListBots,
  answerReadBot,
} from "@/lib/agents/answers";
import type { AgentFormValues } from "@/lib/agents/form";
import { agentInputFrom } from "@/lib/agents/form";
import {
  createAgentMutationOptions,
  updateAgentRoutingMutationOptions,
} from "@/lib/agents/mutations";
import {
  BOT_CREATOR_SLUG,
  filterGrantableApps,
  ownershipOf,
  type ProposedBot,
  pickUnusedFeltSeed,
  proposedBotSchema,
} from "@/lib/agents/proposal";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { type OfferRule, useOfferedTo } from "@/lib/copilot/bot-offer";
import { modelCatalogueQueryOptions } from "@/lib/models/queries";
import { grantPlugin, invalidatePlugins } from "@/lib/plugins/mutations";
import {
  connectionsQueryOptions,
  personalConnections,
  pluginsPageQueryOptions,
} from "@/lib/plugins/queries";
import { useFrontendTool, useHumanInTheLoop } from "@/lib/turno-chat";
import { queryClient } from "@/query-client";

/**
 * Making a coworker from inside a conversation.
 *
 * The deployment ships a skill called `bot-creator` whose instruction is how to interview somebody
 * about the coworker they want. These four tools are what let that interview end in a coworker
 * rather than in a wall of text somebody has to retype into a form: three reads so the Bot can see
 * what already exists and what it may put on the new one, and one write that suspends the run on a
 * card.
 *
 * WHY THE BROWSER AND NOT THE SERVER. A coworker is created as a person, not as a Bot: it goes on
 * their roster under their name, and whether they may make one is a question about them. `POST
 * /api/agents` already answers exactly that, and writes the `bot.created` audit row with the actor
 * on it, so a tool riding the signed-in session inherits every bit of that unchanged. A server-side
 * tool would have to carry an actor into runs that do not always have one — a routine, a Slack
 * thread, a schedule — and the first way that goes wrong is a coworker created under the wrong name,
 * on a roster nobody chose. Nothing is lost by it living here: making a coworker is an interview, so
 * there is nobody to interview where there is no browser.
 *
 * WHY THEY ARE GATED ON THE GRANT. Four more tools on every run is not free — a model picks the
 * right tool reliably out of about ten, which is the whole reason per-run narrowing exists — and a
 * Bot for looking up transactions has no business making coworkers. So the gate is the ordinary one:
 * the Bot has to hold the `bot-creator` skill, granted the same way everything else is.
 */

/**
 * Offered to the run of a Bot holding the `bot-creator` skill, never by what the screen shows; see
 * `bot-offer.ts`.
 */
const authoring: OfferRule = (bot) => bot.skills.has(BOT_CREATOR_SLUG);
const OFFERED: Readonly<Record<string, OfferRule>> = {
  list_bots: authoring,
  read_bot: authoring,
  list_bot_skills: authoring,
  save_bot: authoring,
};

export function BotTools() {
  useOfferedTo(OFFERED);

  /*
   * Every answer is fetched at the moment it is asked for rather than read off a render. See
   * `lib/agents/answers.ts`, which is where the reason is written down and where a test can reach
   * it.
   */
  useFrontendTool({
    name: "list_bots",
    description:
      "The coworkers that already exist here, one line each, with whose each one is and where it runs. Read this before proposing a coworker: the most expensive mistake this job can make is rebuilding one somebody already maintains.",
    parameters: z.object({}),
    handler: async () => answerListBots(queryClient),
  });

  useFrontendTool({
    name: "read_bot",
    description:
      "One existing coworker in full, including the standing instructions it runs on. Use this when somebody asks for one like an existing coworker — never paraphrase a role description you have not read.",
    parameters: z.object({
      name: z.string().describe("The coworker's name, as list_bots spells it."),
    }),
    handler: async ({ name }) => answerReadBot(queryClient, String(name)),
  });

  useFrontendTool({
    name: "list_bot_skills",
    description:
      "The skills that could be put on a new coworker, by slug. If a needed skill does not exist yet, propose it with save_skill first.",
    parameters: z.object({}),
    handler: async () => answerListBotSkills(queryClient),
  });

  useHumanInTheLoop({
    name: "save_bot",
    description:
      "Put a finished coworker in front of the person to create. They see its name, job, instructions, model, character face, skills and any already-connected apps they may tick to grant, and nothing is written unless they press the button. Propose one agent at a time.",
    parameters: proposedBotSchema,
    render: ProposedBotRender,
  });

  return null;
}

/**
 * Creating, as a card rather than a handler.
 *
 * A component of its own at module scope, so its identity is stable: the render component is
 * identity-compared, and a fresh function every render remounts the card, which would reset the
 * pressed-Creating state, the refusal the server has just given it, and the id of a coworker that
 * by then already exists. And everything it reads, it reads itself. The SDK registers a tool once,
 * when its name or `available` changes, and keeps that renderer; one closing over BotTools' render
 * saw the roster as it was when the grant arrived, which was before it loaded, so a coworker named
 * like an existing one was never flagged.
 */
function ProposedBotRender(props: {
  args: Partial<ProposedBot>;
  respond?: (result: unknown) => Promise<void>;
  result?: string;
}) {
  const { data: roster } = useQuery(agentListQueryOptions());
  const { data: catalogue } = useQuery(modelCatalogueQueryOptions());
  const { data: connections } = useQuery(connectionsQueryOptions());
  const { data: pluginsPage } = useQuery(pluginsPageQueryOptions());
  const createAgent = useMutation(createAgentMutationOptions(queryClient));
  const updateRouting = useMutation(
    updateAgentRoutingMutationOptions(queryClient),
  );

  const proposed = props.args.name?.trim().toLowerCase();
  const existing = proposed
    ? roster?.find((candidate) => candidate.name.toLowerCase() === proposed)
    : undefined;

  const initialFaceSeed = useMemo(() => {
    const used = new Set<string>(
      (roster ?? [])
        .map((bot) => bot.avatarSeed)
        .filter((seed): seed is string => typeof seed === "string"),
    );
    return pickUnusedFeltSeed(used);
  }, [roster]);

  const modelOptions: ProposedBotModelOption[] = useMemo(() => {
    if (!catalogue?.models) return [];
    const options: ProposedBotModelOption[] = [];
    for (const entry of catalogue.models) {
      const provider = entry.provider ?? catalogue.provider;
      const accountId = entry.account?.id ?? null;
      const value = `${provider}:${entry.id}:${accountId ?? ""}`;
      options.push({
        value,
        label: entry.label || entry.id,
        model: {
          provider,
          model: entry.id,
          ...(accountId ? { accountId } : {}),
        },
      });
    }
    return options;
  }, [catalogue]);

  const connectedApps: ProposedBotAppOption[] = useMemo(() => {
    const serverTitles = new Map(
      (pluginsPage?.servers ?? []).map((server) => [server.id, server.title]),
    );
    return personalConnections(connections?.connections ?? [])
      .filter((entry) => entry.revoked !== true)
      .map((entry) => ({
        key: entry.serverId,
        name: serverTitles.get(entry.serverId) ?? entry.serverId,
      }));
  }, [connections, pluginsPage]);

  const connectedKeySet = useMemo(
    () => new Set(connectedApps.map((app) => app.key)),
    [connectedApps],
  );

  return (
    <ProposedBotCard
      args={props.args}
      clashes={
        existing
          ? {
              ownership: ownershipOf(existing),
              title: existing.name,
            }
          : undefined
      }
      connectedApps={connectedApps}
      create={async (
        values: AgentFormValues,
        chosen: string[],
        options?: ProposedBotCreateOptions,
      ) => {
        /*
         * TWO CALLS, AND THE SECOND ONE IS PER SKILL. `POST /api/agents` makes the coworker
         * and `POST /api/plugins/grants` puts a skill on it, which is how the profile screen
         * does both — so ownership, refusal and the audit rows are the existing ones rather
         * than a third path that has to be kept in step with them.
         *
         * The cost is that the pair is not atomic: a grant that fails after the coworker
         * exists leaves it with fewer skills than were agreed. Rather than roll the coworker
         * back — which would delete something the person just watched being made, over a
         * skill they can add in two clicks — each failure is collected and reported, and the
         * card says which ones did not land.
         */
        const agent = await createAgent.mutateAsync(agentInputFrom(values));
        if (options?.model) {
          await updateRouting
            .mutateAsync({
              agentId: agent.id,
              model: options.model,
            })
            .catch(() => undefined);
        }
        const outcome: CreatedBot = {
          agentId: agent.id,
          failed: [],
          granted: [],
          grantedApps: [],
          failedApps: [],
          name: agent.name,
        };
        for (const slug of chosen) {
          try {
            await grantPlugin({
              agentId: agent.id,
              kind: "skill",
              ref: slug,
            });
            outcome.granted.push(slug);
          } catch {
            outcome.failed.push(slug);
          }
        }
        const safeApps = filterGrantableApps(
          options?.apps ?? [],
          connectedKeySet,
        );
        for (const appKey of safeApps) {
          try {
            await grantPlugin({
              agentId: agent.id,
              kind: "mcp",
              ref: appKey,
            });
            outcome.grantedApps?.push(appKey);
          } catch {
            outcome.failedApps?.push(appKey);
          }
        }
        /*
         * Once at the end rather than between every pair, matching `grantPlugin`'s own note.
         *
         * AND UNCONDITIONALLY, BECAUSE A GRANT THAT THREW IS NOT A GRANT THAT DID NOT HAPPEN.
         * `POST /api/plugins/grants` upserts the row and THEN files the trail entry, with no
         * catch over either, so an audit insert that fails answers 500 for a grant that is
         * recorded — see `invalidatePlugins`, which spells this out for the whole surface.
         * Gating the refetch on `granted.length` meant the one run where every grant "failed"
         * was the one run that refetched nothing, leaving the screens asserting a Bot has no
         * skills while the deployment holds rows saying it has them.
         */
        invalidatePlugins(queryClient);
        return outcome;
      }}
      initialFaceSeed={initialFaceSeed}
      modelOptions={modelOptions}
      respond={props.respond}
      result={props.result}
    />
  );
}
