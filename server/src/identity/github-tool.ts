import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { z } from "zod";
import type { ApprovalGate } from "../approvals/types";
import { currentApprovalContext } from "../approvals/types";
import { type GithubTokenUse, GithubUseError } from "./github-token-use";

/**
 * The person's own GitHub, for a Bot: reads go through, writes ask them first.
 *
 * WHY A TOOL OF THIS DEPLOYMENT AND NOT A REGISTERED MCP SERVER. A registered app carries its
 * credential in the installation's configuration, one per deployment; this one has to run on the
 * token of the person the Bot works for, which is a different token per call and is refreshed
 * before it is used (`github-token-use.ts`). So the token comes from the link, never from an
 * argument, and never from the model.
 *
 * WHY THE WRITES ASK. An issue, a comment or a pull request is public, and the thing the person
 * reads afterwards says their name beside it (the whole point of `GH-APP`: "with TurnoGit"). A Bot
 * publishing in somebody's name without their answer is the one outcome this feature must not
 * produce, so every write goes through the server's approval gate. Reads do not: GitHub's own
 * `read` effect is what the rest of the platform treats as free, and a Bot that has to ask before
 * listing issues never finishes a sentence.
 *
 * WHAT IT CANNOT DO. No repository creation, no workflow file writes, no merge, no settings: each
 * is a permission decision of its own, and none of them is in this brief. The tool names its
 * operations exhaustively, so a model asking for anything else is refused rather than guessed at.
 */

export const GITHUB_TOOL_REF = "github/github_api";

export type GithubApiOperation =
  | "get_issue"
  | "list_issues"
  | "create_issue"
  | "comment_issue"
  | "list_pull_requests"
  | "get_pull_request";

/** The operations that change something on GitHub, and the approval card's words for each. */
const WRITES: Readonly<Record<string, string>> = {
  create_issue: "Open a GitHub issue",
  comment_issue: "Comment on a GitHub issue",
};

const repository = z
  .string()
  .regex(/^[A-Za-z0-9_.-]{1,39}\/[A-Za-z0-9_.-]{1,100}$/)
  // "." and ".." would leave /repos/<owner>/<name> once the URL is resolved.
  .refine((value) => value.split("/").every((part) => !/^\.+$/.test(part)));

const parameters = z
  .object({
    operation: z.enum([
      "get_issue",
      "list_issues",
      "create_issue",
      "comment_issue",
      "list_pull_requests",
      "get_pull_request",
    ]),
    repository,
    number: z.number().int().positive().optional(),
    title: z.string().trim().min(1).max(256).optional(),
    body: z.string().max(65_536).optional(),
    state: z.enum(["open", "closed", "all"]).optional(),
    limit: z.number().int().min(1).max(30).optional(),
  })
  .strict();

export type GithubToolOptions = {
  /** The token user: whose link this call spends. Comes from the signed run, never the model. */
  userId: string;
  /** The Bot acting, for the approval card. Also from the signed run. */
  botId: string;
  /** The reason a person is asked; see `GITHUB_TOOL_REF`. */
  gate: ApprovalGate;
  tokenFor: (userId: string) => Promise<GithubTokenUse>;
  fetchImpl?: typeof fetch;
  apiUrl?: string;
};

const API = "https://api.github.com";
const TIMEOUT_MS = 20_000;

/** One request to GitHub with the person's token, answered as text or as a refusal. */
async function callGithub(
  options: GithubToolOptions,
  token: string,
  path: string,
  init: { method: "GET" | "POST"; body?: string } = { method: "GET" },
): Promise<
  { ok: true; body: unknown } | { ok: false; status: number; text: string }
