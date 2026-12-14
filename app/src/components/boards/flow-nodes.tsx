/**
 * Flow nodes of a board (#789 + #684): the Trigger that starts a flow and the no-AI Action steps.
 *
 * The look is the Figma "Quadros · 10 fluxo montado" (nodes 354:36127 "Nó · Gatilho",
 * 354:36190 "Nó · Ação sem IA", 354:38730 "Nó · Adicionar gatilho (vazio)"). The server turns
 * these nodes into automations (`server/src/boards/ask-and-flow.ts`), so a node only stores what
 * that sync reads: `triggerType`, `enabled`, `filters` and `automationId` on the trigger;
 * `actionKind` and `actionConfig` on an action.
 */
import type { TriggerCatalogEntry } from "@openbot/shared/automations";
import type {
  BoardDocument,
  BoardNode,
  BoardNodeData,
} from "@openbot/shared/boards";
import {
  IconAlertTriangle,
  IconArrowsExchange,
  IconBell,
  IconBrandGithub,
  IconBrandSlack,
  IconCalendarTime,
  IconCheck,
  IconChecklist,
  IconChevronDown,
  IconCircleCheck,
  IconClock,
  IconCopy,
  IconDots,
  IconFileText,
  IconHandClick,
  IconLoader2,
  IconLock,
  IconMail,
  IconMessageCircle,
  IconPencil,
  IconPlayerPlay,
  IconRefresh,
  IconTrash,
  IconWebhook,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Handle, type Node, type NodeProps, Position } from "@xyflow/react";
