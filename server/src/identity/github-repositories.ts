import { z } from "zod";
import { OAUTH_REQUEST_TIMEOUT_MS } from "../timeouts";

/**
 * What the deployment's GitHub App can actually reach for one person.
 *
 * WHY THIS EXISTS. Approving the app and installing it are two different acts, and only the second
 * gives it any repository. A person who did the first and not the second saw an account name and a
 * "Disconnect" button, so the screen said the connection was fine while every read the agent made
 * came back 404. The control that shows the difference is this: the installations the person's own
 * token can see, and the repositories each one exposes.
 *
 * READ WITH THE PERSON'S TOKEN, never the deployment's. `GET /user/installations` answers for the
 * caller: a `ghu_` token lists the installations its own user authorised, so one person's screen
 * can never show another person's repositories.
 *
 * NOTHING IS CACHED HERE. The answer changes the moment somebody presses Install or removes a
 * repository, and it is read when a settings screen opens, not per turn.
 */

const API = "https://api.github.com";
/** GitHub's largest page for both endpoints. */
const PAGE_SIZE = 100;
/** A person with more installations than this sees the first ones; the count says how many. */
const MAX_INSTALLATIONS = 20;
const MAX_REPOSITORY_PAGES = 10;
const MAX_REPOSITORIES = 500;

export class GithubRepositoriesError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GithubRepositoriesError";
  }
}

export type GithubRepository = {
  /** `owner/name`, as GitHub spells it. */
  fullName: string;
  private: boolean;
};

export type GithubRepositoriesView = {
  /** The GitHub account the person is signed in as, for the screen's header. */
  account: { login: string; avatarUrl: string | null } | null;
  /** False when the person authorised the app but installed it nowhere: no repository is reachable. */
  installed: boolean;
  /** Where the person installs it, or changes which repositories it can see. */
  installUrl: string;
  repositories: GithubRepository[];
  /** How many repositories there are in total, when more than the list carries. */
  total: number;
  /** True when the list was cut at {@link MAX_REPOSITORIES}. */
  truncated: boolean;
};

/** `https://github.com/apps/<slug>/installations/new`, where the person installs or edits it. */
export function githubInstallUrl(slug: string): string {
  return `https://github.com/apps/${encodeURIComponent(slug)}/installations/new`;
}

const installationsSchema = z.object({
  total_count: z.number().int().nonnegative().optional(),
  installations: z.array(
    z.object({
      id: z.number().int().positive(),
      account: z
        .object({
          login: z.string().min(1).optional(),
          avatar_url: z.string().nullish(),
        })
        .nullish(),
    }),
  ),
});

const repositoriesSchema = z.object({
  total_count: z.number().int().nonnegative().optional(),
  repositories: z.array(
    z.object({
      full_name: z.string().min(1),
      private: z.boolean().optional(),
    }),
  ),
});

const userSchema = z.object({
  login: z.string().min(1),
  avatar_url: z.string().nullish(),
});

type Fetch = typeof fetch;

async function getJson(
  fetchImpl: Fetch,
  url: string,
  token: string,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      redirect: "manual",
      signal: AbortSignal.timeout(OAUTH_REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new GithubRepositoriesError("GitHub could not be reached");
  }
  if (!response.ok) {
    // 401/403 is about the connection, and the caller answers it with the install control; any
    // other refusal (a 5xx, a 404 for an endpoint that should exist) is a real failure and must not
    // be flattened into "nothing installed", which would tell the person to install what is
    // already there.
    if (response.status === 401 || response.status === 403) return null;
    throw new GithubRepositoriesError("GitHub refused the request");
  }
  try {
    return await response.json();
  } catch {
    throw new GithubRepositoriesError("GitHub returned an unreadable answer");
  }
}

export type GithubRepositoriesInput = {
  /** The person's live user-to-server token, already refreshed. */
  accessToken: string;
  /** The app's slug, from configuration: the install URL is built from it and never hardcoded. */
  appSlug: string;
  fetchImpl?: Fetch;
};

/**
 * The account, whether the app is installed at all, and every repository it exposes.
 *
 * An empty `installations` list is the ordinary state of a person who approved the app and did not
 * install it, and it is an ANSWER rather than an error: it is what the screen needs in order to say
 * "install it" instead of showing a connection that does nothing.
 */
export async function githubRepositories(
  input: GithubRepositoriesInput,
): Promise<GithubRepositoriesView> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const installUrl = githubInstallUrl(input.appSlug);

  const [userRaw, installationsRaw] = await Promise.all([
    getJson(fetchImpl, `${API}/user`, input.accessToken),
    getJson(fetchImpl, `${API}/user/installations`, input.accessToken),
  ]);

  const user = userSchema.safeParse(userRaw);
  const installations = installationsSchema.safeParse(installationsRaw);
  // A 403 from this endpoint means the app was never installed for this person; the account is
  // still known, and the screen already has its name from the link.
  if (!installations.success)
    return {
      account: user.success
        ? {
            login: user.data.login,
            avatarUrl: user.data.avatar_url ?? null,
          }
        : null,
      installed: false,
      installUrl,
      repositories: [],
      total: 0,
      truncated: false,
    };

  const listed = installations.data.installations.slice(0, MAX_INSTALLATIONS);
  const repositories: GithubRepository[] = [];
  let total = 0;
  for (const installation of listed) {
    for (let page = 1; page <= MAX_REPOSITORY_PAGES; page += 1) {
      const raw = await getJson(
        fetchImpl,
        `${API}/user/installations/${installation.id}/repositories?per_page=${PAGE_SIZE}&page=${page}`,
        input.accessToken,
      );
      const parsed = repositoriesSchema.safeParse(raw);
      if (!parsed.success) break;
      if (page === 1) total += parsed.data.total_count ?? 0;
      for (const repository of parsed.data.repositories) {
        if (repositories.length >= MAX_REPOSITORIES) break;
        repositories.push({
          fullName: repository.full_name,
          private: repository.private === true,
        });
      }
      if (
        parsed.data.repositories.length < PAGE_SIZE ||
        repositories.length >= MAX_REPOSITORIES
      )
        break;
    }
  }

  return {
    account: user.success
      ? { login: user.data.login, avatarUrl: user.data.avatar_url ?? null }
      : null,
    installed: installations.data.installations.length > 0,
    installUrl,
    repositories,
    total,
    truncated: repositories.length >= MAX_REPOSITORIES,
  };
}
