import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import {
  AgentHandoffMarker,
  handoffVerb,
} from "@/components/channels/agent-handoff-marker";
import i18n from "@/i18n";
import { noteTimelineStart, recordTurnLive } from "@/lib/activity/timeline";

const AT = new Date(2026, 10, 17, 21, 29).getTime();

beforeAll(async () => {
  GlobalRegistrator.register();
  await i18n.changeLanguage("pt-BR");
});

afterAll(async () => {
  cleanup();
  await i18n.changeLanguage("en");
  GlobalRegistrator.unregister();
});

test("expecting an answer is a message; no expectation is an update", () => {
  expect(handoffVerb("uma lista")).toBe("message");
  expect(handoffVerb(undefined)).toBe("informed");
  expect(handoffVerb("  ")).toBe("informed");
});

test("the marker says the verb, the agent and the hour, and the arrow opens the text", () => {
  const view = render(
    <AgentHandoffMarker at={AT} name="Atlas" verb="message">
      <p>Responda apenas com a palavra PONG.</p>
    </AgentHandoffMarker>,
  );
  const button = view.getByRole("button", {
    name: "Mensagem de Atlas, 21:29",
  });
  expect(button.getAttribute("aria-expanded")).toBe("false");
  const body = document.getElementById(
    button.getAttribute("aria-controls") ?? "",
  );
  expect(body?.getAttribute("aria-hidden")).toBe("true");
  fireEvent.click(button);
  expect(button.getAttribute("aria-expanded")).toBe("true");
  expect(body?.getAttribute("aria-hidden")).toBe("false");
  fireEvent.click(button);
  expect(button.getAttribute("aria-expanded")).toBe("false");
  cleanup();
});

test("the four event types read as their own verbs", () => {
  const cases = [
    ["message", "Mensagem de"],
    ["informed", "Informou"],
    ["answered", "Respondeu"],
    ["interrupted", "Interrompeu"],
  ] as const;
  for (const [verb, verbText] of cases) {
    const view = render(<AgentHandoffMarker name="Atlas" verb={verb} />);
    expect(view.getByText(verbText)).toBeTruthy();
    cleanup();
  }
});

test("an answer opens with its words, because its words are the message", () => {
  const view = render(
    <AgentHandoffMarker defaultOpen name="Atlas" verb="answered">
      <p>PONG</p>
    </AgentHandoffMarker>,
  );
  const button = view.getByRole("button", { name: "Respondeu Atlas" });
  expect(button.getAttribute("aria-expanded")).toBe("true");
  cleanup();
});

test("a call drawn before the turn keeps no hour when the turn starts", () => {
  const id = `marker-history-${Math.random()}`;
  const view = render(
    <AgentHandoffMarker
      name="Atlas"
      timeId="call-old"
      timelineId={id}
      verb="informed"
    >
      <p>Demore 10 segundos.</p>
    </AgentHandoffMarker>,
  );
  expect(view.getByRole("button", { name: "Informou Atlas" })).toBeTruthy();
  act(() => recordTurnLive(id, true));
  // The live turn redrew the marker; the old call still has no hour to claim.
  expect(view.getByRole("button", { name: "Informou Atlas" })).toBeTruthy();
  act(() => recordTurnLive(id, false));
  cleanup();
});

test("a call drawn complete in a live turn still gets the hour", async () => {
  const id = `marker-live-${Math.random()}`;
  recordTurnLive(id, true);
  const view = render(
    <AgentHandoffMarker
      name="Atlas"
      timeId="call-8"
      timelineId={id}
      verb="interrupted"
    >
      <p>A tarefa foi interrompida.</p>
    </AgentHandoffMarker>,
  );
  await waitFor(() =>
    expect(
      view.getByRole("button", { name: /^Interrompeu Atlas, \d{2}:\d{2}$/ }),
    ).toBeTruthy(),
  );
  act(() => recordTurnLive(id, false));
  cleanup();
});

test("the hour comes from the conversation's watched timeline", () => {
  const id = `marker-thread-${Math.random()}`;
  noteTimelineStart(id, "call-7", AT);
  const view = render(
    <AgentHandoffMarker
      name="Atlas"
      timeId="call-7"
      timelineId={id}
      verb="answered"
    >
      <p>PONG</p>
    </AgentHandoffMarker>,
  );
  expect(
    view.getByRole("button", { name: "Respondeu Atlas, 21:29" }),
  ).toBeTruthy();
  cleanup();
});
