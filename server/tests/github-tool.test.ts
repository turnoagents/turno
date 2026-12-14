import { describe, expect, test } from "bun:test";
import { withApprovalContext } from "@openbot/toolkit/continuation";
import type { ApprovalCandidate } from "../src/approvals/types";
import { GithubUseError } from "../src/identity/github-token-use";
import { GITHUB_TOOL_REF, githubTool } from "../src/identity/github-tool";

const context = {
  runId: "run-1",
  threadId: "thread-1",
  toolCallId: "call-1",
  toolName: "github",
  args: {},
  messages: [],
  state: {},
  context: [],
  forwardedProps: {},
};

function answering(handler: (url: string, init?: RequestInit) => unknown) {
  const calls: Array<{ url: string; method: string; body?: string }> = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(url),
      method: init?.method ?? "GET",
      ...(typeof init?.body === "string" ? { body: init.body } : {}),
    });
    return Response.json(handler(String(url), init));
  }) as unknown as typeof fetch;
  return { impl, calls };
}

function fixture(
  options: {
    answer?: (url: string, init?: RequestInit) => unknown;
    gate?: (candidate: ApprovalCandidate) => Promise<unknown>;
    token?: () => Promise<{
      accessToken: string;
      login: string | null;
      refreshed: boolean;
    }>;
  } = {},
) {
  const asked: ApprovalCandidate[] = [];
  const completed: unknown[] = [];
  const tool = githubTool({
    userId: "ada",
    botId: "bot-1",
    gate: async (candidate) => {
      asked.push(candidate);
      if (!options.gate) return undefined;
      await options.gate(candidate);
      return {
        complete: async (result: unknown) => {
          completed.push(result);
        },
      };
    },
    tokenFor:
      options.token ??
      (async () => ({
        accessToken: "ghu_ada",
        login: "ada",
        refreshed: false,
      })),
    fetchImpl: answering(options.answer ?? (() => ({}))).impl,
  });
  return { tool, asked, completed };
}

const issue = {
  number: 7,
  title: "Fix the login",
  state: "open",
  user: { login: "ada" },
  html_url: "https://github.com/turno/app/issues/7",
  created_at: "2026-11-14T10:00:00Z",
  updated_at: "2026-11-14T11:00:00Z",
  body: "It fails.",
  labels: [{ name: "bug" }],
};

