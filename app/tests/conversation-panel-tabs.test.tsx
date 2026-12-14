import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, cleanup, render } from "@testing-library/react";
import { useOfferedTabs } from "@/components/channels/conversation-panel";
import {
  lastPanelTab,
  rememberPanelTab,
  searchForTab,
  tabFromSearch,
} from "@/lib/channels/panel-tab";
import { noteWatched, recordActivity } from "@/lib/computers/activity";
import {
  markTerminalRefused,
  resetTerminalRefusals,
} from "@/lib/computers/terminal-availability";

/**
 * The panel beside a conversation is one panel with tabs. These pin what is not obvious from
 * looking at it: which tab a URL asks for (old links included), which tab the button comes back to,
 * and when the Terminal tab is there at all.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3000/" }));
afterEach(() => {
  cleanup();
  resetTerminalRefusals();
  window.localStorage.clear();
});
afterAll(() => GlobalRegistrator.unregister());

test("the URL names the tab, and older links keep their meaning", () => {
  expect(tabFromSearch({})).toBeNull();
  expect(tabFromSearch({ panel: "files" })).toBe("files");
  // Links from before the tabs: the Bot's screen, and the Bot's details.
  expect(tabFromSearch({ watch: true })).toBe("browser");
  expect(tabFromSearch({ settings: true })).toBe("agent");
  // `panel` wins over the flags beside it.
  expect(tabFromSearch({ panel: "activity", watch: true })).toBe("activity");
});

test("opening a tab keeps `watch` set for the skins that read it, and closing clears everything", () => {
  expect(searchForTab("terminal")).toEqual({
    panel: "terminal",
    watch: true,
    settings: undefined,
  });
  expect(searchForTab(null)).toEqual({
    panel: undefined,
    watch: undefined,
    settings: undefined,
  });
});

test("the button comes back to the last tab the person used, Activity before any", () => {
  expect(lastPanelTab()).toBe("activity");
  rememberPanelTab("agent");
  expect(lastPanelTab()).toBe("agent");
  window.localStorage.setItem("openbot.conversation-panel-tab", "nonsense");
  expect(lastPanelTab()).toBe("activity");
});

function Tabs({ id }: { id: string }) {
  return <p data-testid="tabs">{useOfferedTabs(id).join(",")}</p>;
}

test("the Terminal tab is offered only once the agent has run a command, and not after the computer refuses", () => {
  const view = render(<Tabs id="bot-terminal" />);
  expect(view.getByTestId("tabs").textContent).toBe(
    "activity,browser,files,agent",
  );

  act(() => {
    noteWatched("t1");
    recordActivity("bot-terminal", [
      {
        id: "t1",
        did: { kind: "command", subject: "ls", output: "", exitCode: 0 },
      },
    ]);
  });
  expect(view.getByTestId("tabs").textContent).toBe(
    "activity,browser,terminal,files,agent",
  );

  // This computer runs no commands after all: the tab goes, with no error shown in its place.
  act(() => markTerminalRefused("bot-terminal"));
  expect(view.getByTestId("tabs").textContent).toBe(
    "activity,browser,files,agent",
  );
});

test("reading a file does not offer a terminal", () => {
  act(() => {
    noteWatched("r1");
    recordActivity("bot-files", [
      {
        id: "r1",
        did: { kind: "read_file", subject: "/a.txt", output: "x" },
      },
    ]);
  });
  const view = render(<Tabs id="bot-files" />);
  expect(view.getByTestId("tabs").textContent).toBe(
    "activity,browser,files,agent",
  );
});
