import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { githubRepositories } from "../src/identity/github-repositories";

/**
 * Whose GitHub the settings page reads, and what it says when the person has none.
 *
 * TWO PEOPLE: the endpoint is not an administrator view. It answers for the session's own person,
 * because the token it spends is that person's (`githubUserToken(actorId)` in app.ts), and there is
 * no argument by which a caller could name somebody else. The way this can fail is a shared or
 * cached answer, which two accounts in one process would show — so the first case reads both.
 *
 * NO CONNECTION: a person who has not linked GitHub gets `installed: false` and the install control,
 * never an error and never somebody else's list.
 *
 * READS ONLY: the module must never write. It has one call shape — a GET to two read endpoints —
 * and the last case pins that, because a settings screen that changes what it reads is a bug.
 */

/** A GitHub that answers per token, so a shared read would be visible. */
function githubByToken(tables: Record<string, Record<string, unknown>>) {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const token = String(
      (init?.headers as Record<string, string>)?.Authorization ?? "",
    ).replace(/^Bearer /, "");
    const table = tables[token];
    if (!table) return new Response("refused", { status: 401 });
    const path = new URL(String(url)).pathname;
    // Longest match first: `/user/installations` starts with `/user`.
    const key = Object.keys(table)
      .filter((candidate) => path.startsWith(candidate))
      .sort((a, b) => b.length - a.length)[0];
    return key
      ? Response.json(table[key])
      : new Response("no", { status: 404 });
  }) as unknown as typeof fetch;
}

function installationsFor(login: string, id: number, repos: string[]) {
  return {
    "/user": { login, avatar_url: null },
    "/user/installations": {
      total_count: 1,
      installations: [{ id, account: { login, avatar_url: null } }],
    },
    [`/user/installations/${id}/repositories`]: {
      total_count: repos.length,
      repositories: repos.map((full_name) => ({ full_name, private: true })),
    },
  } satisfies Record<string, unknown>;
}

describe("whose GitHub the page reads", () => {
  test("two people see their own installations, and neither sees the other's", async () => {
    const fetchImpl = githubByToken({
      ghu_ada: installationsFor("ada", 1, ["ada/app"]),
      ghu_bob: installationsFor("bob", 2, ["bob/secret"]),
    });

    const ada = await githubRepositories({
      accessToken: "ghu_ada",
      appSlug: "turnogit",
      fetchImpl,
    });
    const bob = await githubRepositories({
      accessToken: "ghu_bob",
      appSlug: "turnogit",
      fetchImpl,
    });

    expect(ada.account?.login).toBe("ada");
    expect(ada.repositories.map((r) => r.fullName)).toEqual(["ada/app"]);
    expect(bob.account?.login).toBe("bob");
    expect(bob.repositories.map((r) => r.fullName)).toEqual(["bob/secret"]);
  });

  test("a token GitHub refuses is 'not installed', with the install control", async () => {
    const refused = await githubRepositories({
      accessToken: "ghu_unknown",
      appSlug: "turnogit",
      fetchImpl: githubByToken({}),
    });
    expect(refused).toMatchObject({
      installed: false,
      repositories: [],
      installUrl: "https://github.com/apps/turnogit/installations/new",
    });
  });

  test("the same call twice, with the same data, is the same answer with no duplicate", async () => {
    const fetchImpl = githubByToken({
      ghu_ada: installationsFor("ada", 1, ["ada/app", "ada/other"]),
    });
    const call = () =>
      githubRepositories({
        accessToken: "ghu_ada",
        appSlug: "turnogit",
        fetchImpl,
      });
    const first = await call();
    const second = await call();
    expect(second).toEqual(first);
    const names = second.repositories.map((r) => r.fullName);
    expect(new Set(names).size).toBe(names.length);
  });

  test("it reads and never writes", () => {
    const source = readFileSync(
      join(import.meta.dir, "../src/identity/github-repositories.ts"),
      "utf8",
    );
    expect(source).not.toMatch(/method:\s*"(POST|PUT|PATCH|DELETE)"/);
  });
});
