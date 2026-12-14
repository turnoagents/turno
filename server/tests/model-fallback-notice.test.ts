import { describe, expect, test } from "bun:test";
import { noRunnableModelNotice } from "@openbot/shared/model-fallback";

/*
 * The sentence a run shows when no connected account serves a model (#188/#553). The names in it
 * are the ones the app's sidebar draws today; a settings path that does not exist sends the person
 * looking for a screen that is not there.
 */
describe("the no-runnable-model notice names today's settings screens", () => {
  test("pt-BR says Configurações › Contas de IA", () => {
    const notice = noRunnableModelNotice("pt-BR");
    expect(notice).toContain("Configurações › Contas de IA");
    expect(notice).not.toContain("Ajustes › IA");
  });

  test("en says Settings › AI accounts", () => {
    const notice = noRunnableModelNotice("en");
    expect(notice).toContain("Settings › AI accounts");
    expect(notice).not.toContain("Settings › AI.");
  });
});
