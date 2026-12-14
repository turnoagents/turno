import { expect, test } from "bun:test";
import { githubOAuthAppUrl } from "@/lib/connections/oauth-app";

test("the GitHub app link carries the callback and the deployment's address", () => {
  const callback = "https://turno.exemplo.com/api/plugins/oauth/callback";
  const url = new URL(
    githubOAuthAppUrl({ callbackUrl: callback, name: "Turno" }),
  );
  expect(`${url.origin}${url.pathname}`).toBe(
    "https://github.com/settings/applications/new",
  );
  expect(url.searchParams.get("oauth_application[name]")).toBe("Turno");
  expect(url.searchParams.get("oauth_application[url]")).toBe(
    "https://turno.exemplo.com",
  );
  expect(url.searchParams.get("oauth_application[callback_url]")).toBe(
    callback,
  );
});
