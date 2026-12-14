import { expect, test } from "bun:test";
import {
  privateServerHiddenFrom,
  privateServerHiddenFromBot,
} from "../src/plugins/visibility";

/*
 * Sentinel check for task 101, item 5 (#810): the two P3 warnings were about a member seeing
 * the owner's "Only me" server and an external run reaching it without a credential.
 *
 * The integration test covers the listing and the external call. These guards are the shape the
 * call path uses; a member is hidden, the owner is not, and a Bot owned by anyone else is hidden.
 */
test("a private server is hidden from another person but not from its owner", () => {
  const server = { visibility: "private", ownerUserId: "alice" };
  expect(privateServerHiddenFrom(server, "bob")).toBe(true);
  expect(privateServerHiddenFrom(server, "alice")).toBe(false);
  expect(privateServerHiddenFrom(server, "")).toBe(true);
});

test("a private server is hidden from a Bot owned by another person", () => {
  const server = { visibility: "private", ownerUserId: "alice" };
  expect(privateServerHiddenFromBot(server, "alice")).toBe(false);
  expect(privateServerHiddenFromBot(server, "bob")).toBe(true);
  expect(privateServerHiddenFromBot(server, null)).toBe(true);
});

test("a public server is visible to everyone", () => {
  const server = { visibility: "public", ownerUserId: "alice" };
  expect(privateServerHiddenFrom(server, "bob")).toBe(false);
  expect(privateServerHiddenFromBot(server, "bob")).toBe(false);
});
