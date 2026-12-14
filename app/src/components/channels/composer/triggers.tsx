import { IconWorld } from "@tabler/icons-react";
import type { TriggerConfig, TriggerSuggestion } from "prompt-area/helpers";
import { commandTrigger, mentionTrigger } from "prompt-area/helpers";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { BrandMark } from "@/components/marks/brand-mark";
import { AppInitial } from "@/components/plugins/plugin-logo";
import { VendorMark } from "@/components/plugins/vendor-mark";
import i18n from "@/i18n";
import { markFor } from "@/lib/marks";
import { AGENT_TRIGGER, COMMAND_TRIGGER, type CommandOption } from "./draft";

/**
 * The composer's trigger registry.
 *
 * Adding a trigger means adding a factory here and passing its source down; composer rendering stays
 * independent of trigger semantics.
 */

export type AgentOption = {
  id: string;
  name: string;
  description?: string;
  avatarSeed: string;
  avatarImageUrl?: string | null;
};

/**
 * Narrows the agent roster to mention options, scoped to a channel's permitted agents when
 * `permittedIds` is given.
 *
 * Takes a structural shape so the composer stays independent of the queries module.
 */
export function toAgentOptions(
  profiles:
    | readonly {
        id: string;
        name: string;
        title?: string;
        avatarSeed?: string;
        avatarImageUrl?: string | null;
      }[]
    | undefined,
  permittedIds?: readonly string[],
): AgentOption[] {
  if (!profiles) {
    return [];
  }
  const permitted = permittedIds ? new Set(permittedIds) : null;
  return profiles
    .filter((profile) => !permitted || permitted.has(profile.id))
    .map((profile) => ({
      id: profile.id,
      name: profile.name,
      description: profile.title,
      // A group's roster carries no seed, and draws each Bot from its id; this matches it.
      avatarSeed: profile.avatarSeed ?? profile.id,
      avatarImageUrl: profile.avatarImageUrl,
    }));
}

function matches(query: string, ...fields: (string | undefined)[]): boolean {
  if (!query) {
    return true;
  }
  const needle = query.toLowerCase();
  return fields.some((field) => field?.toLowerCase().includes(needle));
}

/**
 * The mark of the app a skill declares, drawn as the skills page draws it: the vendor's own file
 * from `shared/marks`, web research's compass, and the app's initial only where no mark exists.
 * Decorative — the suggestion's name says what it is.
 */
function appIcon(appId: string | undefined) {
  if (!appId) return undefined;
  if (appId === "research")
    return <IconWorld className="size-5 text-muted-foreground" />;
  if (markFor(appId))
    return <BrandMark className="size-5" id={appId} name={appId} />;
  if (appId === "routines")
    return <VendorMark className="size-5" id={appId} name={appId} />;
  return (
    <span className="grid size-5 place-items-center rounded-md border border-border bg-muted">
      <AppInitial name={appId} />
    </span>
  );
}

/**
 * `@` selects the agent that answers this message.
 *
 * `reopenOnChipClick` keeps an inserted mention editable without deleting and retyping.
 */
export function agentTrigger(agents: readonly AgentOption[]): TriggerConfig {
  return mentionTrigger({
    char: AGENT_TRIGGER,
    accessibilityLabel: "Agent",
    reopenOnChipClick: true,
    emptyMessage: i18n.t("No agents in this conversation"),
    onSearch: (query): TriggerSuggestion[] =>
      agents
        .filter((agent) => matches(query, agent.name, agent.description))
        .map((agent) => ({
          value: agent.id,
          label: agent.name,
          description: agent.description,
          // Hidden: the option is already announced by the Bot's name.
          icon: (
            <span aria-hidden="true" className="contents">
              <AbstractAvatar
                imageUrl={agent.avatarImageUrl}
                name={agent.name}
                seed={agent.avatarSeed}
                size={28}
              />
            </span>
          ),
        })),
    onSelect: (suggestion) => suggestion.label,
  });
}

/**
 * `/` is restricted to the start of a line, so a URL or a date in the middle of a sentence never
 * opens the dropdown. Selection resolves to a chip; `applyCommandChips` then rewrites the ones that
 * are really prompts or client actions.
 *
 * Listed and chipped by name ("Standup notes"), and found by name, command or description, so
 * typing the command still works for somebody who knows it. The command itself is not shown: it is
 * the skill's key, not something a person needs to read.
 */
/**
 * What the `/` menu says when it has no suggestion to draw. Before the first skills answer it says
 * the list is coming, never that nothing matches (#2513 r4).
 */
export function skillsMenuEmptyMessage(loading: boolean): string {
  return i18n.t(loading ? "Loading skills…" : "No matching skills");
}

export function slashCommandTrigger(
  commands: readonly CommandOption[],
  onOpen?: () => void,
  loading = false,
): TriggerConfig {
  return commandTrigger({
    char: COMMAND_TRIGGER,
    position: "start",
    accessibilityLabel: i18n.t("skill"),
    // The menu opened before the first skills answer: say it is coming, never an empty list.
    emptyMessage: skillsMenuEmptyMessage(loading),
    onSearch: (query): TriggerSuggestion[] => {
      // The menu is being opened (or searched): the caller may defer reading the skills until now.
      onOpen?.();
      return commands
        .filter((command) =>
          matches(query, command.name, command.id, command.description),
        )
        .map((command) => ({
          value: command.id,
          label: command.name,
          description: command.description,
          icon: appIcon(command.appId),
        }));
    },
    onSelect: (suggestion) => suggestion.label,
  });
}

export function buildTriggers({
  agents,
  commands,
  onCommandsOpen,
  commandsLoading = false,
}: {
  agents: readonly AgentOption[];
  commands: readonly CommandOption[];
  onCommandsOpen?: () => void;
  commandsLoading?: boolean;
}): TriggerConfig[] {
  return [
    agentTrigger(agents),
    slashCommandTrigger(commands, onCommandsOpen, commandsLoading),
  ];
}
