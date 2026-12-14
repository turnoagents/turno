import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  mock,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render } from "@testing-library/react";
import type { QueuedMessage } from "@/components/channels/composer/queue";
import { clearQueues } from "@/components/channels/composer/queue-store";
import { QueueTray } from "@/components/channels/composer/queue-tray";
import i18n from "@/i18n";
import { settleReactWork } from "./settle-react-work";

/**
 * The queue as a tray above the composer (#454 part B).
 *
 * The window is the reason this exists: the whole list used to be a band inside the pill, which
 * pushed the words a person was reading. Here it is out of the pill and out of the conversation,
 * three at a time, with the rest behind a count and the take-back on every one.
 */

const originalFetch = global.fetch;

beforeAll(async () => {
  await i18n.changeLanguage("en");
  GlobalRegistrator.register({ url: "http://localhost/" });
  global.fetch = (async () =>
    new Response("{}", {
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;
});
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  global.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const parked = (
  count: number,
  attachments: QueuedMessage["attachments"] = [],
): QueuedMessage[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `q${index + 1}`,
    text: `mensagem ${index + 1}`,
    commandIds: [],
    connectionKeys: [],
    attachments,
  }));

const file = (id: string): QueuedMessage["attachments"][number] => ({
  id,
  filename: `${id}.png`,
  source: { type: "url", value: `https://example.com/${id}.png` },
  status: "ready",
  type: "image",
});

beforeEach(() => {
  clearQueues();
});

test("three lines at most, and the rest behind a count", () => {
  const view = render(<QueueTray queued={parked(5)} />);
  expect(view.getAllByTestId("queued-message")).toHaveLength(3);
  expect(view.getByText("mensagem 1")).toBeTruthy();
  expect(view.getByText("mensagem 3")).toBeTruthy();
  expect(view.queryByText("mensagem 4")).toBeNull();
  expect(view.getByRole("button", { name: "2 more" })).toBeTruthy();
});

test("the take-back is on the line, and names the message it removes", () => {
  const removed = mock((_id: string) => {});
  const view = render(<QueueTray onRemove={removed} queued={parked(2)} />);
  const remove = view.getByRole("button", {
    name: "Remove queued message: mensagem 1",
  });
  expect(remove.tagName).toBe("BUTTON");
  fireEvent.click(remove);
  expect(removed).toHaveBeenCalledWith("q1");
});

test("a long message wraps inside two lines and is cut with an ellipsis", () => {
  const view = render(
    <QueueTray
      queued={[
        {
          ...parked(1)[0]!,
          text: "Confira também as vendas da região Sul e compare com o mês passado antes de fechar o relatório inteiro.",
        },
      ]}
    />,
  );
  const text = view.getByText(/Confira também/);
  expect(text.className).toContain("line-clamp-2");
  const dash = view.container.querySelector(
    '[data-slot="queued-bubble"] svg rect',
  );
  expect(dash?.getAttribute("stroke-dasharray")).toBe("4 3");
  expect(dash?.getAttribute("stroke-width")).toBe("1");
});

test("attachments are the clip and the number, beside the words", () => {
  const view = render(
    <QueueTray queued={parked(1, [file("a1"), file("a2")])} />,
  );
  const clip = view.getByRole("img", { name: "2 attachments" });
  expect(clip.textContent).toBe("2");
  expect(clip.querySelector("svg")).toBeTruthy();
  expect(view.getByText("mensagem 1")).toBeTruthy();
});

test("an empty queue draws nothing", () => {
  const view = render(<QueueTray queued={[]} />);
  expect(view.container.querySelector('[data-slot="queue-tray"]')).toBeNull();
});
