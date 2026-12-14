import "@xyflow/react/dist/style.css";
import {
  IconBolt,
  IconClock,
  IconPlayerPlay,
  IconRobot,
} from "@tabler/icons-react";
import {
  Background,
  BackgroundVariant,
  Controls,
  type Edge,
  Handle,
  type Node,
  type NodeProps,
  Position,
  ReactFlow,
  ReactFlowProvider,
} from "@xyflow/react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import type { AgentProfile } from "@/lib/agents/queries";
import { routineName } from "@/lib/routines/list";
import type { RoutineRecord } from "@/lib/routines/queries";

type TriggerNodeData = {
  routine: RoutineRecord;
  onRunNow: (routineId: string) => void;
  running: boolean;
};

type AgentStepNodeData = {
  routine: RoutineRecord;
  bot?: AgentProfile;
  onRunNow: (routineId: string) => void;
  onOpenRoutine: (routineId: string) => void;
  running: boolean;
};

function TriggerFlowNode({ data }: NodeProps<Node<TriggerNodeData>>) {
  const { t } = useTranslation();
  const { routine, onRunNow, running } = data;
  const nextRun = routine.nextRunAt
    ? new Date(routine.nextRunAt).toLocaleString()
    : t("Paused");

  return (
    <div className="w-[300px] rounded-xl border border-border bg-card p-3.5 text-card-foreground shadow-sm">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-medium text-sm">
          <span className="grid size-6 place-items-center rounded-md bg-emerald-500/15 text-emerald-500">
            <IconBolt className="size-3.5" />
          </span>
          <span>{t("Trigger")}</span>
        </div>
        <span className="rounded-full border border-border bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
          {routine.enabled
            ? t("Active", { context: "routines" })
            : t("Paused", { context: "routines" })}
        </span>
      </div>

      <div className="mt-3 space-y-2 text-xs">
        <div className="rounded-lg border border-border bg-background/70 px-2.5 py-2">
          <div className="flex items-center gap-1.5 text-muted-foreground">
            <IconClock className="size-3.5" />
            <span>{t("Schedule")}</span>
          </div>
          <p className="mt-1 font-mono text-foreground">{routine.cron}</p>
        </div>
        <div className="flex items-center justify-between text-muted-foreground">
          <span>{t("Next run")}</span>
          <span className="font-medium text-foreground">{nextRun}</span>
        </div>
      </div>

      <div className="mt-3 flex justify-end">
        <Button
          disabled={running}
          onClick={() => onRunNow(routine.id)}
          size="sm"
          type="button"
          variant="outline"
        >
          <IconPlayerPlay className="size-3.5" />
          {t("Run now")}
        </Button>
      </div>
      <Handle
        className="size-2.5! bg-emerald-500!"
        position={Position.Right}
        type="source"
      />
    </div>
  );
}

function AgentStepFlowNode({ data }: NodeProps<Node<AgentStepNodeData>>) {
  const { t } = useTranslation();
  const { routine, bot, onRunNow, onOpenRoutine, running } = data;
  const lastRunStatus = routine.lastRun?.status ?? null;
  const lastRunLabel =
    lastRunStatus === "succeeded"
      ? t("Succeeded")
      : lastRunStatus === "failed"
        ? t("Failed")
        : routine.lastRun
          ? t("Running…")
          : t("No runs yet");

  return (
    <div className="w-[340px] rounded-xl border border-border bg-card p-3.5 text-card-foreground shadow-sm">
      <Handle
        className="size-2.5! bg-muted-foreground!"
        position={Position.Left}
        type="target"
      />
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-medium text-sm">
          <span className="grid size-6 place-items-center rounded-md bg-sky-500/15 text-sky-500">
            <IconRobot className="size-3.5" />
          </span>
          <span className="truncate">{routineName(routine)}</span>
        </div>
        <Button
          onClick={() => onOpenRoutine(routine.id)}
          size="sm"
          type="button"
          variant="ghost"
        >
          {t("Edit")}
        </Button>
      </div>

      <div className="mt-2.5 rounded-lg border border-border bg-background/70 p-2.5 text-xs">
        <p className="line-clamp-3 whitespace-pre-wrap text-foreground">
          {routine.instruction}
        </p>
      </div>

      <div className="mt-2.5 flex items-center justify-between gap-2 text-xs">
        <span className="truncate rounded-full border border-border bg-muted px-2 py-0.5 text-muted-foreground">
          {bot?.name ?? routine.agentId}
        </span>
        <span className="text-muted-foreground">
          {t("Result")}:{" "}
          <strong className="text-foreground">{lastRunLabel}</strong>
        </span>
      </div>

      <div className="mt-3 flex justify-end">
        <Button
          disabled={running}
          onClick={() => onRunNow(routine.id)}
          size="sm"
          type="button"
          variant="outline"
        >
          <IconPlayerPlay className="size-3.5" />
          {t("Run step")}
        </Button>
      </div>
    </div>
  );
}