import { type ReactNode, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentFace } from "@/components/agents/agent-face";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import {
  automationsQueryOptions,
  automationTriggersQueryOptions,
} from "@/lib/automations/queries";
import { CARD_STATUSES, STATUS_NAME } from "@/lib/board/cards";
import { relativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { whenLabel } from "@/lib/when-label";
import { NextStepMenu } from "./add-node-menu";
import type { FlowNodeData } from "./board-nodes";
import { AddTriggerFace, AddTriggerMenu, triggerLabel } from "./trigger-menu";

export type FlowNodeContext = FlowNodeData;

/** The four steps a flow can run without AI (the fifth, `ask_agent`, is the Agent node). */
export const FLOW_ACTION_KINDS = [
  "refresh_page_blocks",
  "move_or_assign_task",
  "notify_person",
  "call_webhook",
] as const;
export type FlowActionKind = (typeof FLOW_ACTION_KINDS)[number];

const ACTION_LABEL: Record<FlowActionKind, string> = {
  refresh_page_blocks: "Update a page",
  move_or_assign_task: "Move or assign the task",
  notify_person: "Notify a person",
  call_webhook: "Call a webhook",
};

const ACTION_ICON: Record<FlowActionKind, typeof IconRefresh> = {
  refresh_page_blocks: IconRefresh,
  move_or_assign_task: IconArrowsExchange,
  notify_person: IconBell,
  call_webhook: IconWebhook,
};

/** Fixed node sizes, so the minimap, `fitView` and the edges know them before measuring. */
export function flowNodeSize(
  node: BoardNode,
  agentStep = false,
  /** The agent's card grows to say what its last run answered. */
  ran = false,
): { w: number; h: number } {
  if (agentStep) return { w: 340, h: ran ? 380 : 297 };
  if (node.kind === "trigger") {
    if (!node.data.triggerType) return { w: 320, h: 141 };
    const filters = triggerFilterFields(node.data.triggerType);
    const rows =
      (filters.includes("fromStatus") || filters.includes("toStatus") ? 1 : 0) +
      (filters.includes("projectId") ? 1 : 0) +
      (filters.includes("agentId") ? 1 : 0);
    return { w: 320, h: 174 + rows * 67 };
  }
  const kind = node.data.actionKind as FlowActionKind | undefined;
  if (kind === "move_or_assign_task") return { w: 320, h: 222 };
  if (kind === "notify_person") return { w: 320, h: 238 };
  return { w: 320, h: 222 };
}

/**
 * Agent nodes that are a step of the flow ("Pedir a um agente"), so they draw the request field
 * instead of the live card: on a board with a trigger, an agent created as a step (it carries
 * `text`, the instruction the server sends) or one reached by the flow's edges.
 */
export function flowAgentStepIds(doc: BoardDocument): Set<string> {
  const steps = new Set<string>();
  if (!doc.nodes.some((node) => node.kind === "trigger")) return steps;
  const byId = new Map(doc.nodes.map((node) => [node.id, node]));
  const reached = new Set(
    doc.nodes.filter((node) => node.kind === "trigger").map((node) => node.id),
  );
  const queue = [...reached];
  while (queue.length > 0) {
    const from = queue.shift();
    for (const edge of doc.edges) {
      if (edge.from !== from || reached.has(edge.to)) continue;
      const kind = byId.get(edge.to)?.kind;
      if (kind !== "action" && kind !== "agent") continue;
      reached.add(edge.to);
      queue.push(edge.to);
    }
  }
  for (const node of doc.nodes) {
    if (node.kind !== "agent") continue;
    if (reached.has(node.id) || typeof node.data.text === "string")
      steps.add(node.id);
  }
  return steps;
}

/** The filters each trigger offers; mirrors the server catalog, used before it loads. */
function triggerFilterFields(
  type: string,
): TriggerCatalogEntry["filters"][number][] {
  if (type === "task.status_changed")
    return ["projectId", "fromStatus", "toStatus"];
  if (
    type === "task.created" ||
    type === "project.file_added" ||
    type === "page.commented"
  )
    return ["projectId"];
  if (type === "email" || type === "slack") return ["agentId"];
  return [];
}

function triggerIcon(type: string | null | undefined) {
  switch (type) {
    case "task.status_changed":
    case "task.created":
      return IconChecklist;
    case "project.file_added":
      return IconFileText;
    case "page.commented":
      return IconMessageCircle;
    case "routine.failed":
    case "model_account.limit_reached":
      return IconAlertTriangle;
    case "approval.requested":
      return IconCircleCheck;
    case "github":
      return IconBrandGithub;
    case "slack":
      return IconBrandSlack;
    case "email":
      return IconMail;
    case "webhook":
      return IconWebhook;
    case "schedule":
      return IconCalendarTime;
    case "manual":
      return IconHandClick;
    default:
      return IconClock;
  }
}

function filterValue(data: BoardNodeData, field: string): string {
  const hit = (data.filters ?? []).find(
    (f) => f.field === field && f.op === "eq",
  );
  return typeof hit?.value === "string" ? hit.value : "";
}

function withFilter(
  data: BoardNodeData,
  field: string,
  value: string,
): BoardNodeData["filters"] {
  const rest = (data.filters ?? []).filter((f) => f.field !== field);
  return value ? [...rest, { field, op: "eq", value }] : rest;
}

/** The ports sit on the header's line, as the frame draws them, so the edges leave straight. */
const PORT =
  "top-[27px]! size-2.5! border-[1.5px]! border-(--border-strong)! bg-(--bg-canvas)!";

/** Card frame shared by the flow's cards: radius 12, header / body / footer, ports and next step. */
function FlowCard({
  ctx,
  selected,
  className,
  entry = false,
  children,
}: {
  ctx: FlowNodeContext;
  selected?: boolean;
  className?: string;
  /** A trigger starts the flow: nothing arrives at it. */
  entry?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { boardNode, readOnly, onAddNextStep } = ctx;
  const count = ctx.commentCounts?.[boardNode.id] ?? 0;
  return (
    <div
      className={cn(
        "group relative flex h-full w-full flex-col rounded-[12px] border border-(--border-default) bg-(--bg-canvas) text-(--text-strong) shadow-[0px_2px_8px_0px_#0000000f]",
        selected && "border-(--text-strong)",
        ctx.searchMatch && "border-(--status-info)",
        ctx.highlighted && "border-(--brand-violet) border-2",
        className,
      )}
    >
      {entry ? null : (
        <Handle
          className={PORT}
          id="l"
          position={Position.Left}
          type="source"
        />
      )}
      <Handle className={PORT} id="r" position={Position.Right} type="source" />
      {children}
      {ctx.lastStep && !readOnly && onAddNextStep ? (
        <div className="absolute top-[14px] left-[calc(100%+6px)] flex items-center">
          <span
            aria-hidden
            className="w-[30px] border-(--border-strong) border-t-[1.5px] border-dashed"
          />
          <NextStepMenu
            agents={ctx.liveCatalog?.agents ?? []}
            onChoose={(choice) => onAddNextStep(boardNode.id, choice)}
          />
        </div>
      ) : null}
      {count > 0 ? (
        <button
          aria-label={
            count === 1
              ? t("1 comment")
              : t("{{count}} comments on this note", { count })
          }
          className="nodrag absolute -top-[13px] -right-[13px] z-10 flex size-[26px] items-center justify-center rounded-full bg-(--action-primary) font-semibold text-(--action-on-primary) text-[11.5px] leading-normal"
          onClick={(event) => {
            event.stopPropagation();
            ctx.onOpenComment(boardNode.id);
          }}
          type="button"
        >
          {count}
        </button>
      ) : null}
    </div>
  );
}

/** "⋯" of a card: the kinds it can become, then rename, run, comment, duplicate and delete. */
function CardMenu({
  ctx,
  kinds,
  onRename,
  canRun = false,
}: {
  ctx: FlowNodeContext;
  kinds?: ReactNode;
  onRename?: () => void;
  canRun?: boolean;
}) {
  const { t } = useTranslation();
  const { boardNode, readOnly, onRunStep } = ctx;
  if (readOnly) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            aria-label={t("Step options")}
            className="nodrag flex size-6 shrink-0 items-center justify-center rounded-[6px] text-(--text-default) outline-none hover:bg-(--bg-hover) focus-visible:ring-2 focus-visible:ring-(--border-focus)"
            type="button"
          >
            <IconDots className="size-4" />
          </button>
        }
      />
      <DropdownMenuContent align="end" className="w-56">
        {kinds}
        {kinds ? <DropdownMenuSeparator /> : null}
        {canRun && onRunStep ? (
          <DropdownMenuItem onClick={() => onRunStep(boardNode.id)}>
            <IconPlayerPlay />
            {t("Run this step")}
          </DropdownMenuItem>
        ) : null}
        {onRename ? (
          <DropdownMenuItem onClick={onRename}>
            <IconPencil />
            {t("Rename")}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem onClick={() => ctx.onOpenComment(boardNode.id)}>
          <IconMessageCircle />
          {t("Comment")}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => ctx.onDuplicate?.(boardNode.id)}>
          <IconCopy />
          {t("Duplicate")}
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() => ctx.onDelete?.(boardNode.id)}
          variant="destructive"
        >
          <IconTrash />
          {t("Delete")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function CardHeader({
  mark,
  title,
  subtitle,
  renaming = false,
  onRenamed,
  children,
}: {
  mark: ReactNode;
  title: string;
  subtitle: string;
  renaming?: boolean;
  /** The new name, or null when the person gave up. */
  onRenamed?: (title: string | null) => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-[10px] px-[14px] py-[12px]">
      {mark}
      <div className="flex min-w-0 flex-1 flex-col gap-px">
        {renaming ? (
          <input
            aria-label={t("Step name")}
            // biome-ignore lint/a11y/noAutofocus: the person just chose Rename.
            autoFocus
            className="nodrag nopan -mx-1 h-4 rounded-[4px] bg-(--bg-muted) px-1 font-semibold text-[13.5px] outline-none"
            defaultValue={title}
            maxLength={200}
            onBlur={(event) => onRenamed?.(event.target.value)}
            onFocus={(event) => event.target.select()}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
              if (event.key === "Escape") onRenamed?.(null);
            }}
          />
        ) : (
          <p className="truncate font-semibold text-(--text-strong) text-[13.5px] leading-4">
            {title}
          </p>
        )}
        <p className="truncate text-(--text-muted) text-[12px] leading-[15px]">
          {subtitle}
        </p>
      </div>
      {children}
    </div>
  );
}

function IconMark({
  icon,
  tone,
}: {
  icon: ReactNode;
  tone: "info" | "success";
}) {
  return (
    <span
      className={cn(
        "flex size-7 shrink-0 items-center justify-center rounded-[8px]",
        tone === "info"
          ? "bg-(--tint-info) text-(--status-info)"
          : "bg-(--tint-success) text-(--text-success)",
      )}
    >
      {icon}
    </span>
  );
}

function CardFooter({
  icon,
  children,
}: {
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="mt-auto flex items-center gap-[6px] rounded-b-[11px] border-(--border-default) border-t bg-(--bg-surface) px-[14px] py-[10px] text-(--text-muted) text-[12px] leading-[15px]">
      <span className="shrink-0">{icon}</span>
      <span className="truncate">{children}</span>
    </div>
  );
}

/** A label above a select that looks like the Figma field (34 tall, radius 8, chevron). */
function SelectField({
  label,
  value,
  onChange,
  disabled,
  icon,
  children,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  icon?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
      <label className="font-medium text-(--text-muted) text-xs" htmlFor={id}>
        {label}
      </label>
      <div className="relative">
        {icon ? (
          <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-(--text-muted)">
            {icon}
          </span>
        ) : null}
        <select
          className={cn(
            "nodrag nopan h-[34px] w-full appearance-none truncate rounded-lg border border-(--border-default) bg-(--bg-canvas) pr-8 text-[13px] text-(--text-strong) outline-none focus-visible:ring-2 focus-visible:ring-(--border-focus) disabled:cursor-default disabled:opacity-100",
            icon ? "pl-8 font-medium" : "pl-2.5",
          )}
          disabled={disabled}
          id={id}
          onChange={(e) => onChange(e.target.value)}
          value={value}
        >
          {children}
        </select>
        {disabled ? null : (
          <IconChevronDown className="pointer-events-none absolute top-1/2 right-2.5 size-3.5 -translate-y-1/2 text-(--text-muted)" />
        )}
      </div>
    </div>
  );
}

function TriggerOptions({ catalog }: { catalog: TriggerCatalogEntry[] }) {
  const { t } = useTranslation();
  const groups: Array<[TriggerCatalogEntry["group"], string]> = [
    ["in_turno", t("In Turno")],
    ["external", t("Outside Turno")],
    ["no_event", t("No event")],
  ];
  return (
    <>
      {groups.map(([group, label]) => {
        const items = catalog.filter((entry) => entry.group === group);
        if (items.length === 0) return null;
        return (
          <optgroup key={group} label={label}>
            {items.map((entry) => (
              <option key={entry.type} value={entry.type}>
                {t(triggerLabel(entry))}
              </option>
            ))}
          </optgroup>
        );
      })}
    </>
  );
}

export function TriggerFlowNode({
  data,
  selected,
}: NodeProps<Node<FlowNodeContext>>) {
  const { t } = useTranslation();
  const { boardNode, readOnly, onDataChange, liveCatalog } = data;
  const triggerType = boardNode.data.triggerType ?? "";
  const enabled = boardNode.data.enabled !== false;
  const catalogQuery = useQuery(automationTriggersQueryOptions());
  const catalog = catalogQuery.data ?? [];
  const automationsQuery = useQuery({
    ...automationsQueryOptions(),
    enabled: Boolean(boardNode.data.automationId),
  });
  const automation = automationsQuery.data?.find(
    (item) => item.id === boardNode.data.automationId,
  );
  const entry = catalog.find((item) => item.type === triggerType);
  const filters = entry?.filters ?? triggerFilterFields(triggerType);
  const Icon = triggerIcon(triggerType);
  const [renaming, setRenaming] = useState(false);
  const patch = (next: Partial<BoardNodeData>) =>
    onDataChange(boardNode.id, next);

  if (!triggerType) {
    return (
      <FlowCard
        className="items-center justify-center border-[1.5px] border-(--text-strong) border-dashed text-center"
        ctx={data}
        entry
        selected={selected}
      >
        {readOnly ? (
          <AddTriggerFace />
        ) : (
          <AddTriggerMenu
            catalog={catalog}
            iconOf={triggerIcon}
            onChoose={(type) => patch({ triggerType: type, enabled: true })}
          />
        )}
      </FlowCard>
    );
  }

  const stats = automation?.stats;
  const footer = data.lastStep
    ? t("Add the next step to start.")
    : !stats || stats.runsToday === 0
      ? t("Has not fired today.")
      : stats.lastRunAt
        ? t("Fired {{count}} times today · the last {{ago}}", {
            count: stats.runsToday,
            ago: relativeTime(stats.lastRunAt),
          })
        : t("Fired {{count}} times today", { count: stats.runsToday });

  return (
    <FlowCard ctx={data} entry selected={selected}>
      <CardHeader
        mark={<IconMark icon={<IconClock className="size-4" />} tone="info" />}
        onRenamed={(title) => {
          setRenaming(false);
          if (title !== null) patch({ title: title.trim() });
        }}
        renaming={renaming}
        subtitle={t("Starts the flow")}
        title={boardNode.data.title || t("Trigger")}
      >
        <span className="font-medium text-(--text-muted) text-xs">
          {enabled ? t("Enabled") : t("Disabled")}
        </span>
        <Switch
          aria-label={t("Flow on")}
          checked={enabled}
          className="nodrag"
          disabled={readOnly}
          onCheckedChange={(checked) => patch({ enabled: checked })}
        />
        <CardMenu ctx={data} onRename={() => setRenaming(true)} />
      </CardHeader>
      <div className="flex flex-col gap-3 border-(--border-default) border-t px-3.5 py-3">
        <SelectField
          disabled={readOnly}
          icon={<Icon className="size-[15px]" />}
          label={t("When")}
          onChange={(value) =>
            patch({ triggerType: value || null, filters: [] })
          }
          value={triggerType}
        >
          {entry ? null : <option value={triggerType}>{triggerType}</option>}
          <TriggerOptions catalog={catalog} />
        </SelectField>
        {filters.includes("fromStatus") || filters.includes("toStatus") ? (
          <div className="flex gap-2.5">
            <SelectField
              disabled={readOnly}
              label={t("From")}
              onChange={(value) =>
                patch({
                  filters: withFilter(boardNode.data, "fromStatus", value),
                })
              }
              value={filterValue(boardNode.data, "fromStatus")}
            >
              <option value="">{t("Any")}</option>
              {CARD_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {t(STATUS_NAME[status])}
                </option>
              ))}
            </SelectField>
            <SelectField
              disabled={readOnly}
              label={t("To")}
              onChange={(value) =>
                patch({
                  filters: withFilter(boardNode.data, "toStatus", value),
                })
              }
              value={filterValue(boardNode.data, "toStatus")}
            >
              <option value="">{t("Any")}</option>
              {CARD_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {t(STATUS_NAME[status])}
                </option>
              ))}
            </SelectField>
          </div>
        ) : null}
        {filters.includes("projectId") ? (
          <SelectField
            disabled
            icon={<IconLock className="size-3.5" />}
            label={t("Project")}
            onChange={() => undefined}
            value="board"
          >
            <option value="board">
              {data.projectName || t("This project")}
            </option>
          </SelectField>
        ) : null}
        {filters.includes("agentId") ? (
          <SelectField
            disabled={readOnly}
            label={t("Agent")}
            onChange={(value) =>
              patch({ filters: withFilter(boardNode.data, "agentId", value) })
            }
            value={filterValue(boardNode.data, "agentId")}
          >
            <option value="">{t("Any")}</option>
            {(liveCatalog?.agents ?? []).map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name}
              </option>
            ))}
          </SelectField>
        ) : null}
      </div>
      <CardFooter icon={<IconClock className="size-3.5" />}>
        {footer}
      </CardFooter>
    </FlowCard>
  );
}

