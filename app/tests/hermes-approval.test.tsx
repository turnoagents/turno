import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { OPENBOT_WAITING_METADATA } from "@openbot/shared/waiting";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import {
  type HermesApproval,
  HermesApprovalCard,
  hermesApproval,
} from "@/lib/copilot/hermes-approval";
import { releaseServerOwnedInterrupts } from "@/lib/copilot/server-owned-interrupts";
import type { Interrupt } from "@/lib/turno-chat";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const approval: HermesApproval = {
  runId: "run-1",
  promptId: "prompt-1",
  command: "rm -rf /tmp/hermes-approval-dir",
  description: "delete in root path",
  choices: ["once", "session", "always", "deny"],
};

const interrupt = {
  id: "prompt-1",
  reason: "human_input",
  message: "Hermes is waiting for approval to run a tool.",
  metadata: { hermes: approval },
} as unknown as Interrupt;

test("only an interrupt carrying metadata.hermes becomes an approval", () => {
  expect(hermesApproval(interrupt)?.command).toBe(approval.command);
  expect(
    hermesApproval({
      id: "other",
      reason: "human_input",
      metadata: { openbot: { waiting: true } },
    } as unknown as Interrupt),
  ).toBeNull();
  expect(hermesApproval(null)).toBeNull();
});

test("the card sends the chosen choice once and holds while it is in flight", async () => {
  let release: (() => void) | undefined;
  const resolve = mock(
    () =>
      new Promise<void>((done) => {
        release = done;
      }),
  );
  const view = render(
    <HermesApprovalCard approval={approval} resolve={resolve} />,
  );

  expect(view.getByText("Approve a command?")).toBeTruthy();
  expect(view.getByText(approval.command)).toBeTruthy();

  fireEvent.click(view.getByRole("button", { name: "Allow once" }));
  expect(resolve).toHaveBeenCalledTimes(1);
  expect(resolve).toHaveBeenCalledWith({ choice: "once" });
  expect(
    (view.getByRole("button", { name: "Sending…" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);

  // A second press while the first is in flight must not send a second resume.
  fireEvent.click(view.getByRole("button", { name: "Sending…" }));
  expect(resolve).toHaveBeenCalledTimes(1);

  await act(async () => {
    release?.();
  });
  await waitFor(() => {
    expect(view.getByText("Approved")).toBeTruthy();
    expect(view.getByText("Allowed once")).toBeTruthy();
    expect(view.getByText(approval.command)).toBeTruthy();
  });
  expect(view.queryByRole("button", { name: "Allow once" })).toBeNull();
});

test("a failed resume is said out loud and can be tried again", async () => {
  const resolve = mock(async () => {
    throw new Error("Couldn't reach the agent. Try again.");
  });
  const view = render(
    <HermesApprovalCard approval={approval} resolve={resolve} />,
  );

  fireEvent.click(view.getByRole("button", { name: "Allow once" }));
  await waitFor(() => {
    expect(view.getByText("Couldn't reach the agent. Try again.")).toBeTruthy();
  });
  expect(view.queryByText("Approved")).toBeNull();
  expect(
    (view.getByRole("button", { name: "Allow once" }) as HTMLButtonElement)
      .disabled,
  ).toBe(false);

  fireEvent.click(view.getByRole("button", { name: "Allow once" }));
  await waitFor(() => expect(resolve).toHaveBeenCalledTimes(2));
  await waitFor(() => {
    expect(view.getByText("Couldn't reach the agent. Try again.")).toBeTruthy();
  });
});

test("denying says so once, without repeating the word", async () => {
  const resolve = mock(async () => undefined);
  const view = render(
    <HermesApprovalCard approval={approval} resolve={resolve} />,
  );

  fireEvent.click(view.getByText("Deny", { exact: true }));
  await waitFor(() =>
    expect(view.getByRole("button", { name: "Deny" })).toBeTruthy(),
  );
  fireEvent.click(view.getByRole("button", { name: "Deny" }));

  await waitFor(() => {
    expect(view.getAllByText("Denied")).toHaveLength(1);
    expect(view.getByText("Nothing was run")).toBeTruthy();
  });
  expect(resolve).toHaveBeenCalledWith({ choice: "deny" });
});

test("a Hermes answer is not released as a server-owned interrupt", () => {
  const agent = {
    pendingInterrupts: [
      interrupt,
      {
        id: "server-owned",
        reason: "human_input",
        metadata: { [OPENBOT_WAITING_METADATA]: { kind: "approval" } },
      },
    ],
  };

  releaseServerOwnedInterrupts(agent);

  expect(agent.pendingInterrupts.map((each) => each.id)).toEqual(["prompt-1"]);
});
