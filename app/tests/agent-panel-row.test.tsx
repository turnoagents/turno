import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { AgentPanelRow } from "@/components/agents/agent-profile";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

/**
 * The Agent panel's rows put a label and its answer on one line (#209). The answer used to take
 * every pixel it asked for, which pushed "Instruções" out of the row at a phone's width and left
 * its text over the "Knows" block.
 */
test("the label keeps half the row and a long answer is the one that truncates", () => {
  const value = "Acompanha contas e prepara cobranças para revisão.";
  const view = render(
    <AgentPanelRow
      agentId="financeiro"
      label="Instruções"
      onOpen={() => {}}
      panel="setup"
      value={value}
    />,
  );
  const label = view.getByText("Instruções");
  const answer = view.getByText(value);
  expect(label.textContent).toBe("Instruções");
  expect(label.parentElement?.className).toContain("flex-1");
  expect(answer.className).toContain("truncate");
  expect(answer.parentElement?.className).toContain("max-w-[50%]");
  expect(answer.parentElement?.className).toContain("shrink-0");
});
