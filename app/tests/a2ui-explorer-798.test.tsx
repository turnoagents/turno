import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EXPLORER_EXAMPLES } from "@openbot/shared/interactive-chat";
import { A2UIExplorer } from "@/lib/copilot/a2ui-explorer";

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

const askButton = /ask the agent|perguntar ao agente/i;

test("without an agent the Explorer does not draw a button that does nothing", () => {
  const { queryByRole } = render(
    <A2UIExplorer {...EXPLORER_EXAMPLES.compoundInterest} />,
  );
  expect(queryByRole("button", { name: askButton })).toBeNull();
});

test("with an agent the Explorer sends the current values as one visible request", async () => {
  const asked: { message: string | null } = { message: null };
  const { getByRole, getAllByText } = render(
    <A2UIExplorer
      {...EXPLORER_EXAMPLES.compoundInterest}
      onAskAgent={({ message }) => {
        asked.message = message;
      }}
      surfaceId="explorer-test"
    />,
  );
  expect(getAllByText(/R\$/).length).toBeGreaterThan(0);
  await userEvent.click(getByRole("button", { name: askButton }));
  expect(asked.message).not.toBeNull();
  expect(String(asked.message)).toContain("Initial capital");
  expect(String(asked.message)).toContain("Final amount");
});
