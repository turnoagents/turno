import i18n from "@/i18n";

/**
 * The sign-up screen's half of the invitation flow.
 *
 * The token is somebody else's input: it is sent as a value, never put into HTML or used to build
 * a destination. The server decides whether it is live, and its message is already in the reader's
 * language because the request carries the screen's language.
 */
export type InviteRead =
  | {
      valid: true;
      email: string;
      expiresAt: string;
      requestUrl?: string;
    }
  | {
      valid: false;
      message: string;
      requestUrl?: string;
    };

function language(): string {
  return i18n.language?.toLowerCase().startsWith("pt") ? "pt-BR" : "en";
}

function requestUrlOf(body: unknown): string | undefined {
  if (
    body &&
    typeof body === "object" &&
    "requestUrl" in body &&
    typeof body.requestUrl === "string"
  )
    return body.requestUrl;
  return undefined;
}

export async function readSignupInvite(
  token: string,
  fetcher: typeof fetch = fetch,
): Promise<InviteRead> {
  const response = await fetcher(
    `/api/auth/invite?token=${encodeURIComponent(token)}`,
    {
      headers: { "accept-language": language() },
      credentials: "include",
    },
  );
  const body = (await response.json().catch(() => null)) as {
    valid?: boolean;
    email?: string;
    expiresAt?: string;
    message?: string;
  } | null;

  if (response.ok && body?.valid && body.email && body.expiresAt)
    return {
      valid: true,
      email: body.email,
      expiresAt: body.expiresAt,
      ...(requestUrlOf(body) ? { requestUrl: requestUrlOf(body) } : {}),
    };

  return {
    valid: false,
    message:
      body?.message ??
      "This invitation has expired or was already used. Ask for a new invitation.",
    ...(requestUrlOf(body) ? { requestUrl: requestUrlOf(body) } : {}),
  };
}

export async function signUpWithInvite(
  input: {
    token: string;
    email: string;
    password: string;
    name?: string;
  },
  fetcher: typeof fetch = fetch,
): Promise<void> {
  let response: Response;
  try {
    response = await fetcher("/api/auth/invite/sign-up", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "accept-language": language(),
      },
      credentials: "include",
      body: JSON.stringify(input),
    });
  } catch {
    throw new Error(
      "Couldn't reach OpenBot. Check your connection and try again.",
    );
  }

  if (response.ok) return;
  const body = (await response.json().catch(() => null)) as {
    message?: string;
  } | null;
  throw new Error(body?.message ?? "Couldn't create your account. Try again.");
}
