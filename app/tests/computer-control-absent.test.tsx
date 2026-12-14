import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { COMPUTER_NOT_RUNNING } from "@openbot/shared/computer-control";
import { cleanup, render, waitFor } from "@testing-library/react";
import { useComputerControl } from "@/lib/computers/use-control";

/**
 * A Bot with no computer is asked once, not twice a second.
 *
 * Seen by the Atlas on the review copy (#102): opening a conversation with a Bot that has no
 * computer made `GET /api/computers/<bot>/control` every ~0.5 s, each answer a 404, for as long as
 * the conversation was open — network, CPU and a console line each time, to learn an answer that had
 * not changed. A 404 is the server saying "there is no such computer", which is a fact, not a
 * hiccup: the poll stops. A computer that arrives later is picked up again.
 */

const originalFetch = globalThis.fetch;
beforeAll(() => {
  GlobalRegistrator.register();
});
afterEach(async () => {
  cleanup();
  /*
   * A tick of the previous test's interval can land during the next one: cleanup unsubscribes, but a
   * read already in flight, or one queued on the same millisecond, still calls fetch. A moment here
   * lets it finish against the fetch it was made for, before the next test installs its own.
   */
  await new Promise((done) => setTimeout(done, 50));
  globalThis.fetch = originalFetch;
});
afterAll(() => {
  GlobalRegistrator.unregister();
});

const HUMAN = {
  holder: "human",
  since: new Date(0).toISOString(),
  requested: false,
};

/**
 * Draws the hook and counts the control reads, answering each with `status`.
 *
 * Each test names its own Bot: a control store lives per Bot id, in a module map that outlives the
 * cleanup between tests, and a store already marked absent would answer nothing at all.
 */
function watching(status: number, computerId: string) {
  let reads = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    // Only the control read counts: the hook also asks who is signed in, and that is not a poll.
    if (!String(input).endsWith("/control"))
      return Response.json({ user: null });
    reads += 1;
    return status === 200
      ? Response.json(HUMAN)
      : new Response(null, { status });
  }) as typeof fetch;
  function Probe() {
    useComputerControl(computerId);
    return null;
  }
  render(<Probe />);
  return () => reads;
}

test("a 404 stops the poll instead of asking again every second", async () => {
  const reads = watching(404, "agent-404-poll");
  /*
   * Two reads on the way in are expected and are not the bug: React's development double-invocation
   * subscribes, unsubscribes and subscribes again, and the first ask belongs to that. What matters is
   * that the count stops here.
   */
  await waitFor(() => expect(reads()).toBeGreaterThan(0));
  const settled = reads();
  /*
   * Four seconds is four ticks of the old interval. Waiting past all of them is what makes this a
   * proof: with the bug the count kept climbing, one per second, for as long as the test watched.
   */
  await new Promise((done) => setTimeout(done, 4000));
  expect(reads()).toBe(settled);
}, 20_000);

test("a 404 is absence, not a reconnection problem", async () => {
  let reads = 0;
  globalThis.fetch = (async () => {
    reads += 1;
    return new Response(null, { status: 404 });
  }) as unknown as typeof fetch;
  const seen: Array<string | null> = [];
  function Probe() {
    const { problem, reconnecting, absent } = useComputerControl("agent-404");
    seen.push(problem ?? (reconnecting ? "reconnecting" : null));
    return <p>{absent ? "absent" : "here"}</p>;
  }
  const view = render(<Probe />);
  await waitFor(() => expect(view.container.textContent).toBe("absent"));
  // Nothing is being retried, so nothing says it is trying to reach anything.
  expect(seen).not.toContain("reconnecting");
  expect(reads).toBeGreaterThan(0);
});

