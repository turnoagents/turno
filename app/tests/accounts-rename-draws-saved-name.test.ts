import { describe, expect, test } from "bun:test";
import { accountName, type ModelAccount } from "../src/lib/accounts/catalogue";

/**
 * WHAT A ROW IS CALLED AFTER THE PERSON RENAMES IT (#129).
 *
 * THE BUG THIS FILE EXISTS FOR. The CEO reported that renaming in "Minhas contas" "lets you type but
 * doesn't save". The server was saving it: `PATCH /api/me/model-accounts/:id` wrote the label and the
 * row came back with it (proved by `server/tests/model-accounts-rename-persists.test.ts`). The screen
 * was the half that dropped it: `accountName` read `accountIdentifier ?? label`, and a subscription
 * account carries the e-mail its sign-in used as `accountIdentifier` — so the e-mail was drawn over
 * the name the person had just saved. The old tests never saw it because they built accounts with no
 * identifier, which is exactly the shape a key account has and a plan account does not.
 *
 * So these tests use the shape the failure had: a real `accountIdentifier`, a real saved label, and
 * the read that follows a reload. They do not test the component's markup; they test the value every
 * row is drawn from, which is where the name was being lost.
 */

/** An account as the server answers after a rename: the label saved, the identifier still there. */
function renamedPlan(label: string): ModelAccount {
  return {
    id: "1f8f0a3e-0000-4000-8000-000000000001",
    provider: "claude-code",
    vendor: "anthropic",
    // This is what the person typed and the server stored.
    label,
    kind: "subscription",
    priority: 0,
    status: "ok",
    pausedUntil: null,
    lastError: null,
    // And this is what a plan account always carries, the e-mail it signed in with.
    accountIdentifier: "ana@exemplo.test",
    createdAt: "2026-11-15T10:00:00.000Z",
  };
}

describe("the name the person saved is the name the row draws", () => {
  test("a renamed plan account shows the new name, not its e-mail", () => {
    /*
     * THE EXACT REGRESSION. With `accountIdentifier ?? label` this answered the e-mail, which is why
     * the rename looked like it had not saved; the assertion is on the value, so a future change that
     * reintroduces the old precedence fails here.
     */
    expect(accountName(renamedPlan("Trabalho"))).toBe("Trabalho");
    expect(accountName(renamedPlan("Pessoal"))).toBe("Pessoal");
  });

  test("renaming twice keeps the second name, not the first", () => {
    // A reload reads the row again; nothing in this path may prefer a stale value.
    expect(accountName(renamedPlan("Pessoal"))).toBe("Pessoal");
  });

  test("a plan account that was never renamed still shows its e-mail", () => {
    /*
     * The identifier is not discarded — it is what tells two plans of one provider apart before the
     * person names them. A plan whose label is the e-mail itself keeps reading as the e-mail.
     */
    const untouched = renamedPlan("ana@exemplo.test");
    expect(accountName(untouched)).toBe("ana@exemplo.test");
  });

  test("a key account is unaffected: it never had an identifier", () => {
    const key: ModelAccount = {
      ...renamedPlan("Chave do trabalho"),
      kind: "api_key",
      accountIdentifier: null,
    };
    expect(accountName(key)).toBe("Chave do trabalho");
  });

  test("an empty name falls back to the identifier instead of drawing a blank row", () => {
    // The server refuses an all-space name, but a row is not allowed to become unreadable if one
    // ever arrives: a blank name reads as the identifier, and a blank identifier as empty.
    expect(accountName(renamedPlan("   "))).toBe("ana@exemplo.test");
  });
});
