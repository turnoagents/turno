/**
 * "+ Adicionar nó" BY CONTEXT (Figma Quadros 12 e 13, CEO 09/12).
 *
 * A board is a flow when it holds a trigger. In a flow the menu offers only the five steps the
 * engine really runs (four without AI, and "Pedir a um agente"); on a free board it offers the five
 * live cards and "Começar um fluxo". Notes, shapes and text stay on the toolbar.
 *
 * The rows are kinds; the entity (which agent, which page…) is chosen in a submenu from the live
 * catalogue, so a card is never created pointing at nothing.
 */
import type { BoardLiveNodeKind } from "@openbot/shared/boards";
import {
  IconChecklist,
  IconClock,
  IconFileText,
  IconMail,
  IconPaperclip,
  IconPlus,
  IconRefresh,
  IconRepeat,
  IconRobot,
  IconRoute,
} from "@tabler/icons-react";
import type { ComponentType, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import type {
  BoardLiveCatalog,
  FlowStepChoice,
  LiveEntityOption,
} from "./board-nodes";
import type { FlowActionKind } from "./flow-nodes";

type Icon = ComponentType<{ className?: string }>;

const ROW =
  "h-[34px] gap-[10px] rounded-[8px] px-[8px] py-0 focus:bg-(--bg-selected) data-popup-open:bg-(--bg-selected) data-open:bg-(--bg-selected)";
const ROW_TALL = "h-[44px]";

function OptionIcon({ icon: Glyph }: { icon: Icon }) {
  return (
    <span className="flex size-[26px] shrink-0 items-center justify-center rounded-[6px] bg-(--bg-muted) text-(--text-default)">
      <Glyph className="size-[14px]" />
    </span>
  );
}

function OptionText({ title, hint }: { title: string; hint?: string }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-px leading-normal">
      <span className="truncate font-medium text-(--text-strong) text-[13px]">
        {title}
      </span>
      {hint ? (
        <span className="truncate text-(--text-muted) text-[12px]">{hint}</span>
      ) : null}
    </span>
  );
}

function GroupLabel({ children }: { children: ReactNode }) {
  return (
    <DropdownMenuLabel className="flex h-[30px] items-end px-[12px] pt-0 pb-[4px] font-medium text-(--text-faint) text-[11px]">
      {children}
    </DropdownMenuLabel>
  );
}