function actionConfigString(data: BoardNodeData, key: string): string {
  const value = data.actionConfig?.[key];
  return typeof value === "string" ? value : "";
}

export function ActionFlowNode({
  data,
  selected,
}: NodeProps<Node<FlowNodeContext>>) {
  const { t, i18n } = useTranslation();
  const { boardNode, readOnly, onDataChange, liveCatalog } = data;
  const kind = (FLOW_ACTION_KINDS as readonly string[]).includes(
    boardNode.data.actionKind ?? "",
  )
    ? (boardNode.data.actionKind as FlowActionKind)
    : "refresh_page_blocks";
  const Icon = ACTION_ICON[kind];
  const [renaming, setRenaming] = useState(false);
  const setConfig = (key: string, value: string) =>
    onDataChange(boardNode.id, {
      actionConfig: { ...(boardNode.data.actionConfig ?? {}), [key]: value },
    });

  return (
    <FlowCard ctx={data} selected={selected}>
      <CardHeader
        mark={<IconMark icon={<Icon className="size-4" />} tone="success" />}
        onRenamed={(title) => {
          setRenaming(false);
          if (title !== null)
            onDataChange(boardNode.id, { title: title.trim() });
        }}
        renaming={renaming}
        subtitle={t("No-AI action")}
        title={boardNode.data.title || t(ACTION_LABEL[kind])}
      >
        <CardMenu
          canRun
          ctx={data}
          kinds={FLOW_ACTION_KINDS.map((option) => {
            const OptionIcon = ACTION_ICON[option];
            return (
              <DropdownMenuItem
                key={option}
                onClick={() =>
                  onDataChange(boardNode.id, {
                    actionKind: option,
                    actionConfig: {},
                  })
                }
              >
                <OptionIcon className="size-4" />
                <span className="flex-1">{t(ACTION_LABEL[option])}</span>
                {option === kind ? (
                  <IconCheck className="size-4 text-(--text-muted)" />
                ) : null}
              </DropdownMenuItem>
            );
          })}
          onRename={() => setRenaming(true)}
        />
      </CardHeader>
      <div className="flex flex-col gap-3 border-(--border-default) border-t px-3.5 py-3">
        {kind === "refresh_page_blocks" ? (
          <>
            <SelectField
              disabled={readOnly}
              icon={<IconFileText className="size-[15px]" />}
              label={t("Page")}
              onChange={(value) => setConfig("pageId", value)}
              value={actionConfigString(boardNode.data, "pageId")}
            >
              <option value="">{t("Choose a page")}</option>
              {(liveCatalog?.pages ?? []).map((page) => (
                <option key={page.id} value={page.id}>
                  {page.name}
                </option>
              ))}
            </SelectField>
            <p className="text-[12.5px] text-(--text-muted) leading-[18px]">
              {t(
                "Redoes numbers, chart and table. Only saves a new version if something changed.",
              )}
            </p>
          </>
        ) : null}
        {kind === "move_or_assign_task" ? (
          <>
            <SelectField
              disabled={readOnly}
              label={t("Move to")}
              onChange={(value) => setConfig("toStatus", value)}
              value={actionConfigString(boardNode.data, "toStatus")}
            >
              <option value="">{t("Keep status")}</option>
              {CARD_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {t(STATUS_NAME[status])}
                </option>
              ))}
            </SelectField>
            <p className="text-[12.5px] text-(--text-muted) leading-[18px]">
              {t("Acts on the task that started the flow.")}
            </p>
          </>
        ) : null}
        {kind === "notify_person" ? (
          <div className="flex flex-col gap-1.5">
            <label
              className="font-medium text-(--text-muted) text-xs"
              htmlFor={`${boardNode.id}-message`}
            >
              {t("Message")}
            </label>
            <textarea
              className="nodrag nopan h-[72px] resize-none rounded-lg border border-(--border-default) bg-(--bg-canvas) px-2.5 py-2 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-(--border-focus)"
              disabled={readOnly}
              id={`${boardNode.id}-message`}
              maxLength={2000}
              onChange={(e) => setConfig("message", e.target.value)}
              placeholder={t("What should the notice say?")}
              value={actionConfigString(boardNode.data, "message")}
            />
            <p className="text-[12.5px] text-(--text-muted) leading-[18px]">
              {t("The notice goes to you.")}
            </p>
          </div>
        ) : null}
        {kind === "call_webhook" ? (
          <div className="flex flex-col gap-1.5">
            <label
              className="font-medium text-(--text-muted) text-xs"
              htmlFor={`${boardNode.id}-url`}
            >
              {t("Address")}
            </label>
            <input
              className="nodrag nopan h-[34px] rounded-lg border border-(--border-default) bg-(--bg-canvas) px-2.5 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-(--border-focus)"
              disabled={readOnly}
              id={`${boardNode.id}-url`}
              inputMode="url"
              onChange={(e) => setConfig("url", e.target.value)}
              placeholder="https://"
              value={actionConfigString(boardNode.data, "url")}
            />
            <p className="text-[12.5px] text-(--text-muted) leading-[18px]">
              {t("Sends what happened to this address.")}
            </p>
          </div>
        ) : null}
      </div>
      <CardFooter icon={<IconCircleCheck className="size-3.5" />}>
        {data.runningStepId === boardNode.id
          ? t("Running this step…")
          : data.flowStats?.lastRun
            ? `${upperFirst(whenLabel(data.flowStats.lastRun.at, i18n.language))} · ${t("No AI · 0 tokens")}`
            : t("No AI · 0 tokens")}
      </CardFooter>
    </FlowCard>
  );
}

