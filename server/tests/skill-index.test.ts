import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { HttpAgent, type Message, type RunAgentInput } from "@ag-ui/client";
import { LLMock } from "@copilotkit/aimock";
import { of } from "rxjs";
import {
  buildAgents,
  type RegisteredAgent,
  type RuntimeModel,
  type ToolSelection,
} from "../src/copilot";
import type { SkillRecord } from "../src/plugins/plugin-store/model";
import type { SelectableSkill } from "../src/plugins/selection";
import {
  SKILL_INDEX_DESCRIPTION_LIMIT,
  SKILL_INDEX_TOKEN_BUDGET,
  skillIndexGuidance,
} from "../src/plugins/skill-index";
import { skillReadTools } from "../src/plugins/skill-read-tools";

const model: RuntimeModel = { provider: "openai", defaultModel: "gpt-5.5" };

const CAPTURES: SkillRecord = {
  id: "skill-captures",
  slug: "revisao-capturas",
  ownerUserId: "owner",
  ownerName: null,
  title: "Revisão de capturas",
  summary:
    "Revisa capturas de tela e aponta ajustes de interface antes de publicar a entrega.",
  instructions:
    "SKILL.md-BODY-MARKER: compare each screenshot with the previous one, list every spacing change, and never approve a screen you have not seen.",
  readable: true,
  status: "active",
  origin: "yours",
  installedBy: null,
  tools: [],
};

const NOT_HELD = {
  slug: "planilha-fiscal",
  title: "Planilha fiscal",
  summary: "Calcula impostos de uma planilha.",
};

const selectionWith = (skills: SelectableSkill[]): ToolSelection => ({
  loadSkills: async () => skills,
  choose: async () => null,
});

/** The body of a section, or "" when the prompt has none. */
function sectionOf(prompt: string, tag: string): string {
  return (
    prompt.match(new RegExp(`<${tag}>\\n([\\s\\S]*?)\\n</${tag}>`))?.[1] ?? ""
  );
}

describe("the skills index", () => {
  test("a Bot with no skills is told nothing", () => {
    expect(skillIndexGuidance([])).toBeUndefined();
  });

  test("one line per skill carries the slug, the name and the description", () => {
    const index = skillIndexGuidance([CAPTURES]);
    expect(index).toContain("`revisao-capturas`");
    expect(index).toContain("Revisão de capturas");
    expect(index).toContain("Revisa capturas de tela");
    expect(index).toContain("skills_read");
  });

  test("only the skills the Bot holds are listed", () => {
    const index = skillIndexGuidance([CAPTURES]);
    expect(index).not.toContain(NOT_HELD.slug);
    expect(index).not.toContain(NOT_HELD.title);
  });

  test("the order is by slug, whatever order the store returned", () => {
    const skills = [NOT_HELD, CAPTURES].reverse();
    const shuffled = [CAPTURES, NOT_HELD];
    expect(skillIndexGuidance(skills)).toBe(skillIndexGuidance(shuffled));
    expect(
      skillIndexGuidance(shuffled)?.indexOf("planilha-fiscal"),
    ).toBeLessThan(
      skillIndexGuidance(shuffled)?.indexOf("revisao-capturas") ?? 0,
    );
  });

  test("a long description is cut at the limit and says so", () => {
    const long = {
      slug: "longa",
      title: "Longa",
      summary: "x".repeat(SKILL_INDEX_DESCRIPTION_LIMIT + 80),
    };
    const index = skillIndexGuidance([long]) ?? "";
    const row = index.split("\n").find((line) => line.startsWith("- `longa`"));
    expect(row).toBeDefined();
    const description = row?.split(": ").slice(1).join(": ") ?? "";
    expect(description.length).toBe(SKILL_INDEX_DESCRIPTION_LIMIT);
    expect(description.endsWith("…")).toBe(true);
  });

  test("the block never passes the token ceiling", () => {
    const many = Array.from({ length: 200 }, (_, index) => ({
      slug: `skill-${String(index).padStart(3, "0")}`,
      title: `Skill ${index}`,
      summary:
        "uma descrição longa o bastante para ocupar espaço no índice. ".repeat(
          6,
        ),
    }));
    const index = skillIndexGuidance(many) ?? "";
    expect(Math.ceil(index.length / 4)).toBeLessThanOrEqual(
      SKILL_INDEX_TOKEN_BUDGET,
    );
    expect(index).toContain("skills_list");
  });
});

/*
 * The behaviour the person sees: a request whose words match a skill's description, with the name
 * never mentioned, makes the Bot read the skill before it answers. The model is a script that
 * follows the one rule the prompt gives it — if the index matches and the skill has not been read,
 * call `skills_read` — so this fails if the index never reaches the prompt or the tool is not held.
 */