test("a computer that arrives later is picked up again", async () => {
  /*
   * The other half of the behaviour: stopping on 404 must not mean never looking again. A read that
   * answers when something asks again restarts the poll — which is what a screen opening the panel,
   * or the computer's own status turning on, does.
   */
  let absent = true;
  let reads = 0;
  globalThis.fetch = (async () => {
    reads += 1;
    return absent ? new Response(null, { status: 404 }) : Response.json(HUMAN);
  }) as unknown as typeof fetch;
  let refresh: (() => Promise<void>) | undefined;
  const holders: Array<string | null> = [];
  function Probe() {
    const state = useComputerControl("agent-later");
    refresh = state.refresh;
    holders.push(state.control?.holder ?? null);
    return null;
  }
  render(<Probe />);
  await waitFor(() => expect(reads).toBeGreaterThan(0));

  // The computer exists now; something that knows it asks again.
  absent = false;
  await refresh?.();
  await waitFor(() => expect(holders.at(-1)).toBe("human"));
}, 20_000);

test("a read that fails for another reason keeps asking, as it did", async () => {
  /*
   * The poll is one second, so the proof is that a second ask arrives at all: with the 404 rule
   * applied to every failure, a computer that is merely unreachable would stop being asked about and
   * never come back.
   */
  const reads = watching(502, "agent-502-poll");
  await waitFor(() => expect(reads()).toBeGreaterThan(1), { timeout: 5000 });
}, 20_000);

test("the server's code stops the poll even when the sentence changes", async () => {
  /*
   * The review copy answered 503 "The Bot's computer isn't running." — the route exists and the
   * computer is simply not up (#102). That is the same fact as a 404 for the purpose of asking: this
   * second, there is nothing to talk to. The code, not the English sentence, is the contract: a
   * translated or reworded sentence must not bring the twice-a-second read back.
   */
  let reads = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (!String(input).endsWith("/control"))
      return Response.json({ user: null });
    reads += 1;
    return Response.json(
      {
        error: "O computador do agent não está ligado.",
        code: COMPUTER_NOT_RUNNING,
      },
      { status: 503 },
    );
  }) as unknown as typeof fetch;
  function Probe() {
    const { absent } = useComputerControl("agent-503-code");
    return <p>{absent ? "absent" : "here"}</p>;
  }
  const view = render(<Probe />);
  await waitFor(() => expect(view.container.textContent).toBe("absent"));
  const settled = reads;
  await new Promise((done) => setTimeout(done, 3000));
  expect(reads).toBe(settled);
}, 20_000);

test("an older server that only sends the sentence still stops the poll", async () => {
  /*
   * The sentence came first (#102). A deployment not yet on the code keeps working, so the poll
   * does not return while the two halves are being rolled out.
   */
  let reads = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (!String(input).endsWith("/control"))
      return Response.json({ user: null });
    reads += 1;
    return Response.json(
      { error: "The agent's computer isn't running." },
      { status: 503 },
    );
  }) as unknown as typeof fetch;
  function Probe() {
    const { absent } = useComputerControl("agent-503-sentence");
    return <p>{absent ? "absent" : "here"}</p>;
  }
  const view = render(<Probe />);
  await waitFor(() => expect(view.container.textContent).toBe("absent"));
  const settled = reads;
  await new Promise((done) => setTimeout(done, 3000));
  expect(reads).toBe(settled);
}, 20_000);

test("a 503 that is not 'no computer' backs off instead of stopping or stacking reads", async () => {
  /*
   * The distinction the rule rests on: only "there is nothing there to talk to" stops the poll. A
   * 503 that names something else — a gateway down, a bad configuration — is exactly the state that
   * may recover, but it is also the read that held a connection. It waits the settled pace; it does
   * not stop, and it does not ask again every second (#694).
   */
  let reads = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (!String(input).endsWith("/control"))
      return Response.json({ user: null });
    reads += 1;
    return Response.json(
      { error: "The gateway is unavailable.", code: "gateway_unavailable" },
      { status: 503 },
    );
  }) as unknown as typeof fetch;
  function Probe() {
    useComputerControl("agent-503-other");
    return null;
  }
  render(<Probe />);
  await waitFor(() => expect(reads).toBe(1), { timeout: 5000 });
  // One second later it is still the same read, not another one; the next comes at the settled pace.
  await Bun.sleep(1_500);
  expect(reads).toBe(1);
}, 20_000);
