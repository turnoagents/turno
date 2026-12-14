import { expect, test } from "bun:test";
import { inviteErrorKey } from "@/lib/people/invite-error";

test("an open invitation gets a sentence, not the route's code", () => {
  expect(inviteErrorKey("invitation_open")).toBe(
    "An invitation is already open for this email.",
  );
});

test("an unknown code is left for the dialog to decide", () => {
  expect(inviteErrorKey("person_exists")).toBeNull();
  expect(inviteErrorKey(undefined)).toBeNull();
});
