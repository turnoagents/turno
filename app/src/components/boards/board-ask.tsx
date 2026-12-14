/**
 * "Pedir ao agente" (Figma Quadros 06): the request is written at the foot of the board, and the
 * same card then follows the agent step by step, with "Parar".
 */
import type { BoardAskRun } from "@openbot/shared/boards";
import type { AgentStep } from "@openbot/shared/todo-list";
import {
  IconAlertCircle,
  IconArrowUp,
  IconChevronDown,
  IconCircle,
  IconCircleCheck,
  IconCircleMinus,
  IconLoader2,
  IconX,
} from "@tabler/icons-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentFace } from "@/components/agents/agent-face";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import type { BoardAgent } from "./board-bar";
import { FLOATING } from "./board-tools";

export type BoardRunView = Pick<
  BoardAskRun,
  "runId" | "agentId" | "status" | "steps"
> & {
  /** What was asked; somebody else's request arrives without it. */
  instruction?: string;
};

const CARD =
  "flex w-full flex-col gap-[10px] px-[14px] py-[12px] text-(--text-strong)";

function Face({ agent, size }: { agent?: BoardAgent; size: number }) {
  return (
    <AgentFace
      imageUrl={agent?.avatarImageUrl}
      name={agent?.name ?? ""}
      seed={agent?.avatarSeed ?? agent?.id ?? "board"}
      size={size}
    />
  );
}

export function BoardAskForm({
  agents,
  selected,
  sending,
  onSend,
  onClose,
}: {
  agents: BoardAgent[];
  /** How many cards the request is about; none means the whole board. */
  selected: number;
  sending: boolean;
  onSend: (instruction: string, agentId: string) => void;
  onClose?: () => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const [agentId, setAgentId] = useState(agents[0]?.id ?? "");
  const agent = agents.find((each) => each.id === agentId) ?? agents[0];
  const ready = Boolean(text.trim() && agent && !sending);
  const send = () => {
    if (ready && agent) onSend(text.trim(), agent.id);
  };
  if (!agent)
    return (
      <div className={CARD}>
        <div className="flex items-start gap-2">
          <p className="min-w-0 flex-1 text-(--text-default) text-[13px] leading-[19px]">
            {t("Add an agent to this project to ask for changes here.")}
          </p>
          {onClose ? <Close onClose={onClose} /> : null}
        </div>
      </div>
    );
  return (
    <form
      className={CARD}
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <div className="flex items-center gap-[8px]">
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <button
                aria-label={t("Agent: {{name}}", { name: agent.name })}
                className="flex min-w-0 items-center gap-[8px] rounded-[8px] outline-none focus-visible:ring-2 focus-visible:ring-(--border-focus)"
                type="button"
              >
                <Face agent={agent} size={20} />
                <span className="truncate font-semibold text-[13px] leading-4">
                  {agent.name}
                </span>
                <IconChevronDown className="size-[14px] shrink-0 text-(--text-muted)" />
              </button>
            }
          />
          <DropdownMenuContent className="w-56" side="top" sideOffset={10}>
            {agents.map((each) => (
              <DropdownMenuItem
                key={each.id}
                onClick={() => setAgentId(each.id)}
              >
                <Face agent={each} size={20} />
                <span className="min-w-0 flex-1 truncate">{each.name}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <span className="min-w-0 flex-1 truncate text-(--text-muted) text-[12.5px] leading-[15px]">
          {selected === 0
            ? t("About the whole board")
            : selected === 1
              ? t("About the selected card")
              : t("About the {{count}} selected cards", { count: selected })}
        </span>
        {onClose ? <Close onClose={onClose} /> : null}
      </div>
      <div className="flex items-end gap-2">
        <textarea
          aria-label={t("What should the agent do on the board?")}
          // biome-ignore lint/a11y/noAutofocus: the person just opened this field.
          autoFocus
          className="field-sizing-content max-h-[160px] min-h-[38px] min-w-0 flex-1 resize-none bg-transparent text-(--text-strong) text-[13px] leading-[19px] outline-none placeholder:text-(--text-faint) max-md:text-[16px]"
          maxLength={4000}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") onClose?.();
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              send();
            }
          }}
          placeholder={t(
            "E.g.: group what is left by owner and connect it all to the launch.",
          )}
          rows={2}
          value={text}
        />
        <Button
          aria-label={t("Send request")}
          className="size-8 rounded-full"
          disabled={!ready}
          size="icon"
          type="submit"
        >
          {sending ? (
            <IconLoader2 className="size-4 animate-spin motion-reduce:animate-none" />
          ) : (
            <IconArrowUp className="size-4" />
          )}
        </Button>
      </div>
    </form>
  );
}

function Close({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <button
      aria-label={t("Close")}
      className="flex size-7 shrink-0 items-center justify-center rounded-[8px] text-(--text-muted) outline-none hover:bg-(--bg-hover) focus-visible:ring-2 focus-visible:ring-(--border-focus)"
      onClick={onClose}
      type="button"
    >
      <IconX className="size-[15px]" />
    </button>
  );
}