describe("a matching description makes the Bot read the skill", () => {
  const llm = new LLMock();
  const originalBase = process.env.OPENAI_BASE_URL;
  const store = {
    async listSkills() {
      return [CAPTURES];
    },
  };

  beforeAll(async () => {
    process.env.OPENAI_BASE_URL = await llm.start();
  });

  afterAll(async () => {
    if (originalBase === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = originalBase;
    await llm.stop();
  });

  afterEach(() => {
    llm.clearFixtures();
  });

  test("'revise estas capturas' reads CAPTURES without the person naming it", async () => {
    llm.onMessage(/.*/, (request) => {
      const history = JSON.stringify(request.messages);
      if (history.includes("SKILL.md-BODY-MARKER")) {
        return { content: "Revisei as capturas e listei os ajustes." };
      }
      /*
       * The script only reads a skill when the prompt shows one whose description matches the
       * request. Without the index it answers from what it knows, which is what makes this test
       * fail if the block never reaches the model.
       */
      const indexMatches =
        history.includes("`revisao-capturas`") &&
        history.includes("Revisa capturas de tela");
      if (!indexMatches)
        return { content: "Não encontrei uma skill para isso." };
      return {
        toolCalls: [
          {
            name: "skills_read",
            arguments: JSON.stringify({ slug: CAPTURES.slug }),
          },
        ],
      };
    });

    const bot: RegisteredAgent = {
      id: "reviewer",
      name: "Reviewer",
      type: "built_in",
      systemPrompt: "Review what the person sends.",
    };
    const agents = await buildAgents({
      agents: [bot],
      model,
      apiKey: "synthetic-key",
      loadTools: async () => [],
      selection: {
        ...selectionWith([CAPTURES]),
        // The production wiring: the reader arrives only because the Bot holds a skill.
        loadSkillTools: async () => skillReadTools({ store, actorId: "owner" }),
      },
    });
    const agent = agents[bot.id]?.clone();
    if (!agent) throw new Error("Bot missing");
    agent.setMessages([
      { id: "ask", role: "user", content: "revise estas capturas" },
    ]);
    await agent.runAgent();

    const requests = llm.getRequests();
    const firstPrompt = JSON.stringify(requests[0]?.body.messages);
    expect(firstPrompt).toContain("<skills_index>");
    expect(firstPrompt).toContain("`revisao-capturas`");
    expect(firstPrompt).toContain("Revisa capturas de tela");
    expect(firstPrompt).toContain("skills_read");
    // The person did not name the skill, so the trigger came from its description alone.
    expect(firstPrompt.toLowerCase()).toContain("revise estas capturas");
    expect(
      requests.some((request) =>
        JSON.stringify(request.body.messages).includes("SKILL.md-BODY-MARKER"),
      ),
    ).toBe(true);
    expect(agent.messages.at(-1)?.content).toContain(
      "Revisei as capturas e listei os ajustes.",
    );
  });
});

/*
 * A Hermes Bot is reached over AG-UI, so its prompt is the standing role the endpoint is sent.
 * The same index has to be there: the endpoint reads that message as this deployment's instructions
 * and reaches the skills through the Platform MCP door.
 */
describe("a remote Bot gets the index in its standing role", () => {
  const bot: RegisteredAgent = {
    id: "remote-reviewer",
    name: "Remote Reviewer",
    type: "remote_ag_ui",
    endpoint: "http://reviewer.test:4206",
    headers: { "x-openbot-agent-token": "managed-token" },
    standingMessage: {
      id: "standing-role:remote-reviewer",
      role: "system",
      content: "You are Remote Reviewer, Quality. Powered by Hermes.",
    },
  };

  async function standingRoleFor(skills: (typeof CAPTURES)[]): Promise<string> {
    const seen: RunAgentInput[] = [];
    const run = spyOn(HttpAgent.prototype, "run").mockImplementation(
      (input) => {
        seen.push(input);
        return of(
          { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
          {
            type: "RUN_FINISHED",
            threadId: input.threadId,
            runId: input.runId,
          },
        ) as never;
      },
    );
    try {
      const agents = await buildAgents({
        agents: [bot],
        model,
        apiKey: "synthetic-key",
        loadTools: async () => [],
        selection: selectionWith(skills),
      });
      const agent = agents[bot.id]?.clone();
      if (!agent) throw new Error("Bot missing");
      const said: Message = {
        id: "ask",
        role: "user",
        content: "revise estas capturas",
      };
      agent.setMessages([said]);
      await agent.runAgent();
      return (
        seen
          .at(-1)
          ?.messages.find((message) => message.id === bot.standingMessage.id)
          ?.content?.toString() ?? ""
      );
    } finally {
      run.mockRestore();
    }
  }

  test("the index is in the standing role with the reading instruction", async () => {
    const role = await standingRoleFor([CAPTURES]);
    expect(sectionOf(role, "skills_index")).toContain("`revisao-capturas`");
    expect(sectionOf(role, "skills_index")).toContain(
      "Revisa capturas de tela",
    );
    expect(sectionOf(role, "skills_index")).toContain("skills_read");
  });

  test("a Bot with no skills has no section at all", async () => {
    const role = await standingRoleFor([]);
    expect(role).not.toContain("<skills_index>");
  });
});
