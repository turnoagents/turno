import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { toVisibleChatItems } from "@/components/channels/chat-messages";
import { ReasoningRow, SourcesRow } from "@/components/channels/reasoning-row";
import i18n from "@/i18n";
import { reasoningSteps } from "@/lib/channels/reasoning-steps";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
beforeEach(async () => {
  await i18n.changeLanguage("en");
});
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

const searchResult = JSON.stringify({
  results: [
    {
      url: "https://web.dev/passkeys",
      title: "Sign in with a passkey through form autofill",
      excerpts: ["Passkeys replace passwords."],
    },
    {
      url: "https://developer.mozilla.org/en-US/docs/Web/API/Web_Authentication_API",
      title: "Web Authentication API",
      excerpts: ["The API lets sites create credentials."],
    },
  ],
});

const messages = [
  {
    id: "reasoning-1",
    role: "reasoning",
    content:
      "Checking calendars\nOf the 14 people, 11 are free.\n\nComparing options\nNov 19 works for all 14.",
  },
  { id: "result-1", role: "tool", toolCallId: "call-1", content: searchResult },
  { id: "answer-1", role: "assistant", content: "Recommend Nov 19. [1] [2]" },
];

test("reasoning and sources sit before the answer, numbered in arrival order", () => {
  const items = toVisibleChatItems(messages as never);
  expect(items.map((item) => item.kind)).toEqual([
    "reasoning",
    "sources",
    "text",
  ]);
  const sources = items.find((item) => item.kind === "sources");
  if (sources?.kind !== "sources") throw new Error("no sources row");
  expect(sources.sources.map((source) => source.site)).toEqual([
    "web.dev",
    "developer.mozilla.org",
  ]);
  const answer = items.find((item) => item.kind === "text");
  expect(answer?.kind === "text" ? answer.text : "").toContain("[1] [2]");
});

test("the reasoning summary becomes a titled timeline", () => {
  expect(
    reasoningSteps(
      "Checking calendars\n11 are free.\n\nComparing options\nNov 19 works.",
    ),
  ).toEqual([
    { title: "Checking calendars", summary: "11 are free." },
    { title: "Comparing options", summary: "Nov 19 works." },
  ]);
  const view = render(
    <ReasoningRow
      live={false}
      text={
        "Checking calendars\n11 are free.\n\nComparing options\nNov 19 works."
      }
    />,
  );
  fireEvent.click(view.getByRole("button", { name: /Raciocínio|Reasoning/ }));
  expect(view.getByText("Checking calendars")).toBeTruthy();
  expect(view.getByText("Nov 19 works.")).toBeTruthy();
});

test("the sources header opens numbered cards on the page", () => {
  const sources = toVisibleChatItems(messages as never).find(
    (item) => item.kind === "sources",
  );
  if (sources?.kind !== "sources") throw new Error("no sources row");
  const view = render(<SourcesRow sources={sources.sources} />);
  fireEvent.click(view.getByRole("button", { name: "2 sources" }));
  expect(view.getAllByTestId("source-card")).toHaveLength(2);
  expect(view.getByText("web.dev")).toBeTruthy();
  expect(view.getByText("developer.mozilla.org")).toBeTruthy();
  expect(view.getByText("1")).toBeTruthy();
  expect(view.getByText("2")).toBeTruthy();
  /*
   * A SOURCE'S DOMAIN IS NOT SENT TO ANYBODY (#381 N5). The card used to draw the site's favicon
   * from Google's service, so every domain an agent visited left this deployment. Nothing here may
   * load a remote image; the mark beside the name is ours.
   */
  expect(view.container.querySelector("img")).toBeNull();
  expect(
    view.container.querySelector('[src*="gstatic"], [src*="google"]'),
  ).toBeNull();
});

test("the reasoning card says it is still thinking once, and later that it was interrupted", () => {
  const live = render(<ReasoningRow live text={"A step\nIts summary."} />);
  expect(live.getAllByText(i18n.t("Thinking…"))).toHaveLength(1);
  cleanup();
  const stopped = render(
    <ReasoningRow interrupted live={false} text={"A step\nIts summary."} />,
  );
  expect(stopped.getAllByText(i18n.t("Interrupted"))).toHaveLength(1);
  expect(stopped.getByTestId("reasoning-stopped")).toBeTruthy();
  expect(stopped.container.querySelector(".tabler-icon-check")).toBeNull();
});
