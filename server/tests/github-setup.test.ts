import { describe, expect, test } from "bun:test";
import { githubSetupRoutes } from "../src/identity/github-setup";

/**
 * Where the browser lands after the app is installed.
 *
 * THE DEFECT THIS COVERS. GitHub answers an installation with `setup_action=install` and an
 * `installation_id` — and no sign-in `code`. That return used to land on the sign-in callback,
 * which read it as "no code" and told the person linking had failed, after the install had worked.
 * The route below is what they get instead, and it must never answer with an error of its own.
 */

const app = githubSetupRoutes({ appUrl: "http://localhost:3010" });

describe("the installation's return", () => {
  test("an install goes back to the GitHub page saying it worked", async () => {
    const response = await app.request(
      "/?installation_id=182004723&setup_action=install",
    );
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "http://localhost:3010/connections/github?linked=github-installed",
    );
  });

  test("an update says that instead", async () => {
    const response = await app.request(
      "/?installation_id=182004723&setup_action=update",
    );
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "http://localhost:3010/connections/github?linked=github-updated",
    );
  });

  test("an installation id with no setup_action is still an install, not a failure", async () => {
    // GitHub's own query is not contractual, and this route must not turn a return into an error.
    const response = await app.request("/?installation_id=182004723");
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toContain(
      "linked=github-installed",
    );
  });

  test("the redirect target is built from the configured app URL, without a double slash", async () => {
    const trailing = githubSetupRoutes({
      appUrl: "http://localhost:3010/",
    });
    const response = await trailing.request("/?setup_action=install");
    expect(response.headers.get("location")).toBe(
      "http://localhost:3010/connections/github?linked=github-installed",
    );
  });

  test("it answers without a session, which is the whole point", async () => {
    // No actor, no cookie, nothing: the same request a browser that never signed in makes.
    const response = await app.request("/?setup_action=install");
    expect(response.status).toBe(302);
    expect(response.status).not.toBe(401);
  });
});
