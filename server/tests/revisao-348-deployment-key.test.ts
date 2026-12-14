/**
 * #348 adversarial review — the deployment-key model is a string, so the guard is a no-op.
 *
 * `builtInAgentConfiguration` returns `model: "openai/gpt-6-luna"` (a name) whenever the run uses
 * the deployment's own OpenAI-compatible key: no plan, no account route, no Anthropic installation
 * model. `withRunBudget` returns a name untouched by design, so the per-run ceiling is never
 * checked between steps on that path — the most common self-hosted configuration.
 *
 * The app flow reproduced it: with a US$ 0.003 per-run limit saved in Admin > Uso, a run on the
 * deployment OpenAI key made both model calls and finished normally.
 *
 * Severity: P1 — the feature does not enforce anything on the default deployment-key path.
 */
import { expect, test } from "bun:test";
import { builtInAgentConfiguration } from "../src/copilot";

test("o modelo do caminho de chave da instalação precisa ser embrulhável pelo teto", () => {
  const configuration = builtInAgentConfiguration(
    {
      id: "review-bot",
      name: "Review Bot",
      type: "built_in",
      systemPrompt: "Be helpful.",
    },
    { provider: "openai", defaultModel: "gpt-6-luna" },
    "deployment-key",
    [],
  ) as { model?: unknown };

  // Resolved to an object, so the per-run guard can wrap it; a name could not be checked.
  expect(typeof configuration.model).not.toBe("string");
});