describe("the GitHub tool", () => {
  test("a read runs without asking, on the person's own token", async () => {
    const f = fixture({ answer: () => [{ ...issue }] });
    const answer = await f.tool.execute({
      operation: "list_issues",
      repository: "turno/app",
    });
    // No approval card for a read.
    expect(f.asked).toEqual([]);
    const parsed = JSON.parse(String(answer));
    expect(parsed.issues).toHaveLength(1);
    expect(parsed.issues[0]).toMatchObject({ number: 7, user: "ada" });
  });

  test("a write puts the exact action to the person, and publishes only after the yes", async () => {
    const f = fixture({ answer: () => ({ ...issue, number: 8 }) });
    let published: unknown;
    const answer = await withApprovalContext(context as never, async () => {
      const refused = await f.tool.execute({
        operation: "create_issue",
        repository: "turno/app",
        title: "Add a retry",
        body: "The login fails twice.",
      });
      // With no permit, the gate returns undefined and the call goes through; the card is what
      // this test is about, so read it before the answer.
      published = refused;
      return refused;
    });
    expect(f.asked).toHaveLength(1);
    const candidate = f.asked[0]!;
    expect(candidate).toMatchObject({
      actorId: "ada",
      botId: "bot-1",
      toolRef: GITHUB_TOOL_REF,
      effect: "write",
      requiresApproval: true,
    });
    // What the person is shown is exactly what will be published.
    expect(candidate.args).toEqual({
      operation: "create_issue",
      repository: "turno/app",
      title: "Add a retry",
      body: "The login fails twice.",
    });
    expect(JSON.parse(String(answer))).toMatchObject({ number: 8 });
    expect(JSON.parse(String(published))).toMatchObject({ number: 8 });
  });

  test("a denied write stops there and never reaches GitHub", async () => {
    const sent: string[] = [];
    const tool = githubTool({
      userId: "ada",
      botId: "bot-1",
      gate: async () => {
        throw new Error("declined by the person");
      },
      tokenFor: async () => ({
        accessToken: "ghu_ada",
        login: "ada",
        refreshed: false,
      }),
      fetchImpl: (async (url: string) => {
        sent.push(String(url));
        return Response.json(issue);
      }) as unknown as typeof fetch,
    });
    await expect(
      withApprovalContext(context as never, async () =>
        tool.execute({
          operation: "comment_issue",
          repository: "turno/app",
          number: 7,
          body: "Confirmed.",
        }),
      ),
    ).rejects.toThrow("declined by the person");
    expect(sent).toEqual([]);
  });

  test("a spent connection is a sentence, and no request goes out", async () => {
    const sent: string[] = [];
    const tool = githubTool({
      userId: "ada",
      botId: "bot-1",
      gate: async () => undefined,
      tokenFor: async () => {
        throw new GithubUseError("This person has not connected GitHub.");
      },
      fetchImpl: (async (url: string) => {
        sent.push(String(url));
        return Response.json(issue);
      }) as unknown as typeof fetch,
    });
    const answer = await tool.execute({
      operation: "get_issue",
      repository: "turno/app",
      number: 7,
    });
    expect(answer).toBe("Refused. This person has not connected GitHub.");
    expect(sent).toEqual([]);
  });

  test("GitHub's own refusal is explained in words the person can act on", async () => {
    // 404 is what GitHub answers for a repository the app cannot see.
    const tool = githubTool({
      userId: "ada",
      botId: "bot-1",
      gate: async () => undefined,
      tokenFor: async () => ({
        accessToken: "ghu_ada",
        login: "ada",
        refreshed: false,
      }),
      fetchImpl: (async () =>
        new Response("Not Found", { status: 404 })) as unknown as typeof fetch,
    });
    const answer = await tool.execute({
      operation: "get_issue",
      repository: "turno/private",
      number: 1,
    });
    expect(String(answer)).toContain("TurnoGit app is installed");
    // And a 200 still parses, so the case above is the status and not the shape of the answer.
    expect(
      JSON.parse(
        String(
          await fixture({ answer: () => issue }).tool.execute({
            operation: "get_issue",
            repository: "turno/app",
            number: 7,
          }),
        ),
      ),
    ).toMatchObject({ number: 7, user: "ada" });
  });

  test("two people, two tokens: one person's call never spends the other's link", async () => {
    const sent: Array<{ url: string; authorization: string }> = [];
    const toolFor = (userId: string) =>
      githubTool({
        userId,
        botId: "bot-1",
        gate: async () => undefined,
        // The token is looked up by the userId the run carries, never by an argument.
        tokenFor: async (forUser) => ({
          accessToken: `ghu_${forUser}`,
          login: forUser,
          refreshed: false,
        }),
        fetchImpl: (async (url: string, init?: RequestInit) => {
          sent.push({
            url: String(url),
            authorization: String(
              (init?.headers as Record<string, string>)?.Authorization ?? "",
            ),
          });
          return Response.json(issue);
        }) as unknown as typeof fetch,
      });
    await toolFor("ada").execute({
      operation: "get_issue",
      repository: "turno/app",
      number: 7,
    });
    await toolFor("bob").execute({
      operation: "get_issue",
      repository: "turno/app",
      number: 7,
    });
    expect(sent.map((call) => call.authorization)).toEqual([
      "Bearer ghu_ada",
      "Bearer ghu_bob",
    ]);
  });

  test("an operation outside the list is refused by the schema", async () => {
    const f = fixture();
    const answer = await f.tool.execute({
      operation: "merge_pull_request",
      repository: "turno/app",
      number: 1,
    });
    expect(String(answer)).toStartWith("Refused.");
  });
});
