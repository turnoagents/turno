/**
 * A board's bar (Figma Quadros 05): where it lives, who is here, "Pedir ao agente" and the whole
 * window. On a phone it is the name, a way back and a menu, with the line that says what a phone does.
 */
import type { BoardPresenceParticipant } from "@openbot/shared/boards";
import {
  IconArrowsDiagonal,
  IconArrowsDiagonalMinimize2,
  IconCheck,
  IconChevronDown,
  IconChevronLeft,
  IconDots,
  IconEye,
  IconHistory,
  IconLayoutGrid,
} from "@tabler/icons-react";
import type { ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { AgentFace } from "@/components/agents/agent-face";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

export type BoardTrail = {
  projectName: string;
  onOpenProject: () => void;
  onOpenBoards: () => void;
  boardId?: string;
  boards: { id: string; title: string }[];
  onSwitchBoard: (boardId: string) => void;
};

export type BoardAgent = {
  id: string;
  name: string;
  avatarSeed: string;
  avatarImageUrl?: string | null;
  title?: string;
};

type BarProps = {
  title: string;
  trail?: BoardTrail;
  agents: BoardAgent[];
  participants: BoardPresenceParticipant[];
  asking: boolean;
  readOnly: boolean;
  expanded?: boolean;
  onAsk?: () => void;
  onArrange?: () => void;
  onOpenHistory?: () => void;
  onToggleExpanded?: () => void;
};

function BoardMenu({
  children,
  trail,
  readOnly,
  onArrange,
  onOpenHistory,
  align = "start",
}: Pick<BarProps, "trail" | "readOnly" | "onArrange" | "onOpenHistory"> & {
  children: ReactElement;
  align?: "start" | "end";
}) {
  const { t } = useTranslation();
  const boards = trail?.boards ?? [];
  const actions = Boolean(onOpenHistory || (!readOnly && onArrange));
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={children} />
      <DropdownMenuContent align={align} className="w-[240px]">
        {boards.map((board) => (
          <DropdownMenuItem
            key={board.id}
            onClick={() => trail?.onSwitchBoard(board.id)}
          >
            <span className="min-w-0 flex-1 truncate">{board.title}</span>
            {board.id === trail?.boardId ? (
              <IconCheck className="size-4 text-(--text-muted)" />
            ) : null}
          </DropdownMenuItem>
        ))}
        {boards.length > 0 && actions ? <DropdownMenuSeparator /> : null}
        {!readOnly && onArrange ? (
          <DropdownMenuItem onClick={onArrange}>
            <IconLayoutGrid />
            {t("Arrange the cards")}
          </DropdownMenuItem>
        ) : null}
        {onOpenHistory ? (
          <DropdownMenuItem onClick={onOpenHistory}>
            <IconHistory />
            {t("Version history")}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The project's agents first, then who has the board open; each face overlaps the one before. */
function Faces({
  agents,
  participants,
}: Pick<BarProps, "agents" | "participants">) {
  const { t } = useTranslation();
  const working = new Set(
    participants
      .filter((person) => person.kind === "agent")
      .map((agent) => agent.id),
  );
  const people = participants.filter((person) => person.kind === "person");
  if (agents.length + people.length === 0) return null;
  const shown = agents.slice(0, 3);
  const others = people.slice(0, 4);
  return (
    <ul
      aria-label={t("Who is here")}
      className="flex shrink-0 items-center"
      data-slot="board-faces"
    >
      {shown.map((agent) => (
        <li className="-ml-1.5 flex size-6 first:ml-0" key={agent.id}>
          <span className="sr-only">{agent.name}</span>
          <span title={agent.name}>
            <AgentFace
              imageUrl={agent.avatarImageUrl}
              name={agent.name}
              seed={agent.avatarSeed}
              size={24}
              state={working.has(agent.id) ? "working" : undefined}
            />
          </span>
        </li>
      ))}
      {others.map((person) => (
        <li
          className="-ml-1.5 flex size-6 items-center justify-center rounded-full bg-(--bg-muted) font-semibold text-(--text-strong) text-[11.5px] leading-normal first:ml-0"
          key={person.id}
          title={person.name}
        >
          <span aria-hidden>{person.name.slice(0, 1).toUpperCase()}</span>
          <span className="sr-only">{person.name}</span>
        </li>
      ))}
    </ul>
  );
}

export function BoardBar(props: BarProps) {
  const { t } = useTranslation();
  const {
    title,
    trail,
    agents,
    participants,
    asking,
    expanded,
    onAsk,
    onToggleExpanded,
  } = props;
  const crumb =
    "shrink-0 truncate rounded text-(--text-muted) text-[13px] leading-4 outline-none hover:text-(--text-strong) focus-visible:ring-2 focus-visible:ring-(--border-focus)";
  const slash = (
    <span aria-hidden className="text-(--text-muted) text-[13px] leading-4">
      /
    </span>
  );
  return (
    <header
      className="z-10 flex h-12 shrink-0 items-center gap-[10px] border-(--border-default) border-b bg-(--bg-surface) px-4"
      data-slot="board-bar"
    >
      <nav
        aria-label={t("Board location")}
        className="flex min-w-0 flex-1 items-center gap-[5px]"
        data-testid="board-trail"
      >
        {trail ? (
          <>
            <button
              className={cn(crumb, "max-w-[220px]")}
              onClick={trail.onOpenProject}
              type="button"
            >
              {trail.projectName}
            </button>
            {slash}
            <button
              className={crumb}
              onClick={trail.onOpenBoards}
              type="button"
            >
              {t("Boards")}
            </button>
            {slash}
          </>
        ) : null}
        <BoardMenu {...props}>
          <button
            aria-label={t("Board options: {{title}}", { title })}
            className={cn(
              "flex min-w-0 items-center gap-[6px] rounded-md text-(--text-strong) outline-none focus-visible:ring-2 focus-visible:ring-(--border-focus)",
              trail && "ml-[5px]",
            )}
            type="button"
          >
            <h2 className="truncate font-semibold text-[14px] leading-[17px]">
              {title}
            </h2>
            <IconChevronDown className="size-[14px] shrink-0 text-(--text-muted)" />
          </button>
        </BoardMenu>
      </nav>
      <Faces agents={agents} participants={participants} />
      {onAsk && !asking ? (
        <Button
          className="h-8 rounded-[8px] px-[14px] text-[13px]"
          onClick={onAsk}
          type="button"
        >
          {t("Ask the agent", { context: "board" })}
        </Button>
      ) : null}
      {onToggleExpanded ? (
        <Button
          aria-label={
            expanded ? t("Show the sidebar") : t("Use the whole window")
          }
          aria-pressed={expanded}
          className="size-8 rounded-[8px] text-(--text-default)"
          onClick={onToggleExpanded}
          size="icon"
          type="button"
          variant="outline"
        >
          {expanded ? (
            <IconArrowsDiagonalMinimize2 className="size-4" />
          ) : (
            <IconArrowsDiagonal className="size-4" />
          )}
        </Button>
      ) : null}
    </header>
  );
}

export function BoardPhoneBar(props: BarProps) {
  const { t } = useTranslation();
  const { title, trail } = props;
  return (
    <header className="z-10 shrink-0 border-(--border-default) border-b bg-(--bg-canvas)">
      <div className="flex h-14 items-center pr-4 pl-1.5">
        {trail ? (
          <Button
            aria-label={t("Back to boards")}
            className="size-11"
            onClick={trail.onOpenBoards}
            size="icon"
            type="button"
            variant="ghost"
          >
            <IconChevronLeft className="size-5" />
          </Button>
        ) : null}
        <h2
          className={cn(
            "min-w-0 flex-1 truncate font-semibold text-(--text-strong) text-[17px] leading-[21px]",
            "ml-[10px]",
          )}
        >
          {title}
        </h2>
        <BoardMenu {...props} align="end">
          <Button
            aria-label={t("More options")}
            className="size-11"
            size="icon"
            type="button"
            variant="ghost"
          >
            <IconDots className="size-5" />
          </Button>
        </BoardMenu>
      </div>
      <p className="flex min-h-9 items-center gap-2 px-4 py-2 text-(--text-muted) text-[12.5px] leading-[15px]">
        <IconEye aria-hidden className="size-[15px] shrink-0" />
        {t("On a phone, the board opens to look and comment.")}
      </p>
    </header>
  );
}
