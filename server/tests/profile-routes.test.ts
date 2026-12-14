import { describe, expect, test } from "bun:test";
import { createDevRequireUser, DEV_ACTOR } from "../src/auth/dev-actor";
import {
  createProfileRoutes,
  type Profile,
  type ProfileStore,
} from "../src/people/profile";
import { TEST_INSTALL_CONFIG, withInstall } from "./support/install";

const EMPTY: Profile = {
  name: "",
  needsName: true,
  mode: "solo",
  focus: [],
  photo: null,
  avatar: null,
  origins: [],
};

function setup() {
  const writes: { userId: string; name: string | undefined }[] = [];
  const store: ProfileStore = {
    read: async () => EMPTY,
    save: async (userId, patch) => {
      writes.push({ userId, name: patch.name });
      return { ...EMPTY, name: patch.name ?? "", needsName: false };
    },
  };
  const app = withInstall(
    createProfileRoutes(
      createDevRequireUser(undefined, TEST_INSTALL_CONFIG),
      store,
    ),
  );
  const patch = (body: unknown) =>
    app.request("/", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  return { patch, writes };
}

describe("profile updates", () => {
  test("saves the trimmed name for the authenticated identity", async () => {
    const { patch, writes } = setup();
    const response = await patch({ name: "  Sam Julien  " });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      profile: { name: "Sam Julien", needsName: false },
    });
    expect(writes).toEqual([{ userId: DEV_ACTOR.id, name: "Sam Julien" }]);
  });
  test.each([
    { name: "   " },
    { name: "x".repeat(101) },
    { name: 7 },
    { name: "Sam", id: "another-user" },
    { name: "Sam", email: "new@example.test" },
  ])("rejects invalid names and identity changes: %j", async (body) => {
    const { patch, writes } = setup();
    expect((await patch(body)).status).toBe(400);
    expect(writes).toEqual([]);
  });
  test("reports unavailable storage without pretending to save", async () => {
    const app = withInstall(
      createProfileRoutes(createDevRequireUser(undefined, TEST_INSTALL_CONFIG)),
    );
    expect(
      (
        await app.request("/", {
          method: "PATCH",
          body: JSON.stringify({ name: "Sam" }),
        })
      ).status,
    ).toBe(503);
  });
});
