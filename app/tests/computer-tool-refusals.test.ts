import { afterEach, describe, expect, test } from "bun:test";
import { COMPUTER_START_WAIT_MS } from "@openbot/shared/computer-start";
import { failedComputerCall, type StartClock } from "../src/lib/computers/call";
import { callComputer } from "../src/lib/copilot/computer-tools";

/**
 * What a Bot is told when its action did not happen.
 *
 * Every refusal reaches the model as this object, and the fields decide what it does next: `staleRefs`
 * is the one its own tool description turns into "the page changed, call this again with the new
 * refs", so labelling a takeover with it sends the Bot back round the same action against the person
 * who just took the browser. The server carries `humanHasControl` for exactly that reason; this is
 * the end of that wire, and the only place the two conditions are told apart for the model.
 */

const realFetch = globalThis.fetch;
/** The address a click on this Bot's computer takes. */
const CLICK = "/api/computers/bot-1/click";

afterEach(() => {
  globalThis.fetch = realFetch;
});

function serverAnswering(status: number, body: unknown) {
  globalThis.fetch = (async () =>
    new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;
}

/**
 * Time the start wait reads, moved on by hand: a pause moves it by the pause, and the server's own
 * wait on a cold computer moves it by that wait (`coldComputer`).
 */
function fakeClock(): StartClock & { at: number } {
  const clock = {
    at: 0,
    now: () => clock.at,
    pause: async (ms: number) => {
      clock.at += ms;
    },
  };
  return clock;
}

/** What the server says about a computer still starting, as it says it. */
const STILL_STARTING =
  "The computer is still starting. This call was not performed. Try it again in a moment.";

/**
 * The API in front of a computer that comes up `readyAt` ms after the first ask. Each ask before
 * then is held for the server's own wait (45 s) and answered "still starting", as the server answers
 * one; an ask once it is up is done. Counts the asks, and the clicks that reached the computer.
 */
function coldComputer(clock: StartClock & { at: number }, readyAt: number) {
  const seen = { asks: 0, done: 0 };
  globalThis.fetch = (async (
    url: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ) => {
    if (!String(url).endsWith("/click") || init?.method !== "POST")
      return Response.json({ error: "Not found." }, { status: 404 });
    seen.asks += 1;
    if (clock.at < readyAt) {
      clock.at = Math.min(clock.at + 45_000, readyAt);
      if (clock.at < readyAt)
        return Response.json(
          { error: STILL_STARTING, starting: true, notPerformed: true },
          { status: 503 },
        );
    }
    seen.done += 1;
    return Response.json({ ok: true, clicked: "e1" });
  }) as unknown as typeof fetch;
  return seen;
}

/*
 * A STEP THE SERVER RUNS ONCE, WHOEVER ASKS. The server runs a Bot's computer steps itself, and a
 * page that asks for the same step (an older page, a second tab, a reload part way through) names it
 * by its thread and tool call. One the server is still running is asked about again and never run
 * here; one cut off before it answered is not run again, and reads as not run.
 */
describe("a step the server is running already", () => {
  test("is asked about again with the same step, never run here, and its answer is the call's", async () => {
    const clock = fakeClock();
    const bodies: unknown[] = [];
    const understood: (string | null)[] = [];
    globalThis.fetch = (async (
      url: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ) => {
      if (String(url) !== CLICK || init?.method !== "POST")
        return Response.json({ error: "Not found." }, { status: 404 });
      bodies.push(JSON.parse(String(init.body)));
      understood.push(new Headers(init.headers).get("OpenBot-Capabilities"));
      if (bodies.length < 3)
        return new Response(
          JSON.stringify({
            type: "https://open.bot/errors/computer-step-running",
            title: "This step is already being run.",
            status: 409,
            code: "COMPUTER_STEP_RUNNING",
            detail:
              "This step is already being run, and has not finished yet. Ask again in a moment for its result.",
          }),
          {
            status: 409,
            headers: { "content-type": "application/problem+json" },
          },
        );
      return Response.json({ ok: true, clicked: "e1" });
    }) as unknown as typeof fetch;

    const outcome = await callComputer(
      "bot-1",
      "/click",
      {
        method: "POST",
        body: { ref: "e1", snapshotId: 1 },
        step: { threadId: "thread-1", toolCallId: "call-1" },
      },
      undefined,
      clock,
    );

    expect(outcome).toEqual({ ok: true, clicked: "e1" });
    // Every ask said this page understands a step the server has taken, which is what lets the
    // server answer that way at all (OpenBot-Capabilities).
    for (const value of understood)
      expect(value?.split(" ")).toContain("computer-step-taken");
    // Every ask named the same step, so the server answered it from its own run of it.
    expect(bodies).toHaveLength(3);
    for (const body of bodies)
      expect(body).toEqual({
        ref: "e1",
        snapshotId: 1,
        threadId: "thread-1",
        toolCallId: "call-1",
      });
  });

  test("one cut off before it answered is not run again, and reads as not run", async () => {
    serverAnswering(409, {
      code: "COMPUTER_STEP_OUTCOME_UNKNOWN",
      detail:
        "This step was started once and stopped before it finished, so it may or may not have been done. Check before doing it again.",
    });

    const outcome = await callComputer("bot-1", "/click", { method: "POST" });

    expect(outcome.ok).toBe(false);
    expect(outcome.outcomeUnknown).toBe(true);
    // Not a refusal: nothing turned it away, so its step reads "Didn't run", never "Blocked".
    expect(outcome.refused).toBeUndefined();
    expect(outcome.staleRefs).toBeUndefined();
  });
});

describe("a computer still starting", () => {
  /*
   * A cold start that outlasted the server's wait for one request. The call asks again while the
   * computer comes up, for as long as a Bot's call waits for a start; the model is told the call did
   * nothing only once that is spent, and never as an ordinary failure, which it read as a computer
   * that was broken.
   */
  test("a computer that comes up after 100 s lets the call go through", async () => {
    const clock = fakeClock();
    const seen = coldComputer(clock, 100_000);

    const outcome = await callComputer(
      "bot-1",
      "/click",
      { method: "POST", body: { ref: "e1", snapshotId: 1 } },
      undefined,
      clock,
    );

    expect(outcome).toEqual({ ok: true, clicked: "e1" });
    // Asked again while it started, each time as a new request, and done once.
    expect(seen.asks).toBe(3);
    expect(seen.done).toBe(1);
    expect(clock.at).toBeGreaterThanOrEqual(100_000);
  });

  test("one that never comes up is reported as starting and not performed once the wait is spent", async () => {
    const clock = fakeClock();
    const seen = coldComputer(clock, Number.POSITIVE_INFINITY);

    const outcome = await callComputer(
      "bot-1",
      "/click",
      { method: "POST", body: { ref: "e1", snapshotId: 1 } },
      undefined,
      clock,
    );

    expect(outcome).toEqual({
      ok: false,
      starting: true,
      notPerformed: true,
      reason: STILL_STARTING,
    });
    expect(seen.done).toBe(0);
    // Not before the wait, and not long past it: the last ask is one request's wait.
    expect(clock.at).toBeGreaterThanOrEqual(COMPUTER_START_WAIT_MS);
    expect(clock.at).toBeLessThanOrEqual(COMPUTER_START_WAIT_MS + 45_000);
  });

  test("a Stop while it waits stops the call", async () => {
    const clock = fakeClock();
    coldComputer(clock, Number.POSITIVE_INFINITY);
    const stop = new AbortController();
    clock.pause = async () => {
      stop.abort();
    };

    const outcome = await callComputer(
      "bot-1",
      "/click",
      { method: "POST", body: { ref: "e1", snapshotId: 1 } },
      stop.signal,
      clock,
    );

    expect(outcome).toEqual({ ok: false, reason: "Stopped.", stopped: true });
  });

  test("an ordinary unavailable computer is not mistaken for one starting", async () => {
    serverAnswering(503, { error: "The computer did not respond." });

    const outcome = await callComputer("bot-1", "/click", { method: "POST" });

    expect(outcome.starting).toBeUndefined();
    expect(outcome.reason).toBe("The computer did not respond.");
  });
});

describe("a computer call the server refused", () => {
  test("a person holding the wheel is reported as that, not as stale refs", async () => {
    serverAnswering(409, {
      error: "A person has taken control of this computer.",
      humanHasControl: true,
    });

    const outcome = await callComputer("bot-1", "/click", { method: "POST" });

    expect(outcome.ok).toBe(false);
    expect(outcome.humanHasControl).toBe(true);
    // The instruction that must not be attached: it would send the Bot round again.
    expect(outcome.staleRefs).toBeUndefined();
    expect(outcome.reason).toBe("A person has taken control of this computer.");
  });

  test("a stale snapshot is still reported as stale refs", async () => {
    // The half that must not move. Losing this would park a Bot with genuinely stale refs waiting for
    // a person who is not coming.
    serverAnswering(409, { error: "Snapshot 3 is not the current one." });

    const outcome = await callComputer("bot-1", "/click", { method: "POST" });

    expect(outcome.ok).toBe(false);
    expect(outcome.staleRefs).toBe(true);
    expect(outcome.humanHasControl).toBeUndefined();
  });

  test("a policy refusal is neither", async () => {
    serverAnswering(403, {
      error: "That is not allowed here.",
      rule: 'url.host == "example.com"',
    });

    const outcome = await callComputer("bot-1", "/click", { method: "POST" });

    expect(outcome.refused).toBe(true);
    expect(outcome.staleRefs).toBeUndefined();
    expect(outcome.humanHasControl).toBeUndefined();
  });

  test("a computer that can't start is final, and says whether trying again may work", () => {
    const final = failedComputerCall(503, {
      error: "It stopped each time it started.",
      cantStart: true,
      reasonCode: "crash_loop",
      recoverable: false,
    });
    expect(final).toMatchObject({
      ok: false,
      cantStart: true,
      notPerformed: true,
      reasonCode: "crash_loop",
      recoverable: false,
    });
    expect(final.reason).toContain("Don't try it again");
    expect(final.reason).toContain("It stopped each time it started.");

    const retryable = failedComputerCall(503, {
      error: "It didn't come up in time.",
      cantStart: true,
      reasonCode: "start_timeout",
      recoverable: true,
    });
    expect(retryable).toMatchObject({
      ok: false,
      cantStart: true,
      notPerformed: true,
      reasonCode: "start_timeout",
      recoverable: true,
    });
    expect(retryable.reason).toContain(
      "Try again on its screen starts it afresh",
    );
  });
});
