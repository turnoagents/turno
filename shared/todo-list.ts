/**
 * Shared checklist / step parser for agent runs (#787, reused by Collaborative Boards Q1).
 *
 * Parses Markdown task-list lines (`- [ ]`, `- [/]`, `- [x]`, `- [!]`) into structured steps
 * that can be streamed over WebSocket (`agent.step`) to the board or conversation UI.
 */

export type AgentStepStatus =
  | "pending"
  | "in_progress"
  | "done"
  | "failed"
  | "stopped";

export type AgentStep = {
  id: string;
  label: string;
  status: AgentStepStatus;
  detail?: string;
};

const CHECKBOX_LINE = /^\s*(?:[-*+]|\d+\.)\s+\[([ xX/~!])\]\s+(.+?)\s*$/;

function markerToStatus(marker: string): AgentStepStatus {
  switch (marker) {
    case "x":
    case "X":
      return "done";
    case "/":
    case "~":
      return "in_progress";
    case "!":
      return "failed";
    default:
      return "pending";
  }
}

export function parseTodoListSteps(text: string): AgentStep[] {
  const steps: AgentStep[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  for (const line of lines) {
    const match = line.match(CHECKBOX_LINE);
    if (!match) continue;
    const marker = match[1] ?? " ";
    const label = (match[2] ?? "").trim();
    if (!label) continue;
    steps.push({
      id: `step_${steps.length + 1}`,
      label,
      status: markerToStatus(marker),
    });
  }
  return steps;
}