> {
  const url = `${(options.apiUrl ?? API).replace(/\/+$/, "")}${path}`;
  let response: Response;
  try {
    response = await (options.fetchImpl ?? fetch)(url, {
      method: init.method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
      },
      ...(init.body ? { body: init.body } : {}),
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return { ok: false, status: 0, text: "GitHub could not be reached." };
  }
  if (!response.ok) {
    // The body of a refusal can carry a rate-limit note, which the person can act on. It is read
    // as text and cut; GitHub does not echo the token back on these routes.
    const text = await response.text().catch(() => "");
    return {
      ok: false,
      status: response.status,
      text:
        text.slice(0, 300) || response.statusText || "GitHub refused the call.",
    };
  }
  try {
    return { ok: true, body: await response.json() };
  } catch {
    return {
      ok: false,
      status: response.status,
      text: "GitHub returned an unreadable answer.",
    };
  }
}

/** The fields of an issue or a pull request this tool hands the model, and nothing else. */
function issueView(value: unknown) {
  const issue = value as Record<string, unknown>;
  return {
    number: issue.number,
    title: issue.title,
    state: issue.state,
    user: (issue.user as { login?: string } | undefined)?.login ?? null,
    html_url: issue.html_url,
    created_at: issue.created_at,
    updated_at: issue.updated_at,
    ...(typeof issue.body === "string" ? { body: issue.body } : {}),
    labels: Array.isArray(issue.labels)
      ? issue.labels.map((label) =>
          typeof label === "string" ? label : (label as { name?: string }).name,
        )
      : [],
  };
}

export function githubTool(options: GithubToolOptions): GrantedTool {
  const wrap = (text: string) => text;

  async function execute(input: z.infer<typeof parameters>): Promise<string> {
    const { operation, repository, number, limit } = input;
    const repoPath = `/repos/${repository}`;
    const read = (path: string) => path;

    switch (operation) {
      case "list_issues": {
        const state = input.state ?? "open";
        const answer = await readWith(
          read(`${repoPath}/issues?state=${state}&per_page=${limit ?? 20}`),
        );
        if (!answer.ok) return refused(answer);
        const items = (answer.body as unknown[]) ?? [];
        return JSON.stringify({
          repository,
          issues: items
            .filter(
              (item) => !(item as { pull_request?: unknown }).pull_request,
            )
            .map(issueView),
        });
      }
      case "get_issue": {
        if (!number) return "Refused. An issue number is required.";
        const answer = await readWith(read(`${repoPath}/issues/${number}`));
        return answer.ok
          ? JSON.stringify(issueView(answer.body))
          : refused(answer);
      }
      case "list_pull_requests": {
        const state = input.state ?? "open";
        const answer = await readWith(
          read(`${repoPath}/pulls?state=${state}&per_page=${limit ?? 20}`),
        );
        if (!answer.ok) return refused(answer);
        return JSON.stringify({
          repository,
          pullRequests: ((answer.body as unknown[]) ?? []).map((item) => {
            const pull = item as Record<string, unknown>;
            return {
              number: pull.number,
              title: pull.title,
              state: pull.state,
              draft: pull.draft,
              user:
                (pull.user as { login?: string } | undefined)?.login ?? null,
              html_url: pull.html_url,
              head: (pull.head as { ref?: string } | undefined)?.ref ?? null,
              base: (pull.base as { ref?: string } | undefined)?.ref ?? null,
            };
          }),
        });
      }
      case "get_pull_request": {
        if (!number) return "Refused. A pull request number is required.";
        const answer = await readWith(read(`${repoPath}/pulls/${number}`));
        return answer.ok
          ? JSON.stringify(issueView(answer.body))
          : refused(answer);
      }
      default:
        return "Refused. That operation writes and is handled by the caller.";
    }
  }

  /** One read, with the person's freshly resolved token. */
  async function readWith(path: string) {
    const use = await options.tokenFor(options.userId);
    return callGithub(options, use.accessToken, path);
  }

  function refused(answer: { status: number; text: string }): string {
    if (answer.status === 401 || answer.status === 403)
      return `Refused. GitHub did not accept this person's connection (${answer.status}). They may need to reconnect it, or the app may lack the permission on that repository.`;
    if (answer.status === 404)
      return "Refused. GitHub did not find that repository or item. Check the owner and the name; a private repository only answers when the TurnoGit app is installed on it.";
    return `GitHub answered ${answer.status || "nothing"}: ${answer.text}`;
  }

  return {
    name: "github",
    ref: GITHUB_TOOL_REF,
    description:
      "Read and write the person's GitHub: list or read issues and pull requests, open an issue, " +
      "comment on one. Use it when they ask about their repositories, issues or pull requests, " +
      "or ask you to open or comment on one. Every write is put to them for approval first, and " +
      "GitHub shows the action under their own name.",
    parameters,
    async execute(args) {
      const parsed = parameters.safeParse(args);
      if (!parsed.success)
        return `Refused. ${parsed.error.issues[0]?.message ?? "Invalid arguments."}`;
      const input = parsed.data;
      try {
        if (!(input.operation in WRITES)) return wrap(await execute(input));

        // A WRITE: show the person exactly what will be published, in their name.
        const context = currentApprovalContext();
        if (!context) return "Refused. A signed conversation is required.";
        if (input.operation === "create_issue" && !input.title)
          return "Refused. An issue needs a title.";
        if (input.operation === "comment_issue" && !input.number)
          return "Refused. A comment needs the issue number.";
        if (!input.body && input.operation === "comment_issue")
          return "Refused. A comment needs a body.";
        const permit = await options.gate({
          actorId: options.userId,
          botId: options.botId,
          toolRef: GITHUB_TOOL_REF,
          effect: "write",
          scope: "github",
          args: input,
          target: {
            repository: input.repository,
            operation: input.operation,
          },
          requiresApproval: true,
          origin: "mcp",
          continuation: context,
        });
        if (permit && "replay" in permit)
          return typeof permit.replay === "string"
            ? permit.replay
            : JSON.stringify(permit.replay);

        const use = await options.tokenFor(options.userId);
        const answer =
          input.operation === "create_issue"
            ? await callGithub(
                options,
                use.accessToken,
                `/repos/${input.repository}/issues`,
                {
                  method: "POST",
                  body: JSON.stringify({
                    title: input.title,
                    ...(input.body ? { body: input.body } : {}),
                  }),
                },
              )
            : await callGithub(
                options,
                use.accessToken,
                `/repos/${input.repository}/issues/${input.number}/comments`,
                { method: "POST", body: JSON.stringify({ body: input.body }) },
              );
        if (!answer.ok) {
          await permit?.complete?.(refused(answer));
          return refused(answer);
        }
        const result =
          input.operation === "create_issue"
            ? JSON.stringify(issueView(answer.body))
            : JSON.stringify({
                issue: input.number,
                url: (answer.body as { html_url?: string })?.html_url ?? null,
              });
        await permit?.complete?.(result);
        return result;
      } catch (error) {
        if (error instanceof GithubUseError) return `Refused. ${error.message}`;
        throw error;
      }
    },
  } as GrantedTool;
}