function StepMark({ status }: { status: AgentStep["status"] }) {
  const look = "size-[14px] shrink-0 text-(--text-muted)";
  if (status === "done") return <IconCircleCheck className={look} />;
  if (status === "in_progress")
    return (
      <IconLoader2
        className={cn(look, "animate-spin motion-reduce:animate-none")}
      />
    );
  if (status === "failed")
    return (
      <IconAlertCircle className="size-[14px] shrink-0 text-(--text-danger)" />
    );
  if (status === "stopped") return <IconCircleMinus className={look} />;
  return <IconCircle className={look} />;
}

export function BoardRunCard({
  run,
  agent,
  stopping,
  onStop,
  onClose,
  onAgain,
}: {
  run: BoardRunView;
  agent?: BoardAgent;
  stopping: boolean;
  onStop: () => void;
  onClose: () => void;
  onAgain: () => void;
}) {
  const { t } = useTranslation();
  const name = agent?.name ?? t("The agent");
  const running = run.status === "running";
  const done = run.steps.filter((step) => step.status === "done").length;
  const total = run.steps.length;
  // A list still open says how far it is; one that only grows says how many it has done.
  const at = Math.min(
    total,
    done + (run.steps.some((step) => step.status === "in_progress") ? 1 : 0),
  );
  const count =
    total === 0
      ? ""
      : done === total
        ? total === 1
          ? t("1 step")
          : t("{{count}} steps", { count: total, context: "board" })
        : t("{{at}} of {{total}} steps", { at, total });
  const headline = running
    ? t("{{name}} is organizing the board", { name })
    : run.status === "completed"
      ? t("{{name}} finished", { name })
      : run.status === "stopped"
        ? t("You stopped {{name}}", { name })
        : t("{{name}} could not finish", { name });
  return (
    <div className={CARD} data-slot="board-run" data-status={run.status}>
      <div className="flex min-h-7 items-center gap-[8px]">
        <Face agent={agent} size={20} />
        <p
          aria-live="polite"
          className="flex min-w-0 flex-1 items-baseline gap-[8px]"
        >
          <span className="truncate font-semibold text-[13px] leading-4">
            {headline}
          </span>
          {count ? (
            <span className="shrink-0 text-(--text-muted) text-[12.5px] leading-[15px]">
              {count}
            </span>
          ) : null}
        </p>
        {running ? (
          <button
            className="flex h-7 shrink-0 items-center rounded-[8px] border border-(--border-default) px-[12px] font-medium text-[12.5px] text-(--text-strong) leading-[15px] outline-none hover:bg-(--bg-hover) focus-visible:ring-2 focus-visible:ring-(--border-focus) disabled:opacity-60"
            disabled={stopping}
            onClick={onStop}
            type="button"
          >
            {t("Stop")}
          </button>
        ) : (
          <>
            <button
              className="flex h-7 shrink-0 items-center rounded-[8px] border border-(--border-default) px-[12px] font-medium text-[12.5px] text-(--text-strong) leading-[15px] outline-none hover:bg-(--bg-hover) focus-visible:ring-2 focus-visible:ring-(--border-focus)"
              onClick={onAgain}
              type="button"
            >
              {t("Ask again")}
            </button>
            <Close onClose={onClose} />
          </>
        )}
      </div>
      {run.instruction ? (
        <p className="line-clamp-3 border-(--border-default) border-l-2 px-[12px] py-[2px] text-(--text-default) text-[13px] leading-4">
          {run.instruction}
        </p>
      ) : null}
      {total > 0 ? (
        <ol className="flex max-h-[180px] flex-col gap-[6px] overflow-y-auto">
          {run.steps.map((step) => (
            <li
              className={cn(
                "flex items-start gap-[8px] text-[12.5px] leading-[15px]",
                step.status === "pending" || step.status === "stopped"
                  ? "text-(--text-faint)"
                  : "font-medium text-(--text-default)",
              )}
              key={step.id}
            >
              <StepMark status={step.status} />
              <span className="min-w-0 wrap-anywhere">{step.label}</span>
            </li>
          ))}
        </ol>
      ) : run.status === "failed" ? (
        <p className="text-(--text-muted) text-[12.5px] leading-[18px]">
          {t("Nothing on the board was lost. Try asking again.")}
        </p>
      ) : null}
    </div>
  );
}

/** Where the card sits on a computer: over the foot of the canvas, in the tools' place. */
export function BoardAskDock({ children }: { children: React.ReactNode }) {
  return (
    <div
      className={cn(
        "slide-in-from-bottom-2 fade-in-0 absolute bottom-4 left-1/2 z-20 w-[560px] max-w-[calc(100%-16px)] -translate-x-1/2 animate-in rounded-[16px] shadow-[0px_8px_24px_0px_#0000001f] duration-200 motion-reduce:animate-none",
        FLOATING,
      )}
      data-slot="board-ask"
    >
      {children}
    </div>
  );
}
