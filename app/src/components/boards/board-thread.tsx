/**
 * The conversation on a note (Figma Quadros 07), beside it: who said what, and a field where "@"
 * calls an agent to answer right there.
 */
import type { BoardCommentRecord } from "@openbot/shared/boards";
import { IconCheck, IconLoader2 } from "@tabler/icons-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentFace } from "@/components/agents/agent-face";
import { Popover, PopoverContent, PopoverTitle } from "@/components/ui/popover";
import { whenLabel } from "@/lib/when-label";
import type { BoardAgent } from "./board-bar";

const fold = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

/** The agent a comment calls by name ("@Vega …"); the longest name wins ("@Ana Paula" over "@Ana"). */
export function mentionedAgent(
  text: string,
  agents: readonly BoardAgent[],
): BoardAgent | undefined {
  const folded = fold(text);
  return [...agents]
    .sort((a, b) => b.name.length - a.name.length)
    .find((agent) => {
      const at = folded.indexOf(`@${fold(agent.name)}`);
      if (at < 0) return false;
      const before = at === 0 ? " " : (folded[at - 1] ?? " ");
      const after = folded[at + agent.name.length + 1] ?? " ";
      return /\s|[([]/.test(before) && !/[\p{L}\p{N}]/u.test(after);
    });
}

export type BoardThreadProps = {
  comments: BoardCommentRecord[];
  agents: BoardAgent[];
  /** Names by person id: the one signed in and who has the board open. */
  people: ReadonlyMap<string, string>;
  /** The agent whose answer is being written. */
  answering?: BoardAgent | null;
  sending: boolean;
  onSend: (text: string, agentId?: string) => void;
  onResolve: () => void;
};

export function BoardThread({
  comments,
  agents,
  people,
  answering,
  sending,
  onSend,
  onResolve,
}: BoardThreadProps) {
  const { t, i18n } = useTranslation();
  const [text, setText] = useState("");
  const [active, setActive] = useState(0);
  const typed = /(?:^|\s)@([\p{L}\p{N} ]{0,40})$/u.exec(text);
  const options = useMemo(
    () =>
      typed
        ? agents
            .filter((agent) =>
              fold(agent.name).startsWith(fold(typed[1] ?? "")),
            )
            .slice(0, 5)
        : [],
    [agents, typed],
  );
  const pick = (agent: BoardAgent) => {
    setText((now) => now.replace(/@[\p{L}\p{N} ]{0,40}$/u, `@${agent.name} `));
    setActive(0);
  };
  const send = () => {
    const said = text.trim();
    if (!said || sending) return;
    onSend(said, mentionedAgent(said, agents)?.id);
    setText("");
  };
  let called: BoardAgent | undefined;
  const rows = comments.map((comment) => {
    const mentioned = mentionedAgent(comment.text, agents);
    if (comment.authorKind !== "agent") {
      called = mentioned;
      return { comment, agent: undefined };
    }
    // The record keeps who asked; the answer is from the agent the comment before it called.
    return { comment, agent: called };
  });

  return (
    <div className="flex flex-col gap-[12px]">
      {rows.length > 0 || answering ? (
        <ol className="flex max-h-[min(320px,45dvh)] flex-col gap-[12px] overflow-y-auto">
          {rows.map(({ comment, agent }) => {
            const byAgent = comment.authorKind === "agent";
            const name = byAgent
              ? (agent?.name ?? t("Agent"))
              : (people.get(comment.authorId) ?? t("Someone on the project"));
            return (
              <li className="flex items-start gap-[8px]" key={comment.id}>
                {byAgent ? (
                  <AgentFace
                    imageUrl={agent?.avatarImageUrl}
                    name={name}
                    seed={agent?.avatarSeed ?? "board-agent"}
                    size={22}
                  />
                ) : (
                  <span
                    aria-hidden
                    className="flex size-[22px] shrink-0 items-center justify-center rounded-full bg-(--bg-muted) font-semibold text-(--text-strong) text-[10.5px] leading-normal"
                  >
                    {name.slice(0, 1).toUpperCase()}
                  </span>
                )}
                <div className="flex min-w-0 flex-1 flex-col gap-[2px]">
                  <p className="flex items-baseline gap-[6px]">
                    <span className="truncate font-semibold text-(--text-strong) text-[12.5px] leading-[15px]">
                      {name}
                    </span>
                    <time
                      className="shrink-0 text-(--text-faint) text-[11.5px] leading-[14px]"
                      dateTime={comment.createdAt}
                    >
                      {whenLabel(comment.createdAt, i18n.language)}
                    </time>
                  </p>
                  <p className="wrap-anywhere whitespace-pre-wrap text-(--text-default) text-[13px] leading-[18px]">
                    {comment.text}
                  </p>
                </div>
              </li>
            );
          })}
          {answering ? (
            <li
              aria-live="polite"
              className="flex items-center gap-[8px] text-(--text-muted) text-[12.5px] leading-[15px]"
            >
              <AgentFace
                imageUrl={answering.avatarImageUrl}
                name={answering.name}
                seed={answering.avatarSeed}
                size={22}
                state="working"
              />
              {t("{{name}} is answering…", { name: answering.name })}
            </li>
          ) : null}
        </ol>
      ) : null}
      <div className="relative">
        {options.length > 0 ? (
          <div
            aria-label={t("Agents")}
            className="absolute right-0 bottom-[38px] left-0 z-10 rounded-[12px] border border-(--border-default) bg-(--bg-canvas) p-[4px] shadow-[0px_8px_24px_0px_#0000001f]"
            id="board-mention-list"
            role="listbox"
          >
            {options.map((agent, index) => (
              <button
                aria-selected={index === active}
                className="flex h-[34px] w-full items-center gap-[8px] rounded-[8px] px-[8px] text-left font-medium text-(--text-strong) text-[13px] outline-none hover:bg-(--bg-selected) aria-selected:bg-(--bg-selected)"
                key={agent.id}
                onClick={() => pick(agent)}
                onMouseDown={(event) => event.preventDefault()}
                role="option"
                tabIndex={-1}
                type="button"
              >
                <AgentFace
                  imageUrl={agent.avatarImageUrl}
                  name={agent.name}
                  seed={agent.avatarSeed}
                  size={20}
                />
                <span className="truncate">{agent.name}</span>
              </button>
            ))}
          </div>
        ) : null}
        <input
          aria-autocomplete="list"
          aria-controls={options.length > 0 ? "board-mention-list" : undefined}
          aria-expanded={options.length > 0}
          aria-label={comments.length > 0 ? t("Reply") : t("Comment")}
          className="h-[34px] w-full rounded-full border border-(--border-default) bg-(--bg-surface) px-[12px] text-(--text-strong) text-[12.5px] leading-[15px] outline-none placeholder:text-(--text-faint) focus-visible:border-(--border-focus) max-md:text-[16px] max-md:placeholder:text-[12.5px]"
          maxLength={2000}
          onChange={(event) => {
            setText(event.target.value);
            setActive(0);
          }}
          onKeyDown={(event) => {
            if (options.length > 0) {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const step = event.key === "ArrowDown" ? 1 : -1;
                setActive((active + step + options.length) % options.length);
                return;
              }
              const chosen = options[active];
              if ((event.key === "Enter" || event.key === "Tab") && chosen) {
                event.preventDefault();
                pick(chosen);
                return;
              }
            }
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              send();
            }
          }}
          placeholder={
            comments.length > 0
              ? t("Reply… use @ to call an agent")
              : t("Comment… use @ to call an agent")
          }
          role="combobox"
          value={text}
        />
        {sending && !answering ? (
          <IconLoader2 className="absolute top-[10px] right-[12px] size-[14px] animate-spin text-(--text-muted) motion-reduce:animate-none" />
        ) : null}
      </div>
      {comments.length > 0 ? (
        <button
          className="absolute top-[10px] right-[10px] flex h-6 items-center gap-1 rounded-[6px] bg-(--bg-canvas) px-1.5 text-(--text-muted) text-[11.5px] opacity-0 outline-none transition-opacity hover:bg-(--bg-hover) hover:text-(--text-strong) focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-(--border-focus) group-hover/thread:opacity-100 max-md:opacity-100"
          onClick={onResolve}
          type="button"
        >
          <IconCheck className="size-[13px]" />
          {t("Resolve")}
        </button>
      ) : null}
    </div>
  );
}

export function BoardThreadPopover({
  anchor,
  onClose,
  ...thread
}: BoardThreadProps & { anchor: Element | null; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Popover onOpenChange={(open) => (open ? undefined : onClose())} open>
      <PopoverContent
        align="start"
        anchor={anchor}
        className="group/thread nowheel relative w-[320px] max-w-[calc(100vw-24px)] gap-0 rounded-[14px] border border-(--border-default) bg-(--bg-canvas) p-[14px] shadow-[0px_8px_24px_0px_#0000001f] ring-0 dark:bg-(--bg-surface)"
        data-slot="board-thread"
        side="left"
        sideOffset={12}
      >
        <PopoverTitle className="sr-only">{t("Conversation")}</PopoverTitle>
        <BoardThread {...thread} />
      </PopoverContent>
    </Popover>
  );
}
