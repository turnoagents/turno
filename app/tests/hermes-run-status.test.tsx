import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import {
  type HermesRunStatus,
  hermesRunStatusFromEvent,
  reduceHermesRunStatus,
  useHermesRunStatus,
  visibleHermesRunStatus,
  visibleTurnFailure,
} from "@/lib/copilot/hermes-run-status";
import type { AbstractAgent } from "@/lib/turno-chat";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function event(status: string, runId = "run-1") {
  return {
    name: "hermes.run.status",
    value: { status, hermesRunId: runId, sessionId: "session-1" },
  };
}

test("every bridge status is read, and nothing else is", () => {
  const statuses: HermesRunStatus[] = [
    "running",
    "waiting_approval",
    "completed",
    "cancelled",
    "failed",
    "timeout",
  ];
  for (const status of statuses)
    expect(hermesRunStatusFromEvent(event(status))?.status).toBe(status);
  expect(
    hermesRunStatusFromEvent({ name: "hermes.approval.requested", value: {} }),
  ).toBeNull();
  expect(hermesRunStatusFromEvent(event("lost"))).toBeNull();
  expect(
    hermesRunStatusFromEvent({ name: "hermes.run.status", value: {} }),
  ).toBeNull();
  expect(hermesRunStatusFromEvent(null)).toBeNull();
});

test("a terminal status is not undone, and repeats are dropped", () => {
  const running = { status: "running" as const, runKey: "run-1" };
  const cancelled = { status: "cancelled" as const, runKey: "run-1" };
  expect(reduceHermesRunStatus(running, running)).toBe(running);
  expect(reduceHermesRunStatus(running, cancelled)).toBe(cancelled);
  // A late "running" from the same run must not put the spinner back after Stop.
  expect(reduceHermesRunStatus(cancelled, running)).toBe(cancelled);
  expect(
    reduceHermesRunStatus(cancelled, { status: "completed", runKey: "run-1" }),
  ).toEqual({ status: "completed", runKey: "run-1" });
  // A new run of the same turn does start working again.
  expect(
    reduceHermesRunStatus(cancelled, { status: "running", runKey: "run-2" }),
  ).toEqual({ status: "running", runKey: "run-2" });
});

test("a stop shows Cancelled until a terminal status says otherwise", () => {
  expect(visibleHermesRunStatus(true, "running")).toBe("cancelled");
  expect(visibleHermesRunStatus(true, "waiting_approval")).toBe("cancelled");
  expect(visibleHermesRunStatus(false, "running")).toBe("running");
  // A Bot that is not on the Hermes bridge reports no status, and its stop is still a stop (#380).
  expect(visibleHermesRunStatus(true, null)).toBe("cancelled");
  expect(visibleHermesRunStatus(false, null)).toBeNull();
  // A run that finished before the stop reached it is the truth.
  expect(visibleHermesRunStatus(true, "completed")).toBe("completed");
});

test("a stop's abort sentence is not drawn twice", () => {
  expect(
    visibleTurnFailure("The operation was aborted.", "cancelled"),
  ).toBeNull();
  expect(visibleTurnFailure("The scenario run failed.", "failed")).toBe(
    "The scenario run failed.",
  );
  expect(visibleTurnFailure("The operation was aborted.", null)).toBe(
    "The operation was aborted.",
  );
  expect(visibleTurnFailure(null, "cancelled")).toBeNull();
});

/** A stand-in for the SDK agent: a subscriber the test can fire custom events at. */
type Listener = {
  onCustomEvent?: (params: unknown) => void;
  onRunStartedEvent?: (params: unknown) => void;
  onRunFinishedEvent?: (params: unknown) => void;
  onRunErrorEvent?: (params: unknown) => void;
  onRunFailed?: (params: unknown) => void;
};

function fakeAgent() {
  const listeners: Listener[] = [];
  let unsubscribed = 0;
  const agent = {
    subscribe(listener: Listener) {
      listeners.push(listener);
      return { unsubscribe: () => (unsubscribed += 1) };
    },
  } as unknown as Pick<AbstractAgent, "subscribe">;
  const fire = (payload: unknown) => {
    for (const listener of listeners) listener.onCustomEvent?.(payload);
  };
  const fireCallback = (name: keyof Listener, params: unknown) => {
    for (const listener of listeners) listener[name]?.(params);
  };
  return { agent, fire, fireCallback, unsubscribed: () => unsubscribed };
}

