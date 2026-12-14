import { expect, test } from "bun:test";
import { identityGithubToken } from "../src/plugins/plugin-store/context";

const identity = async () => ({
  accessToken: "ghu_test_identity_token",
  login: "dana",
});

test("github-mcp uses the person's TurnoGit token without an OAuth client", async () => {
  expect(
    await identityGithubToken({
      entryKey: "github-mcp",
      actorId: "person-1",
      tokenFor: identity,
    }),
  ).toEqual({
    token: "ghu_test_identity_token",
    vendorUserId: "dana",
  });
});

test("another app never borrows the GitHub identity token", async () => {
  let called = false;
  expect(
    await identityGithubToken({
      entryKey: "google-drive",
      actorId: "person-1",
      tokenFor: async () => {
        called = true;
        return identity();
      },
    }),
  ).toBeUndefined();
  expect(called).toBe(false);
});

test("without a link, or without the GitHub App, the ordinary flow is left to decide", async () => {
  expect(
    await identityGithubToken({
      entryKey: "github-mcp",
      actorId: "person-1",
      tokenFor: async () => null,
    }),
  ).toBeUndefined();
  expect(
    await identityGithubToken({
      entryKey: "github-mcp",
      actorId: "person-1",
    }),
  ).toBeUndefined();
  expect(
    await identityGithubToken({
      entryKey: "github-mcp",
      actorId: null,
      tokenFor: identity,
    }),
  ).toBeUndefined();
});
