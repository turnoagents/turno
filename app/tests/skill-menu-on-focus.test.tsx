import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { useState } from "react";
import { Composer } from "@/components/channels/composer/composer";
import {
  buildTriggers,
  skillsMenuEmptyMessage,
} from "@/components/channels/composer/triggers";
import { useSkillCommandsState } from "@/lib/plugins/skill-commands";
import { settleReactWork } from "./settle-react-work";

/*
 * THE `/` MENU IS READ WHEN THE COMPOSER TAKES THE CARET (#2513 r4).
 *
 * Mounting a conversation must not read lists (`list-reads-per-mount`), and the menu must not open
 * empty either: focus starts the read once per agent, the query keeps the answer, and a `/` typed
 * before it returns says "Loading skills…" instead of an empty list. The menu itself is PromptArea's
 * popover, which this DOM harness does not draw; the data it searches is asserted where it is made.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const STANDUP = {
  slug: "standup",
  title: "Standup notes",
  summary: "Turns yesterday's work into a standup update",
  instructions: "Summarise yesterday.",
};

let reads = 0;
let release: () => void = () => {};
const realFetch = globalThis.fetch;

/** The one answer the skills route gives, counted and held until the test lets it through. */
function answerSkills() {
  reads = 0;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/plugins/skills-for-bots") {
      reads += 1;
      await gate;
      return Response.json({ ada: [STANDUP] });
    }
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
}

function client() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
}

/** The conversation's composer, with the route's lazy read wired as `ChannelChat` wires it. */
function Screen() {
  const [wanted, setWanted] = useState(false);
  const { commands, loading } = useSkillCommandsState("ada", wanted);
  return (
    <>
      <Composer
        compact
        commands={commands}
        commandsLoading={loading}
        onComposerFocus={() => setWanted(true)}
        onSubmit={() => {}}
      />
      <span data-testid="commands">
        {commands.map((command) => command.name).join(",")}
      </span>
      <span data-testid="loading">{String(loading)}</span>
    </>
  );
}

test("mounting reads nothing; focus reads the skills once, and / finds them ready", async () => {
  answerSkills();
  try {
    const view = render(
      <QueryClientProvider client={client()}>
        <Screen />
      </QueryClientProvider>,
    );
    const box = view.getByRole("textbox", { name: "Message" });
    // Opening the conversation asks nothing for a menu nobody opened.
    expect(reads).toBe(0);
    expect(view.getByTestId("commands").textContent).toBe("");

    fireEvent.focus(box);
    await waitFor(() => expect(reads).toBe(1));
    // The menu opened in this moment would say the list is coming, never that nothing matches.
    expect(view.getByTestId("loading").textContent).toBe("true");
    expect(skillsMenuEmptyMessage(true)).not.toBe(
      skillsMenuEmptyMessage(false),
    );

    release();
    await waitFor(() =>
      expect(view.getByTestId("commands").textContent).toBe("Standup notes"),
    );
    expect(view.getByTestId("loading").textContent).toBe("false");

    // The `/` menu searches the same answer the composer was handed: no second read.
    const slash = buildTriggers({
      agents: [],
      commands: [{ id: "standup", name: "Standup notes", kind: "chip" }],
    })[1];
    const found = await slash?.onSearch?.("", {
      signal: new AbortController().signal,
    });
    expect(
      (found as { label: string }[] | undefined)?.map((item) => item.label),
    ).toEqual(["Standup notes"]);

    // Focus again: the answer is kept, not read again.
    fireEvent.blur(box);
    fireEvent.focus(box);
    expect(reads).toBe(1);
  } finally {
    globalThis.fetch = realFetch;
  }
});
