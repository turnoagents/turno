import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import i18n from "@/i18n";
import { vendoredMarkFor } from "./vendored-marks";

/*
 * The Activity tab draws the conversation's own steps with their connector marks. The real
 * `markFor` is Vite's glob, which `bun test` cannot run; this stub resolves the same vendored files,
 * so the mark is present here exactly when a file exists in `shared/marks`.
 */
mock.module("@/lib/marks", () => ({ markFor: vendoredMarkFor }));

const { ActivityTimeline, activityEntries } = await import(
  "@/components/channels/activity-timeline"
);
const { noteTimelineStart, recordTimeline, timelineFor } = await import(
  "@/lib/activity/timeline"
);

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost:3010" });
});
afterAll(async () => {
  await i18n.changeLanguage("en");
  GlobalRegistrator.unregister();
});
/*
 * BACK TO ENGLISH AFTER EACH TEST, not only at the end of the file. `i18n` is one instance shared by
 * every file in a shard, and a test that switches to pt-BR and leaves it there makes the next file's
 * English expectations fail — the failure moved with the shard order, which is why it surfaced in CI
 * and not when a file ran alone.
 */
afterEach(async () => {
  cleanup();
  await i18n.changeLanguage("en");
});

/** One Gmail call and one browser step, in the order the transcript draws them. */
const MESSAGES: Message[] = [
  { id: "u1", role: "user", content: "Check my inbox." },
  {
    id: "a1",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "gmail-1",
        type: "function",
        function: {
          name: "mcp__composio-gmail__GMAIL_FETCH_EMAILS",
          arguments: JSON.stringify({ query: "is:unread" }),
        },
      },
    ],
  },
  {
    id: "r1",
    role: "tool",
    toolCallId: "gmail-1",
    content: JSON.stringify({ messages: 12 }),
  },
  {
    id: "a2",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "browser-1",
        type: "function",
        function: {
          name: "computer_navigate",
          arguments: JSON.stringify({ url: "https://example.com" }),
        },
      },
    ],
  },
  {
    id: "r2",
    role: "tool",
    toolCallId: "browser-1",
    content: JSON.stringify({ ok: true, url: "https://example.com" }),
  },
];

test("the timeline names the connector action and keeps the watched hour", async () => {
  await i18n.changeLanguage("pt-BR");
  const times = new Map([["gmail-1", 1_760_000_400_000]]);
  const entries = activityEntries(MESSAGES, times, i18n.t);

  expect(entries.map((entry) => entry.step.kind)).toEqual([
    "connector",
    "browser",
  ]);
  expect(entries[0]).toMatchObject({
    at: 1_760_000_400_000,
    sentence: "Buscou em Gmail",
  });
  expect(entries[0]?.step.mark).toBe("gmail");
  expect(entries[1]?.sentence).toBe("Navegou na web");
  expect(entries[1]?.at).toBeUndefined();
});

test("a connector without a vendored mark still says which app was reached", async () => {
  await i18n.changeLanguage("pt-BR");
  const entries = activityEntries(
    [
      {
        id: "a",
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "unknown-1",
            type: "function",
            function: {
              name: "mcp__composio-mystery__DO_SOMETHING",
              arguments: "{}",
            },
          },
        ],
      },
    ],
    new Map(),
    i18n.t,
  );
  expect(entries[0]?.sentence).toBe("Usou Mystery");
  expect(entries[0]?.step.mark).toBeUndefined();
});

test("every step the channel feeds can be drawn: the timeline shows the phrase, the mark and the time", async () => {
  await i18n.changeLanguage("pt-BR");
  recordTimeline("thread-test", MESSAGES);
  noteTimelineStart("thread-test", "gmail-1", 1_760_000_400_000);
  expect(timelineFor("thread-test").times.get("gmail-1")).toBe(
    1_760_000_400_000,
  );

  const view = render(<ActivityTimeline timelineId="thread-test" />);
  expect(
    view.getByRole("list", { name: "Linha do tempo da atividade" }),
  ).toBeTruthy();
  expect(view.getByText("Buscou em Gmail")).toBeTruthy();
  expect(view.getByText("Navegou na web")).toBeTruthy();
  expect(view.container.querySelector('img[data-mark="Gmail"]')).not.toBeNull();
  const time = view.container.querySelector("time");
  expect(time?.getAttribute("dateTime")).toBe(
    new Date(1_760_000_400_000).toISOString(),
  );
});

test("empty before the channel has said anything", async () => {
  /*
   * ASKED FOR, NOT INHERITED. This assertion is in Portuguese and used to rely on the test above
   * having left the shared instance in pt-BR. That is a hidden order dependency: alone, or after a
   * file that put it back to English, it failed. The language this test reads in is stated here.
   */
  await i18n.changeLanguage("pt-BR");
  const view = render(<ActivityTimeline timelineId="thread-empty" />);
  expect(
    view.getByText("Nada ainda. Os passos do agente aparecem aqui."),
  ).toBeTruthy();
});
