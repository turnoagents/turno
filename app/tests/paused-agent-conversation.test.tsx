import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, within } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import i18n from "@/i18n";
import { proxyRefusal } from "@/lib/copilot/provider-refusal";

/**
 * #377, D19c — a paused Bot refused a message, and only ONE place says so.
 *
 * The CEO saw the strip above the conversation and the line under the message carrying the same
 * sentence in 390 pt. The strip keeps the state and the Resume button, because that is where the
 * action belongs and it lifts the pause for the whole conversation; the message gets only the quiet
 * mark that says why it is not part of the answer.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

function transcript(props: { code?: string; stopped?: string }) {
  return render(
    <ChatTranscript
      messages={[]}
      stopped={
        props.stopped ?? "This agent is paused. Resume it to keep talking."
      }
      stoppedCode={props.code}
      threadId="thread-1"
    />,
  );
}

test('the message that did not go carries only "Not sent: agent paused"', async () => {
  const view = transcript({ code: "agent_paused" });
  const mark = await view.findByTestId("transcript-stopped");

  expect(mark.textContent).toBe("Not sent: agent paused");
  // The strip's sentence is NOT here: the pause is said once, where the button is.
  expect(mark.textContent).not.toContain("Resume?");
  // A note, not an alarm: it does not interrupt a screen reader's reading of the log.
  expect(mark.getAttribute("role")).toBe("status");
});

test("the mark offers no second Resume, so the only one on screen is the strip's", async () => {
  const view = transcript({ code: "agent_paused" });
  await view.findByTestId("transcript-stopped");
  expect(view.queryByRole("button", { name: "Resume" })).toBeNull();
});

test("the server's body never reaches the page", async () => {
  const view = transcript({ code: "agent_paused" });
  const mark = await view.findByTestId("transcript-stopped");
  expect(mark.textContent).not.toContain("{");
});

test("without the code, a failure keeps its sentence unchanged", async () => {
  const view = transcript({ stopped: "The agent stopped without saying why." });
  const line = await view.findByTestId("transcript-stopped");
  // The sentence is the alert; what can be pressed beside it is not part of what was said.
  expect(within(line).getByRole("alert").textContent).toBe(
    "The agent stopped without saying why.",
  );
  expect(view.queryByText("Not sent: agent paused")).toBeNull();
});

/*
 * A PAUSED BOT AND A SPENDING REFUSAL ARE NOT A TURN THAT ENDED BADLY (#2716). The first is a note
 * on a message that never went, and the second is the Aviso; neither is the notice the person asked
 * to be able to put away, and neither gains a control it does not need.
 */
test.each(["agent_paused", "spending_limit_reached"])(
  "a %s notice offers nothing to dismiss",
  async (code) => {
    const view = transcript({ code });
    const line = await view.findByTestId("transcript-stopped");
    expect(
      within(line).queryByRole("button", {
        name: i18n.t("Dismiss this notice"),
      }),
    ).toBeNull();
  },
);

test("the server's 409 is read as the paused code, not shown as JSON", () => {
  const refused = proxyRefusal(
    new Error(
      'REST run request failed: 409 {"error":"agent_paused","code":"agent_paused","message":"This agent is paused. Resume it to keep talking."}',
    ),
  );
  expect(refused?.code).toBe("agent_paused");
  expect(refused?.message).toBe("Agent paused. Resume?");
});

test("both sentences are translated", async () => {
  await i18n.changeLanguage("pt-BR");
  try {
    expect(i18n.t("Not sent: agent paused")).toBe(
      "Não enviada: agente em pausa",
    );
    expect(i18n.t("Agent paused. Resume?")).toBe("Agente em pausa. Retomar?");
  } finally {
    await i18n.changeLanguage("en");
  }
});
