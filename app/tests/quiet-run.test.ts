import { expect, test } from "bun:test";
import {
  askRunLiveness,
  type RunLiveness,
  watchQuietRun,
} from "@/lib/copilot/quiet-run";

/*
 * FOUND IN TESTING, with the service that carries a conversation's events frozen mid-run. The reply
 * stopped half written and the step said "Running", with Stop up, for as long as anybody watched:
 * the server had given the run up, and nothing could tell this browser. A quiet run is now asked
 * about, and ended on the runtime's answer, never on the quiet alone.
 *
 * Ported from the upstream's `quiet-run.test.ts` (#1593, #1958). The path is this deployment's
 * `/api/runtime`, not the library's own.
 */

const later = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The runtime's connect call, answering as it does. */
function runtime(answer: () => Promise<Response>) {
  const asked: { path: string; threadId: unknown }[] = [];
  return {
    asked,
    request: async (path: string, options: { body?: unknown }) => {
      asked.push({
        path,
        threadId: (options.body as { threadId?: unknown }).threadId,
      });
      return answer();
    },
  };
}

test("the runtime's answer says whether a conversation still has a run going", async () => {
  const live = runtime(async () =>
    Response.json({ threadId: "t1", runId: "run-7", joinToken: "j" }),
  );
  expect(
    await askRunLiveness("personal-assistant", "t1", { request: live.request }),
  ).toBe("live");
  expect(live.asked).toEqual([
    {
      path: "/api/runtime/agent/personal-assistant/connect",
      threadId: "t1",
    },
  ]);

  // Joined, with no run named: the conversation has none going.
  const idle = runtime(async () =>
    Response.json({ threadId: "t1", joinToken: "j" }),
  );
  expect(
    await askRunLiveness("personal-assistant", "t1", { request: idle.request }),
  ).toBe("over");
  const nothing = runtime(async () => new Response(null, { status: 204 }));
  expect(
    await askRunLiveness("personal-assistant", "t1", {
      request: nothing.request,
    }),
  ).toBe("over");

  // It failed, as it did while the service behind it answered 500.
  const failing = runtime(async () =>
    Response.json({ error: "Connect request failed" }, { status: 500 }),
  );
  expect(
    await askRunLiveness("personal-assistant", "t1", {
      request: failing.request,
    }),
  ).toBe("unreachable");
});

test("a runtime that never answers, as with the service behind it frozen, has not answered", async () => {
  const frozen = runtime(() => new Promise<Response>(() => {}));
  const started = Date.now();
  expect(
    await askRunLiveness("personal-assistant", "t1", {
      request: frozen.request,
      answerMs: 40,
    }),
  ).toBe("unreachable");
  expect(Date.now() - started).toBeLessThan(1000);
});

test("a quiet run is asked about, kept while the runtime says it is going, and ended when it says it is not", async () => {
  const answers: RunLiveness[] = ["live", "live", "over"];
  let asked = 0;
  const watch = watchQuietRun({
    quietMs: 20,
    ask: async () => {
      asked += 1;
      return answers.shift() ?? "over";
    },
  });
  expect(await watch.over).toBe("over");
  // Alive but quiet twice over, and still waited for.
  expect(asked).toBe(3);
});

/*
 * FOUND IN THE RONDA OF 30/11, from CopilotKit/OpenBot #2419: a run the server said was going for
 * thirteen minutes, of which nothing reached the page after its first minute. A watch told to look
 * for that ends `silent` once the server says the run is going with nothing heard, so the page can
 * join the thread again and be sent what it missed.
 */
test("a run the server says is going, with nothing of it heard, ends the watch as silent when asked to", async () => {
  let asked = 0;
  const watch = watchQuietRun({
    quietMs: 20,
    silentAfter: 2,
    ask: async () => {
      asked += 1;
      return "live";
    },
  });
  expect(await watch.over).toBe("silent");
  expect(asked).toBe(2);

  // Anything heard between the asks starts the count over.
  let between = 0;
  const speaking = watchQuietRun({
    quietMs: 20,
    silentAfter: 2,
    ask: async () => {
      between += 1;
      if (between === 1) setTimeout(() => speaking.heard(), 5);
      return "live";
    },
  });
  expect(await speaking.over).toBe("silent");
  expect(between).toBe(3);

  // Not asked to look for it: a run going is waited on for as long as the server says so.
  const answers: RunLiveness[] = ["live", "live", "live", "over"];
  const waiting = watchQuietRun({
    quietMs: 20,
    ask: async () => answers.shift() ?? "over",
  });
  expect(await waiting.over).toBe("over");
});

test("a live answer while the browser takes a step is not a silent stream", async () => {
  let asked = 0;
  const watch = watchQuietRun({
    quietMs: 20,
    silentAfter: 1,
    ask: async () => {
      asked += 1;
      return asked < 3 ? "live" : "over";
    },
  });
  // Between two runs the turn is this browser's: no stream is expected, so a live answer is the
  // server still taking the step, never a run gone missing.
  watch.rest();
  await later(80);
  expect(asked).toBeGreaterThan(1);
  watch.heard();
  expect(await watch.over).toBe("over");
});

test("a run that keeps speaking is never asked about, and nothing is asked once it stops being watched", async () => {
  let asked = 0;
  const watch = watchQuietRun({
    quietMs: 30,
    ask: async () => {
      asked += 1;
      return "over";
    },
  });
  for (let index = 0; index < 8; index += 1) {
    await later(10);
    watch.heard();
  }
  expect(asked).toBe(0);
  watch.stop();
  await later(80);
  expect(asked).toBe(0);
});

test("between a turn's runs, with the turn in this browser's hands, the server is still watched", async () => {
  let asked = 0;
  let settled: string | undefined;
  const watch = watchQuietRun({
    quietMs: 20,
    ask: async () => {
      asked += 1;
      return "over";
    },
  });
  void watch.over.then((outcome) => {
    settled = outcome;
  });
  // The server's run ended on a step the browser takes: no run is expected, so "over" only says the
  // server is still there and the step is the browser's.
  watch.rest();
  await later(90);
  expect(asked).toBeGreaterThan(0);
  expect(settled).toBeUndefined();
  // The next run speaks, then goes quiet for good.
  watch.heard();
  expect(await watch.over).toBe("over");
});

/*
 * FOUND ON A PERSON'S 1.1.2 DESKTOP. The server stopped in the middle of a long turn of file saves,
 * while the browser was taking a save itself, and Docker started it again. Resting, the watch asked
 * nothing, so the turn sat on "Thinking" for good with the person's next message queued behind it.
 */
test("a server that stops answering while the browser takes a step ends the turn", async () => {
  const answers: RunLiveness[] = ["over", "unreachable"];
  const watch = watchQuietRun({
    quietMs: 20,
    ask: async () => answers.shift() ?? "unreachable",
  });
  watch.rest();
  expect(await watch.over).toBe("unreachable");
});

test("an answer about a run that spoke while the runtime was being asked is not taken", async () => {
  let release: (answer: RunLiveness) => void = () => {};
  let asked = 0;
  let settled: string | undefined;
  const watch = watchQuietRun({
    quietMs: 20,
    ask: () => {
      asked += 1;
      return asked === 1
        ? new Promise<RunLiveness>((resolve) => {
            release = resolve;
          })
        : Promise.resolve("live" as const);
    },
  });
  void watch.over.then((outcome) => {
    settled = outcome;
  });
  await later(40);
  expect(asked).toBe(1);
  // It speaks while the first question is still out, and the answer then says it had no run.
  watch.heard();
  release("over");
  await later(10);
  expect(settled).toBeUndefined();
  watch.stop();
});
