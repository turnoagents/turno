import { describe, expect, test } from "bun:test";
import { companyHasOnePerson } from "../src/people/alone";
import type { PeopleStore } from "../src/people/store";

/**
 * The attacks the #234 company check closes, kept as passing tests so a later change does
 * not quietly reopen them.
 *
 * The criterion is a count of rows in `users`, not sessions or invitations. A revoked
 * person keeps the row (`revoke` writes the deny list; it does not delete), so a company
 * that ever had a second person stays "not alone" — the safe side. A pending invitation
 * is not a row and is not counted; that is not a way to run a second person, because the
 * invitee has no account and no session until they accept, and accepting creates the row.
 */
const person = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  email: `${id}@turno.local`,
  name: id,
  image: null,
  role: "user" as const,
  providers: ["credential"],
  lastSignedInAt: null,
  revoked: false,
  configuredAdmin: false,
  ...extra,
});

const store = (people: ReturnType<typeof person>[]) =>
  ({
    list: async () => ({ people, nextCursor: null }),
  }) as unknown as Pick<PeopleStore, "list">;

describe("the company count the shared computer relies on", () => {
  test("a revoked second person still counts, so the row cannot be hidden by revoking", async () => {
    const alone = await companyHasOnePerson(
      store([person("a"), person("b", { revoked: true })]),
    );
    expect(alone).toBe(false);
  });

  test("a pending invitation is not a person and cannot run, so one row is still one person", async () => {
    // The invitation lives in `people_invitations`, not `users`; the invitee has no
    // session until acceptance, and acceptance inserts the row that makes this false.
    const alone = await companyHasOnePerson(store([person("a")]));
    expect(alone).toBe(true);
  });

  test("a second row anywhere in the deployment counts, so a second company cannot hide", async () => {
    const alone = await companyHasOnePerson(
      store([person("a"), person("other-company-b")]),
    );
    expect(alone).toBe(false);
  });
});
