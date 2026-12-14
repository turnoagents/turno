/**
 * The shortest path to a GitHub OAuth app for the GitHub MCP connection.
 *
 * GitHub's "New OAuth App" form accepts its fields as query parameters, so the administrator lands
 * on it with the callback already filled instead of copying the address from another screen. The
 * callback is still shown beside the link: the form can change, and a copyable value is what keeps
 * the step recoverable when it does.
 */
export function githubOAuthAppUrl(input: {
  callbackUrl: string;
  name: string;
}): string {
  const url = new URL("https://github.com/settings/applications/new");
  url.searchParams.set("oauth_application[name]", input.name);
  url.searchParams.set(
    "oauth_application[url]",
    new URL(input.callbackUrl).origin,
  );
  url.searchParams.set("oauth_application[callback_url]", input.callbackUrl);
  return url.toString();
}
