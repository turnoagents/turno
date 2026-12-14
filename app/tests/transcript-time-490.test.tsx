import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import i18n from "@/i18n";
import { settleReactWork } from "./settle-react-work";

/** #490: the server's per-message clock and the day separator, never a time the message lacks. */

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});

afterEach(cleanup);

afterAll(async () => {
  await i18n.changeLanguage("en");
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const at = (day: number, hour: number, minute: number) =>
  new Date(2026, 10, day, hour, minute).toISOString();

const MESSAGES: Message[] = [
  { id: "u1", role: "user", content: "Como ficou o relatório?" },
  { id: "a1", role: "assistant", content: "Pronto, com o ponto principal." },
  { id: "u2", role: "user", content: "Pode mandar para o time?" },
];

/** The screen that owns the requests; its context is what mounts the message's hover bar. */
function transcript(messageTimes: Record<string, string>) {
  return render(
    <ChatTranscript
      messageTimes={messageTimes}
      messages={MESSAGES}
      onReact={() => undefined}
      restoring={false}
      threadId="thread-490"
    />,
  );
}

/** Hover a row the way a mouse does, then let the bar that carries the clock mount. */
async function hover(view: ReturnType<typeof transcript>, id: string) {
  const row = view.container.querySelector(`[data-message-id="${id}"]`);
  if (!row) throw new Error(`no row ${id}`);
  fireEvent.mouseEnter(row);
  await settleReactWork();
  return row;
}

test("pt: no clock at rest; hovering the line puts it beside the emoji and reply, with the day pill", async () => {
  await i18n.changeLanguage("pt-BR");
  const view = transcript({
    u1: at(25, 17, 42),
    a1: at(25, 17, 43),
    u2: at(25, 17, 44),
  });

  /*
   * AT REST THE CONVERSATION HAS NO TIMESTAMPS (#490 review). The clock used to be drawn under
   * every agent line and beside every person's bubble; the CEO asked for it on hover only, because
   * always-on times made the conversation read as a log.
   */
  expect(
    view.container.querySelectorAll("[data-message-id] time"),
  ).toHaveLength(0);

  // The day separator stays: it is the one calendar mark that is useful at rest.
  expect(view.container.textContent).toContain("qua., 25 de nov.");
  expect(view.container.querySelectorAll('[data-message-id="u1"]').length).toBe(
    1,
  );

  // Hovering a person's line reveals the bar, and the clock is in it.
  const userRow = await hover(view, "u1");
  const userTime = userRow.querySelector(
    '[data-testid="message-actions"] time',
  );
  expect(userTime?.textContent).toBe("17:42");

  // The agent's line reads the same way: the clock leads the controls on its side.
  const agentRow = await hover(view, "a1");
  const agentTime = agentRow.querySelector(
    '[data-testid="message-actions"] time',
  );
  expect(agentTime?.textContent).toBe("17:43");

  const secondRow = await hover(view, "u2");
  expect(
    secondRow.querySelector('[data-testid="message-actions"] time')
      ?.textContent,
  ).toBe("17:44");
});

test("a message with no server time gets no clock in its bar, and no day is invented for it", async () => {
  await i18n.changeLanguage("pt-BR");
  const view = transcript({ u1: at(25, 17, 42) });

  const first = await hover(view, "u1");
  expect(
    first.querySelector('[data-testid="message-actions"] time')?.textContent,
  ).toBe("17:42");

  const untimed = await hover(view, "a1");
  expect(
    untimed.querySelector('[data-testid="message-actions"] time'),
  ).toBeNull();
  expect(view.container.textContent).toContain("qua., 25 de nov.");
});
