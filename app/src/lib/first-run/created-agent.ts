import type { ColorId } from "@/components/agents/bot-face-art";
import { parseChosenTurnoSeed } from "@/components/agents/bot-face-seed";
import type { CreatedAgent } from "@/components/first-run/agent-step";
import { type Area, type AreaId, areas } from "@/lib/first-run/areas";

/** The area an agent's stored `title` names, if it names one. */
function areaOf(title: string): Area | null {
  const label = title.trim();
  if (!label) return null;
  return areas().find((item) => item.label === label) ?? null;
}

/**
 * The agent a first run created, read back from what the server kept.
 *
 * FIRST RUN SURVIVES A RELOAD. The wizard knows the agent it made only in the screen's own state, so
 * closing the app on "Ready" came back to the area question with the agent already created: the same
 * person could make a second one, and the first request written for them was lost. The server keeps
 * the step; the agent itself is in the roster, and its stored name, title (`area.label`), face seed
 * and instructions are enough to draw the same "Ready" screen again.
 *
 * Answers null when what the server has is not a first-run agent: no title naming an area, or no
 * face seed to draw. The wizard then falls back to the area question, which is the truth — this
 * deployment has no agent it can claim is the one from here.
 */
export function createdAgentFrom(agent: {
  id: string;
  name: string;
  title?: string | null;
  avatarSeed?: string | null;
}): CreatedAgent | null {
  const area = areaOf(agent.title ?? "");
  if (!area) return null;
  const face = parseChosenTurnoSeed(agent.avatarSeed);
  if (!face) return null;
  /*
   * The look is the expression the person picked, and the seed already carries it. `GAZE_EXPRESSIONS`
   * is calm, curious, focus; a face outside that set was not made by this flow, and the first look
   * (straight ahead) is the honest answer rather than a guess.
   */
  const look = GAZE_INDEX[face.expression] ?? 0;
  return {
    id: agent.id,
    name: agent.name,
    color: face.color as ColorId,
    look,
    seed: agent.avatarSeed ?? "",
    draft: area.draft,
    area: area.id as AreaId,
  };
}

/** Which of the three first-run looks an expression is, for drawing the seed back into the wizard. */
const GAZE_INDEX: Partial<Record<string, 0 | 1 | 2>> = {
  calm: 0,
  curious: 1,
  focus: 2,
};
