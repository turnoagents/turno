import { describe, expect, test } from "bun:test";
import {
  GithubRepositoriesError,
  githubInstallUrl,
  githubRepositories,
} from "../src/identity/github-repositories";

/**
 * What the person's own token can reach, as the settings screen reads it.
 *
 * THE CASE THAT MATTERS MOST is the empty one: a person who approved the app and installed it
 * nowhere. That used to look exactly like a working connection — an account name and a Disconnect
 * button — and the agent's every call came back 404. So there is a test below whose only job is to
 * fail if that answer ever turns into an error or disappears.
 */

const SLUG = "turnogit";

/** A GitHub that answers from a table of URLs, and records what was asked. */
function github(answers: Record<string, unknown | number>) {
  const asked: string[] = [];
  const impl = (async (url: string | URL | Request) => {
    const path = new URL(String(url)).pathname + new URL(String(url)).search;
    asked.push(path);
    // The LONGEST match: `/user/installations` also starts with `/user`, and picking the shorter
    // one would answer one endpoint with another's body.
    const key = Object.keys(answers)
      .filter((candidate) => path.startsWith(candidate))
      .sort((a, b) => b.length - a.length)[0];
    const answer = key === undefined ? 404 : answers[key];
    if (typeof answer === "number")
      return new Response("refused", { status: answer });
    return Response.json(answer);
  }) as unknown as typeof fetch;
  return { impl, asked };
}

const user = {
  login: "ada",
  avatar_url: "https://avatars.githubusercontent.com/u/1",
};

function installation(id: number, login = "ada") {
  return { id, account: { login, avatar_url: null } };
}

function repositories(names: string[], total = names.length, pageSize = 1_000) {
  return {
    total_count: total,
    repositories: names.slice(0, pageSize).map((full_name, index) => ({
      full_name,
      private: index % 2 === 0,
    })),
  };
}

describe("the install URL", () => {
  test("is built from the deployment's slug, never one written into the code", () => {
    expect(githubInstallUrl("turnogit")).toBe(
      "https://github.com/apps/turnogit/installations/new",
    );
    expect(githubInstallUrl("acme-bot")).toBe(
      "https://github.com/apps/acme-bot/installations/new",
    );
  });
});

describe("what the app reaches for one person", () => {
  test("approved and never installed: installed false, no repositories, and the install link", async () => {
    const { impl, asked } = github({
      "/user/installations": { total_count: 0, installations: [] },
      "/user": user,
    });
    const view = await githubRepositories({
      accessToken: "ghu_ada",
      appSlug: SLUG,
      fetchImpl: impl,
    });
    expect(view.installed).toBe(false);
    expect(view.repositories).toEqual([]);
    expect(view.account).toEqual({
      login: "ada",
      avatarUrl: "https://avatars.githubusercontent.com/u/1",
    });
    expect(view.installUrl).toBe(
      "https://github.com/apps/turnogit/installations/new",
    );
    // The account is still read, so the screen can name who is connected.
    expect(asked).toContain("/user");
  });

  test("one installation: its repositories, with the private flag", async () => {
    const { impl } = github({
      "/user/installations/1/repositories": repositories([
        "ada/app",
        "ada/secret",
      ]),
      "/user/installations": {
        total_count: 1,
        installations: [installation(1)],
      },
      "/user": user,
    });
    const view = await githubRepositories({
      accessToken: "ghu_ada",
      appSlug: SLUG,
      fetchImpl: impl,
    });
    expect(view.installed).toBe(true);
    expect(view.repositories).toEqual([
      { fullName: "ada/app", private: true },
      { fullName: "ada/secret", private: false },
    ]);
    expect(view.total).toBe(2);
    expect(view.truncated).toBe(false);
  });

  test("several installations are merged, across every page of each", async () => {
    const firstPage = Array.from({ length: 100 }, (_, i) => `ada/r${i}`);
    const secondPage = ["ada/last"];
    const { impl, asked } = github({
      "/user/installations/2/repositories": {
        total_count: secondPage.length,
        repositories: secondPage.map((full_name) => ({
          full_name,
          private: true,
        })),
      },
      "/user/installations/1/repositories": repositories(firstPage, 101),
      "/user/installations": {
        total_count: 2,
        installations: [installation(1), installation(2, "acme")],
      },
      "/user": user,
    });
    // The first installation answers with a full page, so a second one must be asked for.
    const answers = new Map<string, number>();
    const paged = (async (url: string | URL | Request) => {
      const parsed = new URL(String(url));
      const key = parsed.pathname + parsed.search;
      answers.set(key, (answers.get(key) ?? 0) + 1);
      if (key.startsWith("/user/installations/1/repositories")) {
        const page = parsed.searchParams.get("page");
        return Response.json(
          page === "1"
            ? repositories(firstPage, 101)
            : repositories(["ada/page2"], 101),
        );
      }
      return (impl as unknown as typeof fetch)(url);
    }) as unknown as typeof fetch;

    const view = await githubRepositories({
      accessToken: "ghu_ada",
      appSlug: SLUG,
      fetchImpl: paged,
    });
    expect(view.installed).toBe(true);
    expect(view.repositories.map((r) => r.fullName)).toEqual([
      ...firstPage,
      "ada/page2",
      "ada/last",
    ]);
    // Both pages of the first installation, and the second installation's one.
    expect(
      [...answers].filter(([key]) => key.includes("/user/installations/1/"))
        .length,
    ).toBe(2);
    expect(asked).toContain(
      "/user/installations/2/repositories?per_page=100&page=1",
    );
  });

  test("a spent token reads as not installed, so the screen offers the way out", async () => {
    const { impl } = github({
      "/user/installations": 403,
      "/user": user,
    });
    const view = await githubRepositories({
      accessToken: "ghu_spent",
      appSlug: SLUG,
      fetchImpl: impl,
    });
    expect(view.installed).toBe(false);
    expect(view.repositories).toEqual([]);
  });

  test("a refusal that is not about the connection is an error, not 'not installed'", async () => {
    // 500, not 404: a status only 401/403 means "no connection", everything else is a failure.
    const { impl } = github({
      "/user/installations": 500,
      "/user": user,
    });
    await expect(
      githubRepositories({
        accessToken: "ghu_ada",
        appSlug: SLUG,
        fetchImpl: impl,
      }),
    ).rejects.toBeInstanceOf(GithubRepositoriesError);
  });
});
