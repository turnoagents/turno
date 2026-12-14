import { expect, test } from "bun:test";
import { offersCarryOn } from "@/lib/copilot/stopped-turn";

/*
 * #707: the notice for a turn the server accepted offers Carry on, even when it is not one of the
 * cut-off notices; a message that never left the browser does not.
 */
test("a cut-off notice always offers Carry on", () => {
  expect(
    offersCarryOn({
      notice: "The turn stopped.",
      cutOff: true,
      started: false,
    }),
  ).toBe(true);
});

test("an accepted turn's failure notice offers Carry on", () => {
  expect(
    offersCarryOn({
      notice: "OpenBot lost touch with the Bot.",
      cutOff: false,
      started: true,
    }),
  ).toBe(true);
});

test("a message that never left the browser has nothing to carry on", () => {
  expect(
    offersCarryOn({ notice: "Not sent.", cutOff: false, started: false }),
  ).toBe(false);
});

test("no notice, no Carry on", () => {
  expect(offersCarryOn({ notice: null, cutOff: false, started: true })).toBe(
    false,
  );
});

test("a model refusal offers Retry, not Carry on (#720)", () => {
  expect(
    offersCarryOn({
      notice: "This model isn't in your account's plan.",
      cutOff: false,
      started: true,
      code: "provider_model_not_in_plan",
    }),
  ).toBe(false);
});

test("a spending-limit refusal is not a model refusal and keeps Carry on", () => {
  expect(
    offersCarryOn({
      notice: "The spending limit was reached.",
      cutOff: false,
      started: true,
      code: "spending_limit_run",
    }),
  ).toBe(true);
});

test("a provider that was down keeps Carry on: the turn was accepted (#422, #720)", () => {
  expect(
    offersCarryOn({
      notice: "The provider is unavailable right now.",
      cutOff: false,
      started: true,
      code: "provider_unavailable",
    }),
  ).toBe(true);
});
