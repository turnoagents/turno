import { expect, test } from "bun:test";
import {
  displayToolCallId,
  resolveKnownToolCallId,
} from "@openbot/shared/tool-call-identity";

test("aliases resolve only against an exact pair known from the run journal", () => {
  const second = { runId: "run-2", toolCallId: "call_1" };
  expect(resolveKnownToolCallId(displayToolCallId(second), [second])).toEqual(
    second,
  );
  expect(
    resolveKnownToolCallId("provider~rnot-a-run", [second]),
  ).toBeUndefined();
  expect(resolveKnownToolCallId("call_1~rrun-2", [])).toBeUndefined();
  expect(
    resolveKnownToolCallId(displayToolCallId(second), [
      second,
      { runId: "run-3", toolCallId: displayToolCallId(second) },
    ]),
  ).toBeUndefined();
  expect(
    resolveKnownToolCallId(displayToolCallId(second), [second, second]),
  ).toBeUndefined();
});
