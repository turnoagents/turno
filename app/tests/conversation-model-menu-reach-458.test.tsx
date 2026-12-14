/**
 * #458 (v2), point 2: the picker says what the pick will actually do.
 *
 * THE SENTENCE IS A PROMISE. "Escolher um muda o modelo deste agente" was shown only for a Claude
 * plan, and people on any provider read it as the Bot's own model — while the pick only reached the
 * conversation. Now the sentence follows the fact: the Bot's model when the person may edit the Bot,
 * this conversation's alone when the server would refuse the PATCH.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ModelCatalogue } from "@/lib/models/queries";
import { settleReactWork } from "./settle-react-work";

mock.module("@/lib/marks", () => ({ markFor: () => null }));
const { ConversationModelMenu } = await import(
  "@/components/channels/conversation-model-menu"
);

const catalogue: ModelCatalogue = {
  provider: "openai",
  source: "openai",
  exposure: "all",
  default: "gpt-5",
  choosable: true,
  usable: true,
  account: "team@example.com",
  models: [
    { id: "gpt-6", label: "GPT-6", vendor: "openai", efforts: ["low", "high"] },
    { id: "gpt-5", label: "GPT-5", vendor: "openai" },
  ],
};

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

async function open(canEditAgent?: boolean) {
  const view = render(
    <ConversationModelMenu
      catalogue={catalogue}
      onChange={mock(() => {})}
      value={{ model: "gpt-5", effort: null }}
      {...(canEditAgent === undefined ? {} : { canEditAgent })}
    />,
  );
  await userEvent
    .setup({ document })
    .click(view.getByRole("button", { name: /AI model|Modelo de IA/ }));
  return view.findByRole("dialog");
}

describe("the picker's sentence (#458)", () => {
  test("a person who may edit the Bot is told the pick is the Bot's model", async () => {
    const dialog = await open(true);
    expect(
      within(dialog).getByText("Picking one changes the model of this agent."),
    ).toBeTruthy();
    expect(
      within(dialog).queryByText(
        "Picking one changes the model of this conversation.",
      ),
    ).toBeNull();
  });

  test("a person who may not is told it is this conversation's, with no promise of more", async () => {
    const dialog = await open(false);
    expect(
      within(dialog).getByText(
        "Picking one changes the model of this conversation.",
      ),
    ).toBeTruthy();
    expect(
      within(dialog).queryByText(
        "Picking one changes the model of this agent.",
      ),
    ).toBeNull();
  });
});
