import { expect, test } from "bun:test";
import {
  routineConnectPrompt,
  routineFailureSummary,
} from "@/lib/routines/failure-text";

const REFUSAL =
  '[connect-app]{"serverId":"github","title":"GitHub","reason":"reconnect"} The GitHub connection needs to be made again.';

/** #697 r2: a plugin refusal is a sentence and an action, never the raw marker and JSON. */
test("a connect-app refusal is a sentence in pt and en, with the prompt for the action", () => {
  const prompt = routineConnectPrompt(REFUSAL);
  expect(prompt).toMatchObject({ serverId: "github", title: "GitHub" });
  const pt = routineFailureSummary(REFUSAL, "pt-BR");
  const en = routineFailureSummary(REFUSAL, "en");
  expect(pt).toBe(
    "O GitHub precisa ser conectado de novo para esta rotina rodar.",
  );
  expect(en).toBe(
    "GitHub needs to be connected again before this routine can run.",
  );
  expect(pt).not.toContain("[connect-app]");
  expect(pt).not.toContain("{");
  expect(routineConnectPrompt("It worked.")).toBeNull();
});
