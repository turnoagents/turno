import { describe, expect, test } from "bun:test";
import {
  claudeAccountBelongsTo,
  createClaudeCodeAccounts,
} from "../src/agents/claude-code";

/**
 * The Bot side of the owner lock (B4 — #7).
 *
 * The screen is not the authority. When a Bot's saved pick names a Claude account, the server checks
 * that the account belongs to the Bot's OWN owner before it writes a profile, and a profile is only
 * ever pointed at folders it may use. Without this a person could type another person's account id
 * into their own Bot and spend that subscription.
 *
 * The same rule is applied where the Bot is built (`index.ts`): a pick that is not the owner's is
 * logged as `hermes-claude-account-refused` and the Bot keeps the deployment's model. The check here
 * is what `index.ts` calls, so this file pins the two answers it relies on.
 */

describe("a Bot may only use its owner's Claude account", () => {
  test("the owner's account is the only one a pick resolves", async () => {
    const accounts = createClaudeCodeAccounts({
      home: `/tmp/openbot-b4-owner-${process.pid}`,
      executable: "",
      path: process.env.PATH,
    });
    // Neither person has one yet: every pick is refused, for either owner.
    expect((await accounts.list("alice")).accounts).toEqual([]);
    expect((await accounts.list("bob")).accounts).toEqual([]);

    // Nothing here reaches a CLI: `add` only writes the list and the folders.
    const alice = await accounts.add("alice", "Da Alice");
    const bob = await accounts.add("bob", "Do Bob");

    const isOwner = async (ownerUserId: string, accountId: string) =>
      (await accounts.list(ownerUserId)).accounts.some(
        (account) => account.id === accountId,
      );

    expect(await isOwner("alice", alice.id)).toBe(true);
    expect(await isOwner("alice", bob.id)).toBe(false);
    expect(await isOwner("bob", bob.id)).toBe(true);
    expect(await isOwner("bob", alice.id)).toBe(false);
    // An account nobody owns is nobody's.
    expect(await isOwner("alice", "00000000-0000-4000-8000-000000000000")).toBe(
      false,
    );

    // And the folders a resolved pick hands the profile are that account's, never a shared one.
    expect(accounts.dirs(alice.id).auth).not.toBe(accounts.dirs(bob.id).auth);
    expect(accounts.dirs(alice.id).home).not.toBe(accounts.dirs(bob.id).home);
  });

  test("the rule the server refuses a pick with", () => {
    expect(claudeAccountBelongsTo("alice", "alice")).toBe(true);
    // Somebody else's account, no account at all, and no known owner: all refused.
    expect(claudeAccountBelongsTo("alice", "bob")).toBe(false);
    expect(claudeAccountBelongsTo("bob", "alice")).toBe(false);
    expect(claudeAccountBelongsTo("alice", null)).toBe(false);
    expect(claudeAccountBelongsTo(null, "alice")).toBe(false);
    expect(claudeAccountBelongsTo("alice", undefined)).toBe(false);
    expect(claudeAccountBelongsTo("", "")).toBe(false);
  });
});
