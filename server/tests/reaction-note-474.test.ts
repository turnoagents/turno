import { describe, expect, test } from "bun:test";
import type { BaseEvent, Message, RunAgentInput } from "@ag-ui/client";
import type { BuiltInAgentConfiguration } from "@copilotkit/runtime/v2";
import type { RunMode } from "@openbot/shared/bot-prompt";
import { BuiltInAgentWithSaneHistory } from "@openbot/toolkit/chat-runtime/agents";
import { lastValueFrom, type Observable, of, toArray } from "rxjs";
import { lastUserText } from "../../agent-hermes/src/types";
import {
  ASKED_RUN,
  markAskedRun,
  type ReactionNote,
  type ReactionNotes,
  reactionNoteFor,
  reactionNoteMiddleware,
} from "../src/copilot";

/**
 * What a Bot is told about reactions, and when it counts as told (#474 review v4, point 1).
 *
 * THE RUN'S OWN PATH. The first version appended the note to the history endpoint, which the SCREEN
 * reads: opening a conversation consumed the reactions and the model never saw them. These tests drive
 * the two places a run goes to a model — a built-in Bot's `run` and a remote Bot's middleware — and
 * read what the model was sent. The whole product path, with the repository's own fake model and a
 * real conversation, is `e2e/tests/e2e-reacoes-474.test.ts`.
 *
 * THE FOUR RULES: only a run the person started, only one somebody asked for with somebody watching,
 * nothing in the persisted messages, and said only when the run finishes.
 *
 * REVIEW V5 added three things about the Bots that run somewhere else, and they are tested below on
 * the middleware and, for the Hermes bridge and a Bot that hands the thread back, on the real runtime
 * route in `reaction-note-remote-474.test.ts`: the note goes INSIDE the person's last message (the
 * bridge reads only that one), the snapshot an endpoint hands back is put back as the person wrote it,
 * and a run that is not the person's turn (a routine, a suggestion) is told nothing.
 */

const NOTE =
  'Since your last turn, in this conversation:\nAna reacted 🔥 to "Quanto ficou o relatório de março?"';

