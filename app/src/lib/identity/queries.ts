import { queryOptions } from "@tanstack/react-query";
import { tryClient } from "@/lib/client";

export type LinkedAccount = {
  id: string;
  provider: "slack" | "github";
  title: string;
  handle: string | null;
  status: "active" | "needs_reconnect";
  createdAt: string;
};

export const identityKeys = {
  all: ["identity"] as const,
  links: () => [...identityKeys.all, "links"] as const,
  providers: () => [...identityKeys.all, "providers"] as const,
  githubDevice: (flowId: string) =>
    [...identityKeys.all, "github", "device", flowId] as const,
  githubRepositories: () =>
    [...identityKeys.all, "github", "repositories"] as const,
};

const LOAD_FALLBACK = "Could not load your linked accounts";

/** The machine-readable code on the server's own "no identity store here" 503. */
export const IDENTITY_UNAVAILABLE = "identity_unavailable";

/**
 * A deployment without an identity store answers 503 with `code: "identity_unavailable"`. That is
 * the feature being absent, not the server breaking, so it reads as no links and the section hides
 * itself. Any other failure, including a 503 from a proxy or the platform, throws so it is shown.
 */
export async function linksFromResponse(
  response: Response,
): Promise<LinkedAccount[]> {
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: unknown;
      code?: unknown;
    } | null;
    if (response.status === 503 && body?.code === IDENTITY_UNAVAILABLE) {
      return [];
    }
    throw new Error(
      typeof body?.error === "string" ? body.error : LOAD_FALLBACK,
    );
  }
  const body = (await response.json().catch(() => null)) as {
    links?: LinkedAccount[];
  } | null;
  if (!body || !Array.isArray(body.links)) throw new Error(LOAD_FALLBACK);
  return body.links;
}

export function linkedAccountsQueryOptions() {
  return queryOptions({
    queryKey: identityKeys.links(),
    queryFn: async (): Promise<LinkedAccount[]> =>
      linksFromResponse(await tryClient("/api/identity/links")),
  });
}

/** Which account types this deployment can link a person to. */
export type IdentityProviders = {
  slack: boolean;
  github: boolean;
  /** The GitHub app links through the device flow instead of a browser redirect (#571). */
  githubDevice?: boolean;
};

const PROVIDERS_FALLBACK = "Could not load the account types you can link";

/** The tagged 503 means no identity store, so nothing is linkable; other failures throw. */
export async function providersFromResponse(
  response: Response,
): Promise<IdentityProviders> {
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: unknown;
      code?: unknown;
    } | null;
    if (response.status === 503 && body?.code === IDENTITY_UNAVAILABLE) {
      return { slack: false, github: false, githubDevice: false };
    }
    throw new Error(
      typeof body?.error === "string" ? body.error : PROVIDERS_FALLBACK,
    );
  }

  const body = (await response.json().catch(() => null)) as {
    providers?: { slack?: unknown; github?: unknown; githubDevice?: unknown };
  } | null;
  const providers = body?.providers;
  if (
    !providers ||
    typeof providers.slack !== "boolean" ||
    typeof providers.github !== "boolean"
  ) {
    throw new Error(PROVIDERS_FALLBACK);
  }
  // Older servers do not say it; absence is the web flow, which every older server offered.
  return {
    slack: providers.slack,
    github: providers.github,
    githubDevice: providers.githubDevice === true,
  };
}

export function identityProvidersQueryOptions() {
  return queryOptions({
    queryKey: identityKeys.providers(),
    queryFn: async (): Promise<IdentityProviders> =>
      providersFromResponse(await tryClient("/api/identity/providers")),
  });
}

/**
 * What this deployment's GitHub App can reach for the person reading the screen: their account,
 * whether the app is installed at all, and the repositories it exposes.
 *
 * An empty `repositories` with `installed: false` is a real answer, not an error — it is the state
 * that used to be invisible behind an account name, and the screen has to be able to say it.
 */