const ROUTINE_FLOW_NODE_TYPES = {
  trigger: TriggerFlowNode,
  agentStep: AgentStepFlowNode,
};

/**
 * Phase 2 Routines Flow View (#789): renders each routine as Trigger -> Agent -> Result
 * using React Flow, strictly reflecting fields supported by `server/src/routines/*`.
 */
export function RoutineFlowView({
  routines,
  bots,
  onRunNow,
  onOpenRoutine,
  runningRoutineId,
}: {
  routines: readonly RoutineRecord[];
  bots: ReadonlyMap<string, AgentProfile>;
  onRunNow: (routineId: string) => void;
  onOpenRoutine: (routineId: string) => void;
  runningRoutineId?: string | null;
}) {
  const { t } = useTranslation();

  const { nodes, edges } = useMemo(() => {
    const flowNodes: Node[] = [];
    const flowEdges: Edge[] = [];
    const rowHeight = 260;

    routines.forEach((routine, index) => {
      const y = 40 + index * rowHeight;
      const triggerId = `trigger:${routine.id}`;
      const agentId = `agent:${routine.id}`;
      const running = runningRoutineId === routine.id;

      flowNodes.push({
        id: triggerId,
        type: "trigger",
        position: { x: 40, y },
        data: {
          routine,
          onRunNow,
          running,
        } satisfies TriggerNodeData,
      });

      flowNodes.push({
        id: agentId,
        type: "agentStep",
        position: { x: 430, y },
        data: {
          routine,
          bot: bots.get(routine.agentId),
          onRunNow,
          onOpenRoutine,
          running,
        } satisfies AgentStepNodeData,
      });

      flowEdges.push({
        id: `edge:${routine.id}`,
        source: triggerId,
        target: agentId,
        animated: running,
        style: { strokeWidth: 1.75 },
      });
    });

    return { nodes: flowNodes, edges: flowEdges };
  }, [bots, onOpenRoutine, onRunNow, routines, runningRoutineId]);

  if (routines.length === 0) {
    return (
      <div className="flex min-h-[320px] items-center justify-center text-muted-foreground text-sm">
        {t("No routines match these filters.")}
      </div>
    );
  }

  return (
    <div
      className="mt-2 h-[62vh] min-h-[420px] w-full overflow-hidden rounded-xl border border-border bg-background"
      data-testid="routines-flow-view"
    >
      <ReactFlowProvider>
        <ReactFlow
          edges={edges}
          fitView
          nodes={nodes}
          nodesConnectable={false}
          nodeTypes={ROUTINE_FLOW_NODE_TYPES}
          proOptions={{ hideAttribution: true }}
        >
          <Background gap={20} size={1} variant={BackgroundVariant.Dots} />
          <Controls />
        </ReactFlow>
      </ReactFlowProvider>
    </div>
  );
}