const usage = {
  inputTokens: {
    total: 1,
    noCache: 1,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

/** A model that records what it was sent and answers one sentence, or refuses like a provider does. */
function model(prompts: unknown[], refuses = false) {
  return {
    specificationVersion: "v3" as const,
    provider: "fake",
    modelId: "fake",
    supportedUrls: {},
    doGenerate: async () => {
      throw new Error("Only streamed here.");
    },
    doStream: async (options: { prompt: unknown }) => {
      prompts.push(options.prompt);
      if (refuses) throw new Error("Forbidden");
      const parts = [
        { type: "stream-start", warnings: [] },
        { type: "text-start", id: "text" },
        { type: "text-delta", id: "text", delta: "Gostei também." },
        { type: "text-end", id: "text" },
        {
          type: "finish",
          finishReason: { unified: "stop", raw: "stop" },
          usage,
        },
      ];
      return {
        stream: new ReadableStream({
          start(controller) {
            for (const part of parts) controller.enqueue(part);
            controller.close();
          },
        }),
      };
    },
  };
}

/** What the store would answer, and a record of what the run marked. */
function notes(
  options: { fails?: boolean; none?: boolean; note?: string } = {},
) {
  const marked: { note: ReactionNote; runId: string }[] = [];
  let reads = 0;
  const reactions: ReactionNotes = {
    read: async () => {
      reads += 1;
      if (options.fails) throw new Error("the store is down");
      return options.none
        ? null
        : { note: options.note ?? NOTE, keys: ["k1", "k2"] };
    },
    mark: async (note, runId) => {
      marked.push({ note, runId });
    },
  };
  return { reactions, marked, reads: () => reads };
}

const person = (id: string, content: string): Message => ({
  id,
  role: "user",
  content,
});

/**
 * The built-in Bot, run the way the runtime runs it, and the events it answered with.
 *
 * `asked` is the mark the runtime's run route writes on a run a person started (`markAskedRun`), on
 * by default; off is a run the runtime made for itself, a title or a suggestion. `mode` is how the
 * run started, as the Bot's builder reads it from the initiator.
 */
async function runBuiltIn(
  reactions: ReactionNotes,
  messages: Message[],
  options: { refuses?: boolean; asked?: boolean; mode?: RunMode } = {},
) {
  const { refuses = false, asked = true, mode } = options;
  const prompts: unknown[] = [];
  const agent = new BuiltInAgentWithSaneHistory(
    {
      model: model(prompts, refuses) as never,
      prompt: "Be brief.",
    } as BuiltInAgentConfiguration,
    {
      observe: (stream) => stream,
      runNote: (run) => reactionNoteFor(reactions, run, mode),
    },
  );
  agent.threadId = "thread-474";
  agent.setMessages(messages);
  const events: string[] = [];
  await agent
    .runAgent(
      { forwardedProps: asked ? { [ASKED_RUN]: true } : {} },
      {
        onEvent: ({ event }: { event: BaseEvent }) => {
          events.push(event.type);
        },
      },
    )
    .catch(() => undefined);
  await Bun.sleep(20);
  return { agent, prompts, events };
}

/** The user rows of the prompt a model was sent, in order, as plain text. */
function userTexts(prompts: unknown[]): string[] {
  const prompt = (prompts[0] ?? []) as {
    role: string;
    content: unknown;
  }[];
  return prompt
    .filter((row) => row.role === "user")
    .map((row) =>
      typeof row.content === "string"
        ? row.content
        : (row.content as { text?: string }[])
            .map((part) => part.text ?? "")
            .join(""),
    );
}

describe("a built-in Bot is told what people reacted with", () => {
  test("the note goes before the person's last message, which stays last, and is said when the run finishes", async () => {
    const { reactions, marked } = notes();
    const { prompts, events } = await runBuiltIn(reactions, [
      person("m1", "Quanto ficou o relatório de março?"),
      person("m2", "E o de abril?"),
    ]);

    const seen = userTexts(prompts);
    expect(seen).toHaveLength(3);
    expect(seen[1]).toContain("Since your last turn");
    expect(seen[1]).toContain("Ana reacted 🔥");
    expect(seen[1]).toContain("not written by the person");
    expect(seen.at(-1)).toBe("E o de abril?");

    expect(events).toContain("RUN_FINISHED");
    // Said once, naming the rows it read and the run that said them.
    expect(marked).toHaveLength(1);
    expect(marked[0]?.note.keys).toEqual(["k1", "k2"]);
    expect(marked[0]?.runId).toBeTruthy();
  });

  test("the note is not in the messages the thread keeps", async () => {
    const { reactions } = notes();
    const { agent } = await runBuiltIn(reactions, [
      person("m1", "Oi"),
      person("m2", "E agora?"),
    ]);
    // What the run persists is what the agent holds after it: the person's words and the answer.
    const kept = JSON.stringify(agent.messages);
    expect(kept).not.toContain("Since your last turn");
    expect(kept).not.toContain("not written by the person");
    expect(kept).toContain("Gostei também.");
  });

  test("a run the model refuses consumes nothing", async () => {
    const { reactions, marked } = notes();
    const { prompts, events } = await runBuiltIn(
      reactions,
      [person("m1", "Oi")],
      { refuses: true },
    );
    // The model was sent the note — it is the refusal that stops the run — and nobody was told.
    expect(userTexts(prompts)[0]).toContain("Since your last turn");
    expect(events).not.toContain("RUN_FINISHED");
    expect(marked).toEqual([]);
  });

  test("nothing is asked when the last message is not the person's", async () => {
    const { reactions, marked, reads } = notes();
    const { prompts } = await runBuiltIn(reactions, [
      person("m1", "Oi"),
      { id: "a1", role: "assistant", content: "Olá." } as Message,
    ]);
    expect(reads()).toBe(0);
    expect(JSON.stringify(prompts)).not.toContain("Since your last turn");
    expect(marked).toEqual([]);
  });

  test("a store that fails is no note, and the Bot still answers", async () => {
    const { reactions, marked } = notes({ fails: true });
    const { prompts, events } = await runBuiltIn(reactions, [
      person("m1", "Oi"),
    ]);
    expect(prompts).toHaveLength(1);
    expect(JSON.stringify(prompts)).not.toContain("Since your last turn");
    expect(events).toContain("RUN_FINISHED");
    expect(marked).toEqual([]);
  });

  test("nothing to say, nothing added and nothing marked", async () => {
    const { reactions, marked } = notes({ none: true });
    const { prompts } = await runBuiltIn(reactions, [person("m1", "Oi")]);
    expect(userTexts(prompts)).toEqual(["Oi"]);
    expect(marked).toEqual([]);
  });

  test("a run nobody asked for is told nothing, and nothing is read", async () => {
    // The runtime names a conversation, and answers `agent/<id>/suggest`, by running the Bot itself.
    // Both end on a `user` row that no person typed, and neither carries the run route's mark.
    const { reactions, marked, reads } = notes();
    const { prompts } = await runBuiltIn(reactions, [person("m1", "Oi")], {
      asked: false,
    });
    expect(prompts).toHaveLength(1);
    expect(userTexts(prompts)).toEqual(["Oi"]);
    expect(reads()).toBe(0);
    expect(marked).toEqual([]);
  });

  test("a routine's firing is told nothing either, though the mark is there", async () => {
    // A routine runs in its owner's conversation and ends on a `user` row too: what says nobody is
    // watching is the mode its initiator gives the run.
    for (const mode of ["routine", "check-in"] as const) {
      const { reactions, marked, reads } = notes();
      const { prompts } = await runBuiltIn(reactions, [person("m1", "Oi")], {
        mode,
      });
      expect(userTexts(prompts)).toEqual(["Oi"]);
      expect(reads()).toBe(0);
      expect(marked).toEqual([]);
    }
  });
});

describe("a Bot that runs somewhere else is told inside the person's own message", () => {
  /** What goes in front of the person's words: the bracket `reactionNoteFor` writes, the sentence, a blank line. */
  const BLOCK = `[Context for this turn, not written by the person]\n${NOTE}\n\n`;
  const RUN_STARTED = { type: "RUN_STARTED" } as BaseEvent;
  const RUN_FINISHED = { type: "RUN_FINISHED" } as BaseEvent;

  /** A run as the runtime's route leaves it for a person's turn: marked as asked. */
  const input = (
    messages: Message[],
    forwardedProps: Record<string, unknown> = { [ASKED_RUN]: true },
  ): RunAgentInput =>
    ({
      threadId: "thread-474",
      runId: "run-474",
      messages,
      tools: [],
      context: [],
      state: {},
      forwardedProps,
    }) as RunAgentInput;

  /**
   * A remote Bot that answers one sentence, fails, or hands the thread back as it was sent to it
   * (what the Claude Agent SDK and LangGraph do, on every run), and records what it was sent.
   */
  function remote(
    sent: RunAgentInput[],
    how: "finishes" | "fails" | "hands the thread back" = "finishes",
  ) {
    return {
      run: (received: RunAgentInput): Observable<BaseEvent> => {
        sent.push(received);
        if (how === "fails")
          return of(RUN_STARTED, {
            type: "RUN_ERROR",
            message: "Forbidden",
          } as BaseEvent);
        if (how === "hands the thread back")
          return of(
            RUN_STARTED,
            {
              type: "MESSAGES_SNAPSHOT",
              messages: received.messages,
            } as BaseEvent,
            RUN_FINISHED,
          );
        return of(RUN_STARTED, RUN_FINISHED);
      },
    };
  }

  /** Runs the middleware to the end and returns what the Bot was sent and the events that came back. */
  async function through(
    reactions: ReactionNotes,
    run: RunAgentInput,
    options: {
      how?: "finishes" | "fails" | "hands the thread back";
      mode?: RunMode;
    } = {},
  ) {
    const sent: RunAgentInput[] = [];
    const events = await lastValueFrom(
      reactionNoteMiddleware(reactions, options.mode)(
        run,
        remote(sent, options.how),
      ).pipe(toArray()),
    );
    await Bun.sleep(10);
    return { sent, events };
  }

  /** The `MESSAGES_SNAPSHOT` an endpoint handed back, as the caller sees it. */
  const snapshotOf = (events: BaseEvent[]) =>
    (
      events.find((event) => String(event.type) === "MESSAGES_SNAPSHOT") as
        | { messages: Message[] }
        | undefined
    )?.messages;

  test("the note is in front of the words of the last message, the only one that changes, and is said on RUN_FINISHED only", async () => {
    const { reactions, marked } = notes();
    const messages = [person("m1", "Oi"), person("m2", "E agora?")];
    const { sent, events } = await through(reactions, input(messages));
    expect(events.map((event) => String(event.type))).toEqual([
      "RUN_STARTED",
      "RUN_FINISHED",
    ]);
    // No row of its own: the same two messages, the first as it was and the last with the note first.
    expect(sent[0]?.messages).toHaveLength(2);
    expect(sent[0]?.messages[0]).toEqual(messages[0]);
    expect(sent[0]?.messages[1]?.id).toBe("m2");
    expect(sent[0]?.messages[1]?.content).toBe(`${BLOCK}E agora?`);
    expect(marked).toHaveLength(1);
    expect(marked[0]?.runId).toBe("run-474");
  });

  test("the Hermes bridge reads the note: it takes the last user message, and that is where the note is", async () => {
    const { reactions, marked } = notes();
    const { sent } = await through(
      reactions,
      input([
        { id: "a", role: "assistant", content: "oi" } as Message,
        person("u", "e agora?"),
      ]),
    );
    // `lastUserText` is the bridge's own reading (agent-hermes/src/types.ts, used at bridge.ts):
    // the last `user` row and no other. A note on a row of its own never got there, and the run
    // was recorded said all the same.
    const read = lastUserText(sent[0]?.messages);
    expect(read).toContain("Ana reacted 🔥");
    expect(read.endsWith("e agora?")).toBe(true);
    expect(marked).toHaveLength(1);
  });

  test("the thread an endpoint hands back is the conversation as the person wrote it", async () => {
    const { reactions } = notes();
    const messages = [person("m1", "Oi"), person("m2", "E agora?")];
    const { sent, events } = await through(reactions, input(messages), {
      how: "hands the thread back",
    });
    // The endpoint was told, and what it handed back — what the screen and the store keep — was not.
    expect(JSON.stringify(sent)).toContain("Since your last turn");
    expect(snapshotOf(events)).toEqual(messages);
    expect(JSON.stringify(events)).not.toContain("Since your last turn");
  });

  test("a message of parts gets the note as a part of its own, first, and comes back as it was sent", async () => {
    const { reactions, marked } = notes();
    const parts = [
      { type: "text", text: "Olha este desenho." },
      { type: "image", url: "https://example.test/a.png" },
    ];
    const messages = [
      { id: "m1", role: "user", content: parts } as unknown as Message,
    ];
    const { sent, events } = await through(reactions, input(messages), {
      how: "hands the thread back",
    });
    expect(sent[0]?.messages[0]?.content).toEqual([
      { type: "text", text: BLOCK },
      ...parts,
    ]);
    expect(snapshotOf(events)).toEqual(messages);
    expect(marked).toHaveLength(1);
  });

  test("a run that fails consumes nothing", async () => {
    const { reactions, marked } = notes();
    const { sent } = await through(reactions, input([person("m1", "Oi")]), {
      how: "fails",
    });
    expect(JSON.stringify(sent)).toContain("Since your last turn");
    expect(marked).toEqual([]);
  });

  test("a run that does not end on the person's message is sent as it is", async () => {
    const { reactions, marked, reads } = notes();
    const messages = [
      person("m1", "Oi"),
      { id: "a1", role: "assistant", content: "Olá." } as Message,
    ];
    const { sent } = await through(reactions, input(messages));
    expect(reads()).toBe(0);
    expect(sent[0]?.messages).toEqual(messages);
    expect(marked).toEqual([]);
  });

  describe("and is told nothing, with nothing recorded said, when the note cannot land", () => {
    /** The run goes up exactly as the person sent it, and the reaction stays owed. */
    async function sentAsIs(
      run: RunAgentInput,
      options: { mode?: RunMode; note?: string } = {},
    ) {
      const { reactions, marked, reads } = notes(
        options.note ? { note: options.note } : {},
      );
      const { sent } = await through(reactions, run, {
        ...(options.mode ? { mode: options.mode } : {}),
      });
      expect(sent[0]?.messages).toEqual(run.messages);
      expect(marked).toEqual([]);
      return { reads: reads() };
    }

    test("a command, which only works as the first characters of the message", async () => {
      // `/advisor opus` for the Claude Agent SDK adapter, and the Hermes bridge's own commands.
      for (const words of ["/advisor opus", "   /new"]) {
        const { reads } = await sentAsIs(input([person("m1", words)]));
        expect(reads).toBe(0);
      }
    });

    test("a form's submission, which the bridge reads from the structured action", async () => {
      const { reads } = await sentAsIs(
        input([person("m1", "Enviado")], {
          [ASKED_RUN]: true,
          a2uiAction: { name: "approve", context: {} },
        }),
      );
      expect(reads).toBe(0);
    });

    test("words and note that come to more than the bridge takes, and a person at the edge still gets it", async () => {
      // One character over: told nothing. At the limit exactly: told.
      const room = 6_000 - BLOCK.length;
      const over = await sentAsIs(input([person("m1", "x".repeat(room + 1))]));
      expect(over.reads).toBe(1);

      const { reactions, marked } = notes();
      const { sent } = await through(
        reactions,
        input([person("m1", "x".repeat(room))]),
      );
      expect(sent[0]?.messages[0]?.content).toBe(`${BLOCK}${"x".repeat(room)}`);
      expect(marked).toHaveLength(1);
    });

    test("a routine's firing, though a person's own message ends it", async () => {
      for (const mode of ["routine", "check-in"] as const) {
        const { reads } = await sentAsIs(input([person("m1", "Oi")]), {
          mode,
        });
        expect(reads).toBe(0);
      }
    });

    test("a run nobody asked for, a suggestion or a title", async () => {
      const { reads } = await sentAsIs(input([person("m1", "Oi")], {}));
      expect(reads).toBe(0);
    });
  });

  test("a note longer than a Bot elsewhere takes loses its oldest reactions and says how many", async () => {
    const lines = Array.from(
      { length: 20 },
      (_, index) =>
        `Ana reacted 👍 to "${String(index).padStart(2, "0")} ${"palavra ".repeat(9).trim()}"`,
    );
    const long = [
      "Since your last turn, in this conversation:",
      "(5 earlier reactions are not listed)",
      ...lines,
    ].join("\n");
    const { reactions, marked } = notes({ note: long });
    const { sent } = await through(reactions, input([person("m1", "Oi")]));

    const told = String(sent[0]?.messages[0]?.content);
    const note = told.slice(0, told.lastIndexOf("\n\nOi"));
    expect(note.length).toBeLessThanOrEqual(1_500);
    // The latest is kept and the oldest went, and the count of what is not listed adds up.
    expect(note).toContain('"19 palavra');
    expect(note).not.toContain('"00 palavra');
    const kept = note.split("\n").filter((line) => line.includes("reacted"));
    const counted = /\((\d+) earlier reactions are not listed\)/.exec(note);
    expect(Number(counted?.[1]) + kept.length).toBe(25);
    expect(told.endsWith("\n\nOi")).toBe(true);
    expect(marked).toHaveLength(1);
  });
});

describe("the run route marks a person's turn and nothing else", () => {
  /** What a route leaves in the run's `forwardedProps`, whatever the caller sent under the mark. */
  async function propsAfter(method: string, forwardedProps: unknown) {
    const request = new Request("http://app.test/api/runtime/agent/x/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ threadId: "t", runId: "r", forwardedProps }),
    });
    const marked = await markAskedRun(request, { method });
    return (
      (await (marked ?? request).json()) as {
        forwardedProps: Record<string, unknown>;
      }
    ).forwardedProps;
  }

  test("a run is marked, and a suggestion's claim to be one is taken off", async () => {
    expect((await propsAfter("agent/run", {}))[ASKED_RUN]).toBe(true);
    expect(
      (await propsAfter("agent/run", { [ASKED_RUN]: false }))[ASKED_RUN],
    ).toBe(true);
    expect(
      (await propsAfter("agent/suggest", { [ASKED_RUN]: true }))[ASKED_RUN],
    ).toBeUndefined();
  });
});
