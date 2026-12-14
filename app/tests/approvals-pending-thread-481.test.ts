import { expect, test } from "bun:test";
import {
  type ApprovalInboxData,
  pendingApprovalForThread,
} from "@/lib/approvals";

/*
 * #481 review v2: an approval the SERVER answers waits in the inbox, not on the agent.
 *
 * The screen already tells the Hermes card apart by its interrupt; the server's own approval stops
 * the run on an interrupt that stays on the agent after the person decides, so the inbox request is
 * the only honest answer to "is a card still open". This function is that answer.
 */
const inbox = (
  requests: Array<{ status: string; threadId: string }>,
): ApprovalInboxData =>
  ({
    enabled: true,
    requests: requests.map((request, index) => ({
      id: `request-${index}`,
      status: request.status,
      createdAt: "2026-11-24T12:00:00.000Z",
      decidedAt: null,
      action: { threadId: request.threadId },
    })),
    questions: [],
    rules: [],
    teamRules: [],
  }) as unknown as ApprovalInboxData;

const THREAD = "thread-481";

test("a pending request of this conversation waits", () => {
  expect(
    pendingApprovalForThread(
      inbox([{ status: "pending", threadId: THREAD }]),
      THREAD,
    ),
  ).toBe(true);
});

test("another conversation's request does not", () => {
  expect(
    pendingApprovalForThread(
      inbox([{ status: "pending", threadId: "thread-other" }]),
      THREAD,
    ),
  ).toBe(false);
});

test("a decided request does not wait", () => {
  for (const status of ["approved", "denied", "consumed", "completed"])
    expect(
      pendingApprovalForThread(inbox([{ status, threadId: THREAD }]), THREAD),
    ).toBe(false);
});

test("a blocked request is not a wait", () => {
  expect(
    pendingApprovalForThread(
      inbox([{ status: "blocked", threadId: THREAD }]),
      THREAD,
    ),
  ).toBe(false);
});

test("no inbox, or no request of this conversation, is no wait", () => {
  expect(pendingApprovalForThread(undefined, THREAD)).toBe(false);
  expect(
    pendingApprovalForThread(
      inbox([
        { status: "pending", threadId: "thread-other" },
        { status: "completed", threadId: THREAD },
      ]),
      THREAD,
    ),
  ).toBe(false);
});