function Probe({ agent }: { agent: Pick<AbstractAgent, "subscribe"> }) {
  const status = useHermesRunStatus(agent);
  return <output data-testid="status">{status ?? "none"}</output>;
}

test("the hook follows the events and lets go of the subscription", async () => {
  const { agent, fire, unsubscribed } = fakeAgent();
  const view = render(<Probe agent={agent} />);
  const shown = () => view.getByTestId("status").textContent;

  expect(shown()).toBe("none");
  act(() => fire({ event: event("running") }));
  await waitFor(() => expect(shown()).toBe("running"));
  act(() => fire({ event: event("waiting_approval") }));
  await waitFor(() => expect(shown()).toBe("waiting_approval"));
  act(() => fire({ event: event("cancelled") }));
  await waitFor(() => expect(shown()).toBe("cancelled"));
  // The same run must not go back to working after the stop.
  fire({ event: event("running") });
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(shown()).toBe("cancelled");

  view.unmount();
  expect(unsubscribed()).toBe(1);
  // Firing after unmount changes nothing and warns at nothing.
  fire({ event: event("running", "run-2") });
});

test("a replayed stop settles on cancelled, and a timeout on timed out", async () => {
  const first = fakeAgent();
  const view = render(<Probe agent={first.agent} />);
  const shown = () => view.getByTestId("status").textContent;
  act(() => first.fire({ event: event("running") }));
  await waitFor(() => expect(shown()).toBe("running"));
  act(() =>
    first.fireCallback("onRunErrorEvent", {
      event: {
        type: "RUN_ERROR",
        code: "agent_error",
        message: "The operation was aborted.",
      },
    }),
  );
  await waitFor(() => expect(shown()).toBe("cancelled"));
  view.unmount();

  const second = fakeAgent();
  const secondView = render(<Probe agent={second.agent} />);
  const secondShown = () => secondView.getByTestId("status").textContent;
  act(() => second.fire({ event: event("running") }));
  await waitFor(() => expect(secondShown()).toBe("running"));
  act(() =>
    second.fireCallback("onRunErrorEvent", {
      event: { type: "RUN_ERROR", code: "timeout", message: "Too long." },
    }),
  );
  await waitFor(() => expect(secondShown()).toBe("timeout"));
});

test("a finished run settles completed or cancelled, but only for Hermes", async () => {
  const hermes = fakeAgent();
  const view = render(<Probe agent={hermes.agent} />);
  act(() => hermes.fire({ event: event("running") }));
  act(() =>
    hermes.fireCallback("onRunFinishedEvent", {
      event: { type: "RUN_FINISHED", outcome: { type: "cancelled" } },
    }),
  );
  await waitFor(() =>
    expect(view.getByTestId("status").textContent).toBe("cancelled"),
  );
  view.unmount();

  const other = fakeAgent();
  const otherView = render(<Probe agent={other.agent} />);
  act(() =>
    other.fireCallback("onRunFinishedEvent", {
      event: { type: "RUN_FINISHED", outcome: { type: "success" } },
    }),
  );
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(otherView.getByTestId("status").textContent).toBe("none");
});

test("a stopped run of any Bot settles cancelled, a finished one stays quiet, and the next run clears it", async () => {
  const other = fakeAgent();
  const view = render(<Probe agent={other.agent} />);
  act(() =>
    other.fireCallback("onRunFinishedEvent", {
      event: { type: "RUN_FINISHED", outcome: { type: "cancelled" } },
    }),
  );
  await waitFor(() =>
    expect(view.getByTestId("status").textContent).toBe("cancelled"),
  );
  // A new run of the same Bot is not the stopped one any more.
  act(() =>
    other.fireCallback("onRunStartedEvent", {
      event: { type: "RUN_STARTED", runId: "second" },
    }),
  );
  await waitFor(() =>
    expect(view.getByTestId("status").textContent).toBe("none"),
  );
});
