import { describe, expect, test } from "bun:test";
import { COMPUTER_START_WAIT_MS } from "@openbot/shared/computer-start";
import { failureFromConditions } from "../src/computer/sandbox";

/**
 * #740: a computer that can't start is a state with a reason and whether trying again may work,
 * not "starting" for ever.
 *
 * The conditions are the whole answer because the provider may not list pods; the start deadline is
 * the same wait a Bot's call gives a cold start. These cases pin what the screen and the model are
 * told, without a cluster.
 */
describe("why a computer can't start", () => {
  const now = 1_800_000_000_000;

  test("a crash loop is final, and says it stopped each time", () => {
    expect(
      failureFromConditions(
        [{ type: "Ready", status: "False", reason: "CrashLoopBackOff" }],
        now,
        now,
      ),
    ).toEqual({
      reasonCode: "crash_loop",
      reason: "It stopped each time it started.",
      recoverable: false,
    });
  });

  test("an image that cannot be pulled is final too", () => {
    expect(
      failureFromConditions(
        [{ type: "Ready", status: "False", reason: "ImagePullBackOff" }],
        now,
        now,
      )?.reasonCode,
    ).toBe("image_unavailable");
    expect(
      failureFromConditions(
        [{ type: "Ready", status: "False", reason: "ErrImagePull" }],
        now,
        now,
      )?.recoverable,
    ).toBe(false);
  });

  test("a disk it cannot write to is final, with its own reason", () => {
    expect(
      failureFromConditions(
        [{ type: "Ready", status: "False", reason: "NotWritable" }],
        now,
        now,
      ),
    ).toEqual({
      reasonCode: "not_writable",
      reason: "It can't write to its own disk.",
      recoverable: false,
    });
  });

  test("a cold start is not a failure before its deadline, and a timeout after it is recoverable", () => {
    expect(
      failureFromConditions(
        [{ type: "Ready", status: "False", reason: "ContainersNotReady" }],
        now,
        now + 30_000,
      ),
    ).toBeUndefined();
    expect(
      failureFromConditions(undefined, now, now + COMPUTER_START_WAIT_MS),
    ).toEqual({
      reasonCode: "start_timeout",
      reason: "It didn't come up in time.",
      recoverable: true,
    });
  });

  test("nothing said, and no conditions, is a start in progress", () => {
    expect(failureFromConditions(undefined, now, now + 1)).toBeUndefined();
    expect(failureFromConditions([], now, now + 1)).toBeUndefined();
  });
});
