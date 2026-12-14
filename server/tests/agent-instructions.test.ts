import { expect, test } from "bun:test";
import { registeredAgentFromRow } from "../src/copilot";
import { instructionsOf } from "../src/agents/profile-store";
import { MAX_INSTRUCTIONS, parseAgentInput } from "../src/agents/routes";

/**
 * Instructions for every Bot (#232, decision 1).
 *
 * Until the OpenBot importer, only the personal starter had a working text of its own, capped at
 * 1000 characters. An imported AGENTS.md is up to ~12k, and it must reach the model AFTER the
 * prompt the Bot already runs on — never instead of it — because that prompt carries the product's
 * rules for tools, approvals and how to work.
 */

const form = {
  name: "Ana",
  title: "Analista",
  roleDescription: "Prepara relatórios semanais.",
  visibility: "private" as const,
};

test("20.000 characters are accepted, one more is refused with the sentence a person reads", () => {
  const accepted = parseAgentInput({
    ...form,
    instructions: "x".repeat(MAX_INSTRUCTIONS),
  });
  expect(accepted.ok).toBe(true);
  if (accepted.ok)
    expect(accepted.value.instructions).toHaveLength(MAX_INSTRUCTIONS);

  const refused = parseAgentInput({
    ...form,
    instructions: "x".repeat(MAX_INSTRUCTIONS + 1),
  });
  expect(refused.ok).toBe(false);
  if (!refused.ok)
    expect(refused.error).toBe(
      "Instructions must be text between 1 and 20000 characters.",
    );
});

test("a built-in Bot is given its own text after the base prompt", () => {
  const bot = registeredAgentFromRow({
    id: "ana",
    name: "Ana",
    title: "Analista",
    roleDescription: "Prepara relatórios semanais.",
    type: "built_in",
    configuration: {
      systemPrompt: "BASE: regras do produto.",
      instructions: "Sempre cite a fonte.",
    },
  });
  if (bot?.type !== "built_in") throw new Error("not built in");
  expect(bot.systemPrompt).toBe(
    "BASE: regras do produto.\n\nSempre cite a fonte.",
  );
});

test("a built-in Bot with no text of its own keeps exactly its base prompt", () => {
  const bot = registeredAgentFromRow({
    id: "ana",
    name: "Ana",
    title: "Analista",
    roleDescription: "Prepara relatórios semanais.",
    type: "built_in",
    configuration: { systemPrompt: "BASE" },
  });
  if (bot?.type !== "built_in") throw new Error("not built in");
  expect(bot.systemPrompt).toBe("BASE");
});

test("a remote Bot's standing role carries its text after the role, not before it", () => {
  const bot = registeredAgentFromRow({
    id: "ana",
    name: "Ana",
    title: "Analista",
    roleDescription: "Prepara relatórios semanais.",
    type: "remote_ag_ui",
    configuration: {
      endpoint: "https://agents.example/agui",
      instructions: "Sempre cite a fonte.",
    },
  });
  if (bot?.type !== "remote_ag_ui") throw new Error("not remote");
  const content = String(bot.standingMessage.content);
  expect(content).toContain("Sempre cite a fonte.");
  expect(content.indexOf("Prepara relatórios semanais")).toBeGreaterThan(-1);
  expect(content.indexOf("Prepara relatórios semanais")).toBeLessThan(
    content.indexOf("Sempre cite a fonte."),
  );
});

test("the profile reads the new key, and an old starter keeps its legacy place", () => {
  expect(
    instructionsOf({
      type: "built_in",
      configuration: { systemPrompt: "BASE", instructions: "NOVO" },
    }),
  ).toBe("NOVO");
  // Written before every Bot had the key: the starter's text is still its prompt.
  expect(
    instructionsOf({
      type: "built_in",
      configuration: { personalStarter: true, systemPrompt: "ANTIGO" },
    }),
  ).toBe("ANTIGO");
  expect(
    instructionsOf({
      type: "built_in",
      configuration: { systemPrompt: "BASE" },
    }),
  ).toBeNull();
});