/** How many times a day one agent step may run. */
const DAY_LIMITS = [1, 3, 5, 10, 20, 50];

/** "Pedir a um agente" (Figma Quadros 10, "Nó · Agente"): the agent, its request and its last run. */
export function AgentFlowNode({
  data,
  selected,
}: NodeProps<Node<FlowNodeContext>>) {
  const { t, i18n } = useTranslation();
  const { boardNode, readOnly, onDataChange, liveCatalog, flowStats } = data;
  const agent = liveCatalog?.agents.find(
    (item) => item.id === boardNode.data.ref,
  );
  const fieldId = `${boardNode.id}-request`;
  const name = agent?.name ?? t("Agent");
  const saved = Number(boardNode.data.actionConfig?.maxRunsPerDay);
  const limit = saved > 0 ? saved : 10;
  const limits = DAY_LIMITS.includes(limit)
    ? DAY_LIMITS
    : [...DAY_LIMITS, limit].sort((a, b) => a - b);
  const last = flowStats?.lastRun;
  const running = data.runningStepId === boardNode.id;
  return (
    <FlowCard ctx={data} selected={selected}>
      <CardHeader
        mark={
          <AgentFace
            imageUrl={agent?.avatarImageUrl}
            name={name}
            seed={agent?.avatarSeed ?? boardNode.data.ref ?? "agent"}
            size={28}
            state={running ? "working" : undefined}
          />
        }
        subtitle={agent?.model ? `${t("Agent")} · ${agent.model}` : t("Agent")}
        title={name}
      >
        <CardMenu ctx={data} />
      </CardHeader>
      <div className="flex flex-col gap-[12px] border-(--border-default) border-t px-[14px] py-[12px]">
        <div className="flex flex-col gap-[6px]">
          <label
            className="font-medium text-(--text-muted) text-[12px] leading-[15px]"
            htmlFor={fieldId}
          >
            {t("Request")}
          </label>
          <textarea
            className="nodrag nopan nowheel h-[77px] resize-none rounded-[8px] border border-(--border-default) bg-(--bg-canvas) px-[10px] py-[9px] text-(--text-strong) text-[13px] leading-[19px] outline-none placeholder:text-(--text-faint) focus-visible:ring-2 focus-visible:ring-(--border-focus)"
            disabled={readOnly}
            id={fieldId}
            maxLength={4000}
            onChange={(event) =>
              onDataChange(boardNode.id, { text: event.target.value })
            }
            placeholder={t("What should the agent do at this step?")}
            value={boardNode.data.text ?? ""}
          />
        </div>
        <div className="flex gap-[10px]">
          <SelectField
            disabled={readOnly}
            label={t("Limit per day")}
            onChange={(value) =>
              onDataChange(boardNode.id, {
                actionConfig: {
                  ...(boardNode.data.actionConfig ?? {}),
                  maxRunsPerDay: Number(value),
                },
              })
            }
            value={String(limit)}
          >
            {limits.map((times) => (
              <option key={times} value={times}>
                {times === 1
                  ? t("1 time", { context: "limit" })
                  : t("{{count}} times", { count: times, context: "limit" })}
              </option>
            ))}
          </SelectField>
          <SelectField
            disabled
            label={t("For the same event")}
            onChange={() => undefined}
            value="once"
          >
            <option value="once">{t("Only once")}</option>
          </SelectField>
        </div>
        {last ? (
          <div className="flex flex-col gap-[4px] rounded-[8px] bg-(--bg-sunken) px-[10px] py-[8px]">
            <p className="flex items-center gap-[6px] font-medium text-(--text-muted) text-[12px] leading-[15px]">
              {last.status === "error" ? (
                <IconAlertTriangle className="size-[13px] shrink-0 text-(--text-danger)" />
              ) : (
                <IconCircleCheck className="size-[13px] shrink-0 text-(--text-success)" />
              )}
              <span className="min-w-0 flex-1 truncate">
                {t("Last run")} · {whenLabel(last.at, i18n.language)}
              </span>
              <button
                aria-label={t("Copy the answer")}
                className="nodrag shrink-0 rounded-[4px] outline-none hover:text-(--text-strong) focus-visible:ring-2 focus-visible:ring-(--border-focus)"
                onClick={() =>
                  void navigator.clipboard?.writeText(last.summary)
                }
                type="button"
              >
                <IconCopy className="size-[13px]" />
              </button>
            </p>
            <p
              className="line-clamp-2 min-h-9 text-(--text-default) text-[12.5px] leading-[18px]"
              title={last.summary}
            >
              {last.summary}
            </p>
          </div>
        ) : null}
      </div>
      <div className="mt-auto flex items-center gap-[6px] rounded-b-[11px] border-(--border-default) border-t bg-(--bg-surface) px-[14px] py-[10px]">
        <span className="min-w-0 flex-1 truncate text-(--text-muted) text-[12px] leading-[15px]">
          {!flowStats || flowStats.runsToday === 0
            ? t("Has not run today")
            : t("{{ai}} of {{count}} today used AI", {
                ai: flowStats.runsWithAiToday,
                count: flowStats.runsToday,
              })}
        </span>
        {readOnly ? null : (
          <button
            className="nodrag flex h-7 shrink-0 items-center gap-[6px] rounded-[8px] border border-(--border-default) bg-(--bg-canvas) px-[10px] font-medium text-(--text-strong) text-[13px] leading-4 outline-none hover:bg-(--bg-hover) focus-visible:ring-2 focus-visible:ring-(--border-focus) disabled:opacity-60"
            disabled={running || !boardNode.data.text?.trim()}
            onClick={() => data.onRunStep?.(boardNode.id)}
            type="button"
          >
            {running ? (
              <IconLoader2 className="size-[15px] animate-spin motion-reduce:animate-none" />
            ) : (
              <IconPlayerPlay className="size-[15px]" />
            )}
            {t("Run step")}
          </button>
        )}
      </div>
    </FlowCard>
  );
}

const upperFirst = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);
