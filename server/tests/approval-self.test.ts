import { describe, expect, test } from "bun:test";
import {
  refuseSelfApproval,
  selfApprovalRefusal,
} from "../src/approvals/self-approval";
import { ApprovalRefusedError } from "../src/approvals/types";

/**
 * #123/#125 four eyes: the person who asked does not approve their own request.
 *
 * The exemption is the administrator, and it is the whole reason the rule can exist: a
 * single-user deployment makes that person its admin, so their Bot still has an answer. In a team, a
 * member's own request needs somebody else — which is what an approval is for.
 */

describe("#123/#125 — who asked does not decide", () => {
  test("the requester who is not an admin is refused", () => {
    const refusal = selfApprovalRefusal({
      requesterId: "person-1",
      decider: { id: "person-1", role: "user" },
    });
    expect(refusal).toContain("somebody else has to approve");
  });

  test("an admin deciding their own request is allowed, so one person stays usable", () => {
    const refusal = selfApprovalRefusal({
      requesterId: "person-1",
      decider: { id: "person-1", role: "admin" },
    });
    expect(refusal).toBeNull();
  });

  test("somebody else deciding is allowed", () => {
    expect(
      selfApprovalRefusal({
        requesterId: "person-1",
        decider: { id: "person-2", role: "user" },
      }),
    ).toBeNull();
  });

  test("a row with no requester — an older approval, or no person at all — is not refused", () => {
    expect(
      selfApprovalRefusal({
        requesterId: null,
        decider: { id: "person-1", role: "user" },
      }),
    ).toBeNull();
  });

  test("the throwing form refuses with the same sentence", () => {
    expect(() =>
      refuseSelfApproval({
        requesterId: "person-1",
        decider: { id: "person-1", role: "user" },
      }),
    ).toThrow(ApprovalRefusedError);
    expect(() =>
      refuseSelfApproval({
        requesterId: "person-1",
        decider: { id: "person-1", role: "admin" },
      }),
    ).not.toThrow();
  });

  test("no decider means the caller did not identify a person, and nothing is refused", () => {
    expect(() =>
      refuseSelfApproval({ requesterId: "person-1", decider: undefined }),
    ).not.toThrow();
  });
});
