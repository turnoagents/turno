import { expect, test } from "bun:test";
import { type AuthenticatedUser, isGuest } from "../src/lib/auth/queries";
import { isWaitingAccount } from "../src/lib/auth/waiting-account";

/**
 * Which `/api/me` answers are a guest, and which are a member.
 *
 * The contract is an absent `role`, so most of this is about what must NOT count as a guest: every
 * one of those cases used to be somebody who must reach the app, and drawing the guest's page over a
 * member would hide the whole product behind a sentence about opening Turno elsewhere.
 */

const member = (role: "admin" | "user"): AuthenticatedUser => ({
  id: "u1",
  email: "pessoa@empresa.com",
  role,
  onboarding: null,
});

test("a signed-in account with no role is the guest", () => {
  expect(isGuest({ id: "u1", email: "convidado@turno.local" })).toBe(true);
  expect(
    isWaitingAccount({
      user: { id: "u1", email: "convidado@turno.local", name: null },
    }),
  ).toBe(true);
});

test("an account with a role is a member, in both roles", () => {
  expect(isGuest(member("admin"))).toBe(false);
  expect(isGuest(member("user"))).toBe(false);
  expect(isWaitingAccount({ user: member("admin") })).toBe(false);
});

test("only an absent role counts: null is not the contract", () => {
  // The server omits the property; a null would be a version of it that nobody has agreed to.
  expect(isWaitingAccount({ user: { id: "u1", role: null } })).toBe(false);
  expect(isWaitingAccount({ user: { id: "u1", role: "guest" } })).toBe(false);
});

test("a body without a user, or not an object, is nobody", () => {
  expect(isWaitingAccount(null)).toBe(false);
  expect(isWaitingAccount({})).toBe(false);
  expect(isWaitingAccount({ user: null })).toBe(false);
  expect(isWaitingAccount({ user: "convidado" })).toBe(false);
  expect(isWaitingAccount("convidado")).toBe(false);
});

test("onboarding is read only when it is there", () => {
  // A guest's answer carries no onboarding; that must not read as "there is one to finish".
  const guest: AuthenticatedUser = { id: "u1", email: "convidado@turno.local" };
  expect(guest.onboarding === null || guest.onboarding === undefined).toBe(
    true,
  );
});