export type GithubRepositoriesView = {
  account: { login: string; avatarUrl: string | null } | null;
  installed: boolean;
  installUrl: string;
  repositories: Array<{ fullName: string; private: boolean }>;
  total: number;
  truncated: boolean;
};

const REPOSITORIES_FALLBACK = "Could not read your GitHub repositories";

export async function repositoriesFromResponse(
  response: Response,
): Promise<GithubRepositoriesView | null> {
  // No GitHub App on this deployment: the section is not drawn at all.
  if (response.status === 404) return null;
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: unknown;
    } | null;
    throw new Error(
      typeof body?.error === "string" ? body.error : REPOSITORIES_FALLBACK,
    );
  }
  const body = (await response
    .json()
    .catch(() => null)) as GithubRepositoriesView | null;
  if (!body || !Array.isArray(body.repositories))
    throw new Error(REPOSITORIES_FALLBACK);
  return body;
}

export function githubRepositoriesQueryOptions() {
  return queryOptions({
    queryKey: identityKeys.githubRepositories(),
    queryFn: async (): Promise<GithubRepositoriesView | null> =>
      repositoriesFromResponse(
        await tryClient("/api/identity/github/repositories"),
      ),
    // Installations change on github.com, not here: refetch when the person comes back to the tab,
    // which is exactly what the install button sends them away to do.
    refetchOnWindowFocus: true,
    staleTime: 30_000,
  });
}

/**
 * A GitHub device-flow login a person started (#571): the short code and where to type it.
 *
 * The flow id is sealed by the server and carries the device code; the browser never sees the
 * device code itself, only this handle.
 */
export type GithubDevice = {
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
  flowId: string;
};

export type GithubDeviceStatus =
  | { status: "pending" | "slow_down"; interval?: number }
  | { status: "connected"; login: string }
  | { status: "taken"; error?: string }
  | { status: "expired" | "denied" };

const DEVICE_STATUS_FALLBACK = "Could not check the GitHub code.";

/**
 * Poll the server while the person types the code on github.com.
 *
 * Stops as soon as the flow has an answer. The interval is the one GitHub gave at start; a
 * `slow_down` answer asks for more room and the server sends the new interval in that response.
 */
export function githubDeviceStatusQueryOptions(flowId: string) {
  return queryOptions({
    queryKey: identityKeys.githubDevice(flowId),
    enabled: flowId !== "",
    queryFn: async (): Promise<GithubDeviceStatus> => {
      const response = await tryClient(
        `/api/identity/github/device/${encodeURIComponent(flowId)}`,
      );
      const body = (await response.json().catch(() => null)) as unknown;
      if (!response.ok) {
        const message =
          body &&
          typeof body === "object" &&
          typeof (body as { error?: unknown }).error === "string"
            ? (body as { error: string }).error
            : DEVICE_STATUS_FALLBACK;
        throw new Error(message);
      }
      if (!body || typeof body !== "object" || !("status" in body))
        throw new Error(DEVICE_STATUS_FALLBACK);
      const status = (body as { status?: unknown }).status;
      switch (status) {
        case "pending":
        case "slow_down": {
          const interval = (body as { interval?: unknown }).interval;
          return {
            status,
            ...(typeof interval === "number" && Number.isFinite(interval)
              ? { interval }
              : {}),
          };
        }
        case "connected": {
          const login = (body as { login?: unknown }).login;
          return {
            status,
            login: typeof login === "string" ? login : "",
          };
        }
        case "taken": {
          const error = (body as { error?: unknown }).error;
          return {
            status,
            ...(typeof error === "string" ? { error } : {}),
          };
        }
        case "expired":
        case "denied":
          return { status };
        default:
          throw new Error(DEVICE_STATUS_FALLBACK);
      }
    },
    // The screen schedules the next poll itself, so a background tab still finishes the login and
    // the test clock stays the test's own.
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
}
