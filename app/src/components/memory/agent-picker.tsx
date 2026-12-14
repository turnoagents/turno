import { IconCheck, IconChevronDown, IconUsers } from "@tabler/icons-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentFace } from "@/components/agents/agent-face";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { AgentProfile } from "@/lib/agents/queries";
import { cn } from "@/lib/utils";

/**
 * The agent chosen in Knowledge › Memories, kept across visits. Both the list of facts and the
 * per-agent profile section read the same key (#334), so the two selectors are one choice.
 */
const STORAGE_KEY = "openbot.memory.agent";
const CHANGE_EVENT = "openbot-memory-agent";

function readChoice(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function useMemoryAgentChoice(): [
  string | null,
  (id: string | null) => void,
] {
  const [choice, setChoice] = useState<string | null>(readChoice);
  useEffect(() => {
    const sync = () => setChoice(readChoice());
    window.addEventListener(CHANGE_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(CHANGE_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  const choose = useCallback((id: string | null) => {
    try {
      if (id) window.localStorage.setItem(STORAGE_KEY, id);
      else window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // A browser that refuses storage still gets the choice for this visit.
    }
    setChoice(id);
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }, []);
  return [choice, choose];
}

/**
 * One agent chooser for both memory lists: "All" (where the list can show more than one agent) and
 * each agent with its face and, when the caller has them, the number of facts it formed.
 */
export function MemoryAgentPicker({
  agents,
  allowAll = true,
  counts,
  label,
  onChange,
  selected,
  testId,
  totalCount,
}: {
  agents: readonly AgentProfile[];
  /** False for the per-agent profile files, which always belong to exactly one agent. */
  allowAll?: boolean;
  /** Per-agent counts; omitted where a count would measure a different list. */
  counts?: ReadonlyMap<string, number>;
  label?: string;
  onChange: (id: string | null) => void;
  selected: string | null;
  testId?: string;
  /** The "All" count; the agent counts in `counts` do not add up to it when people add facts. */
  totalCount?: number;
}) {
  const { t } = useTranslation();
  const current = selected
    ? agents.find((agent) => agent.id === selected)
    : undefined;
  const currentName = current?.name ?? t("All");
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid={testId}>
      <span className="text-muted-foreground text-sm">
        {label ?? t("Agent")}
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              aria-label={`${label ?? t("Agent")}: ${currentName}`}
              className="h-9 max-w-56 gap-2"
              size="sm"
              variant="outline"
            />
          }
        >
          {current ? (
            <AgentFace
              imageUrl={current.avatarImageUrl}
              name={current.name}
              seed={current.avatarSeed ?? current.id}
              size={24}
            />
          ) : (
            <span className="grid size-6 place-items-center">
              <IconUsers aria-hidden="true" className="size-4" />
            </span>
          )}
          <span className="min-w-0 truncate">{currentName}</span>
          {counts ? (
            <span className="text-muted-foreground text-xs tabular-nums">
              {current ? (counts.get(current.id) ?? 0) : (totalCount ?? 0)}
            </span>
          ) : null}
          <IconChevronDown
            aria-hidden="true"
            className="size-4 text-muted-foreground"
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-64 p-1">
          {allowAll ? (
            <DropdownMenuItem
              className={cn("gap-2", selected === null && "font-medium")}
              onClick={() => onChange(null)}
            >
              <span className="grid size-6 place-items-center">
                <IconUsers aria-hidden="true" className="size-4" />
              </span>
              <span className="min-w-0 flex-1 truncate">{t("All")}</span>
              {counts ? (
                <span className="text-muted-foreground text-xs tabular-nums">
                  {totalCount ?? 0}
                </span>
              ) : null}
              {selected === null ? (
                <IconCheck aria-hidden="true" className="size-4" />
              ) : null}
            </DropdownMenuItem>
          ) : null}
          {agents.map((agent) => (
            <DropdownMenuItem
              className={cn("gap-2", selected === agent.id && "font-medium")}
              key={agent.id}
              onClick={() => onChange(agent.id)}
            >
              <AgentFace
                imageUrl={agent.avatarImageUrl}
                name={agent.name}
                seed={agent.avatarSeed ?? agent.id}
                size={24}
              />
              <span className="min-w-0 flex-1 truncate">{agent.name}</span>
              {counts ? (
                <span className="text-muted-foreground text-xs tabular-nums">
                  {counts.get(agent.id) ?? 0}
                </span>
              ) : null}
              {selected === agent.id ? (
                <IconCheck aria-hidden="true" className="size-4" />
              ) : null}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
