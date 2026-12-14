import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import type { CommandOption } from "@/components/channels/composer";
import {
  type GrantedPlugins,
  skillsForBotsQueryOptions,
} from "@/lib/plugins/queries";

/** One granted skill as a `/` menu command. */
function toCommand(skill: GrantedPlugins["skills"][number]): CommandOption {
  /*
   * The same app refs the skills page reads: a tool ref is `<serverId>/<toolName>`, and `@research`
   * stands for whichever research connector the Bot holds. The menu has room for one mark, so the
   * first app a skill declares is the one it shows.
   */
  const appId = [
    ...new Set(
      (skill.tools ?? []).map((ref) =>
        ref.startsWith("@") ? "research" : (ref.split("/")[0] ?? ""),
      ),
    ),
  ].filter(Boolean)[0];

  return {
    id: skill.slug,
    // Its name, not its command: the menu and the chip read as what the skill is called.
    name: skill.title || skill.slug,
    ...(skill.summary ? { description: skill.summary } : {}),
    ...(appId ? { appId } : {}),
    /*
     * A CHIP, NOT AN EXPANSION. `prompt` used to paste the skill's whole instruction into the
     * box, which meant a person watched a paragraph they did not write appear over the message
     * they were typing, and had to scroll past it to reach their own words.
     *
     * The chip stays, one token wide, and is sent as `/<command>` at the start of the message. The
     * server finds it there and gives the Bot the skill's stored instructions, only for a skill
     * that Bot holds (server/src/plugins/picked-skill.ts). Nothing is hidden by this that was not
     * already: the instruction is the skill's own text, visible on the skills page, and a skill is
     * an instruction rather than a capability — it can only ask for tools the Bot already holds.
     */
    kind: "chip",
  };
}

/**
 * Granted skills as `/` menu commands. Each one inserts a chip, not composer text.
 *
 * Read from the Bot's skills alone (`skillsForBotsQueryOptions`), not every grant it holds, and
 * never polled: the menu asks once and again only when its grants change or the person comes back
 * to the window (#2513).
 *
 * LAZY ON PURPOSE. Opening a conversation must not ask for the `/` menu nobody opened: the
 * composer reports when the menu is first opened, and only then does this read start. A channel
 * that never uses `/` makes no skills request at all.
 *
 * Ported from CopilotKit/OpenBot, #2513 (MIT).
 */
export function useSkillCommands(
  agentId: string,
  enabled = true,
): CommandOption[] {
  return useSkillCommandsState(agentId, enabled).commands;
}

/**
 * The same read, with whether it has answered yet. A menu opened before the first answer gets a
 * "Loading skills…" line instead of an empty list, and the same answer is reused from the query
 * cache on the next focus, so no agent is read twice (#2513 r4).
 */
export function useSkillCommandsState(
  agentId: string,
  enabled = true,
): { commands: CommandOption[]; loading: boolean } {
  const { data, isFetching } = useQuery({
    ...skillsForBotsQueryOptions([agentId]),
    enabled: enabled && agentId.length > 0,
  });

  const commands = useMemo(
    () => (data?.[agentId] ?? []).map(toCommand),
    [data, agentId],
  );
  return {
    commands,
    // Only the first answer: a refetch with skills already on screen keeps drawing them.
    loading: enabled && agentId.length > 0 && data === undefined && isFetching,
  };
}

/**
 * Every skill any of these Bots offers, for a composer that has not picked its Bot yet: the home
 * page, where the Bot is chosen with `@` or routed to after sending.
 *
 * `botsFor` says which of them offer a skill, so a message that runs one goes to a Bot that has it.
 *
 * ONE REQUEST FOR ALL OF THEM (#435). This used to be a `useQueries` fan-out over
 * `agentPluginsQueryOptions`, and each of those polls every 15 s: on a person with twenty coworkers
 * the home screen made twenty calls every fifteen seconds to build one `/` menu. The answer is the
 * same shape, from a single call (`/api/plugins/skills-for-bots`), and a Bot the person cannot use is
 * simply absent from it.
 */
export function useAnyBotSkillCommands(agentIds: readonly string[]): {
  commands: CommandOption[];
  botsFor: (slug: string) => string[];
} {
  const { data } = useQuery(skillsForBotsQueryOptions(agentIds));

  return useMemo(() => {
    const commands = new Map<string, CommandOption>();
    const bots = new Map<string, string[]>();
    for (const [agentId, skills] of Object.entries(data ?? {})) {
      for (const skill of skills) {
        if (!commands.has(skill.slug))
          commands.set(skill.slug, toCommand(skill));
        bots.set(skill.slug, [...(bots.get(skill.slug) ?? []), agentId]);
      }
    }
    return {
      commands: [...commands.values()],
      botsFor: (slug: string) => bots.get(slug) ?? [],
    };
  }, [data]);
}