/** A kind row that opens the list of real entities of that kind. */
function EntityPicker({
  icon,
  title,
  hint,
  entities,
  onPick,
  testId,
}: {
  icon: Icon;
  title: string;
  hint?: string;
  entities: LiveEntityOption[];
  onPick: (id: string) => void;
  testId: string;
}) {
  const { t } = useTranslation();
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger
        className={cn(
          ROW,
          hint && ROW_TALL,
          "[&>svg:last-child]:text-(--text-faint)",
        )}
        data-testid={testId}
      >
        <OptionIcon icon={icon} />
        <OptionText hint={hint} title={title} />
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="max-h-[320px] w-[240px] rounded-[12px] border border-(--border-default) bg-(--bg-canvas) p-[6px] shadow-[0px_8px_24px_0px_#0000001f] ring-0">
        {entities.length === 0 ? (
          <p className="px-[8px] py-[8px] text-(--text-muted) text-[12px]">
            {t("Nothing here yet")}
          </p>
        ) : (
          entities.map((entity) => (
            <DropdownMenuItem
              className={ROW}
              key={entity.id}
              onClick={() => onPick(entity.id)}
            >
              <OptionText title={entity.name} />
            </DropdownMenuItem>
          ))
        )}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

const FLOW_STEPS: ReadonlyArray<{
  kind: FlowActionKind;
  icon: Icon;
  title: string;
  hint?: string;
}> = [
  {
    kind: "refresh_page_blocks",
    icon: IconRefresh,
    title: "Update a page",
    hint: "Recalculates numbers and tables",
  },
  {
    kind: "move_or_assign_task",
    icon: IconChecklist,
    title: "Move or assign task",
  },
  { kind: "notify_person", icon: IconMail, title: "Notify a person" },
  { kind: "call_webhook", icon: IconRoute, title: "Call a webhook" },
];

const LIVE_KINDS: ReadonlyArray<{
  kind: BoardLiveNodeKind;
  icon: Icon;
  title: string;
  list: keyof BoardLiveCatalog;
}> = [
  { kind: "agent", icon: IconRobot, title: "Agent", list: "agents" },
  { kind: "task", icon: IconChecklist, title: "Task", list: "tasks" },
  { kind: "page", icon: IconFileText, title: "Page", list: "pages" },
  { kind: "routine", icon: IconRepeat, title: "Routine", list: "routines" },
  { kind: "file", icon: IconPaperclip, title: "File", list: "files" },
];

/** The five steps a flow can run; the toolbar and "+ Próxima etapa" offer the same ones. */
function FlowStepItems({
  agents,
  onChoose,
}: {
  agents: LiveEntityOption[];
  onChoose: (choice: FlowStepChoice) => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <DropdownMenuGroup className="px-[6px]">
        <GroupLabel>{t("Without AI · uses no tokens")}</GroupLabel>
        {FLOW_STEPS.map((step) => (
          <DropdownMenuItem
            className={cn(ROW, step.hint && ROW_TALL)}
            key={step.kind}
            onClick={() => onChoose({ kind: "action", actionKind: step.kind })}
          >
            <OptionIcon icon={step.icon} />
            <OptionText
              hint={step.hint ? t(step.hint) : undefined}
              title={t(step.title)}
            />
          </DropdownMenuItem>
        ))}
      </DropdownMenuGroup>
      <DropdownMenuGroup className="px-[6px]">
        <GroupLabel>{t("With AI")}</GroupLabel>
        <EntityPicker
          entities={agents}
          hint={t("Limited runs per day")}
          icon={IconRobot}
          onPick={(agentId) => onChoose({ kind: "agent", agentId })}
          testId="board-add-ask-agent"
          title={t("Ask an agent", { context: "flow" })}
        />
      </DropdownMenuGroup>
    </>
  );
}

const MENU =
  "w-[284px] rounded-[12px] border border-(--border-default) bg-(--bg-canvas) px-0 py-[6px] shadow-[0px_8px_24px_0px_#0000001f] ring-0 dark:bg-(--bg-surface)";

/** "+ Próxima etapa" (Figma Quadros 10 and 11), after the last card of a branch. */
export function NextStepMenu({
  agents,
  onChoose,
}: {
  agents: LiveEntityOption[];
  onChoose: (choice: FlowStepChoice) => void;
}) {
  const { t } = useTranslation();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            className="nodrag nopan flex h-[26px] items-center gap-[6px] whitespace-nowrap rounded-full border border-(--border-default) bg-(--bg-canvas) px-[8px] font-medium text-(--text-muted) text-[12.5px] leading-[15px] outline-none hover:text-(--text-strong) focus-visible:ring-2 focus-visible:ring-(--border-focus) data-popup-open:border-(--text-strong) data-popup-open:bg-(--bg-selected) dark:bg-(--bg-surface)"
            data-testid="flow-next-step"
            type="button"
          >
            <IconPlus className="size-[13px]" />
            {t("Next step", { context: "flow" })}
          </button>
        }
      />
      <DropdownMenuContent
        align="start"
        className={MENU}
        side="bottom"
        sideOffset={6}
      >
        <FlowStepItems agents={agents} onChoose={onChoose} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function AddNodeMenu({
  isFlow,
  liveCatalog,
  onAddLive,
  onAddAction,
  onAddAgentStep,
  onStartFlow,
}: {
  isFlow: boolean;
  liveCatalog?: BoardLiveCatalog;
  onAddLive: (kind: BoardLiveNodeKind, id: string) => void;
  onAddAction: (kind: FlowActionKind) => void;
  onAddAgentStep: (agentId: string) => void;
  onStartFlow: () => void;
}) {
  const { t } = useTranslation();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            className="ml-[2px] flex h-9 shrink-0 items-center gap-[6px] whitespace-nowrap rounded-[10px] border border-(--border-default) px-[12px] font-medium text-(--text-strong) text-[13px] leading-4 outline-none transition-colors hover:bg-(--bg-hover) focus-visible:ring-2 focus-visible:ring-(--border-focus) data-popup-open:bg-(--bg-selected)"
            data-testid="board-add-node"
            type="button"
          >
            <IconPlus className="size-4" />
            {t("Add node")}
          </button>
        }
      />
      <DropdownMenuContent
        align="end"
        className={MENU}
        data-testid={isFlow ? "board-add-menu-flow" : "board-add-menu-free"}
        side="top"
        sideOffset={8}
      >
        {isFlow ? (
          <FlowStepItems
            agents={liveCatalog?.agents ?? []}
            onChoose={(choice) =>
              choice.kind === "agent"
                ? onAddAgentStep(choice.agentId)
                : onAddAction(choice.actionKind)
            }
          />
        ) : (
          <>
            <DropdownMenuGroup className="px-[6px]">
              <GroupLabel>{t("Live cards")}</GroupLabel>
              {LIVE_KINDS.map((live) => (
                <EntityPicker
                  entities={liveCatalog?.[live.list] ?? []}
                  icon={live.icon}
                  key={live.kind}
                  onPick={(id) => onAddLive(live.kind, id)}
                  testId={`board-add-live-${live.kind}`}
                  title={t(live.title)}
                />
              ))}
            </DropdownMenuGroup>
            <DropdownMenuGroup className="px-[6px]">
              <GroupLabel>{t("Automation")}</GroupLabel>
              <DropdownMenuItem
                className={cn(ROW, ROW_TALL)}
                data-testid="board-add-start-flow"
                onClick={onStartFlow}
              >
                <OptionIcon icon={IconClock} />
                <OptionText
                  hint={t("A trigger and its steps")}
                  title={t("Start a flow")}
                />
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
