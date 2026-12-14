import { expect, test } from "bun:test";
import {
  DEFAULT_USER_PREFERENCES,
  type UserPreferences,
} from "@openbot/shared/user-preferences";
import { Hono } from "hono";
import type { UserPreferencesStore } from "../src/user-preferences";
import { userPreferencesRoutes } from "../src/user-preferences-routes";

function fixture() {
  const state = new Map<string, UserPreferences>();
  const store: UserPreferencesStore = {
    claimStarterTour: async () => {},
    read: async (id) => state.get(id) ?? DEFAULT_USER_PREFERENCES,
    patch: async (id, patch) => {
      const saved = { ...DEFAULT_USER_PREFERENCES, ...state.get(id), ...patch };
      state.set(id, saved);
      return saved;
    },
  };
  function appFor(userId: string | null, available = true) {
    return new Hono().route(
      "/api/settings/preferences",
      userPreferencesRoutes(
        async (context, next) => {
          if (!userId) return context.json({ error: "Sign in" }, 401);
          context.set("actor", {
            id: userId,
            email: `${userId}@example.com`,
            role: "user",
          });
          await next();
        },
        available ? store : undefined,
      ),
    );
  }
  return { state, appFor };
}

const path = "/api/settings/preferences";
function patch(body: unknown) {
  return {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

test("preferences default to thread and persist separately for each authenticated user", async () => {
  const { appFor } = fixture();
  const alice = appFor("alice");
  expect(await (await alice.request(path)).json()).toEqual({
    preferences: {
      messageListEmphasis: "thread",
      selfHostBannerDismissed: false,
      narration: null,
      proactive: "on",
      skillsReviseRequiresApproval: false,
      learningSignalsOptIn: false,
      delegatedRoutineRequiresApproval: false,
    },
  });
  const saved = await alice.request(
    path,
    patch({ messageListEmphasis: "agent" }),
  );
  expect(saved.status).toBe(200);
  expect(await (await appFor("alice").request(path)).json()).toEqual({
    preferences: {
      messageListEmphasis: "agent",
      selfHostBannerDismissed: false,
      narration: null,
      proactive: "on",
      skillsReviseRequiresApproval: false,
      learningSignalsOptIn: false,
      delegatedRoutineRequiresApproval: false,
    },
  });
  expect(await (await appFor("bob").request(path)).json()).toEqual({
    preferences: {
      messageListEmphasis: "thread",
      selfHostBannerDismissed: false,
      narration: null,
      proactive: "on",
      skillsReviseRequiresApproval: false,
      learningSignalsOptIn: false,
      delegatedRoutineRequiresApproval: false,
    },
  });
});

test.each([
  {},
  null,
  { selfHostBannerDismissed: "yes" },
  { messageListEmphasis: "invalid" },
  { narration: "always" },
  { narration: null },
  { messageListEmphasis: "agent", userId: "bob" },
  { proactive: "sometimes" },
  { proactive: true },
  { proactive: null },
  { starterTourDismissed: true },
  { starterTourDismissed: false },
  { starterTourDismissed: null },
  { starterTourChannelId: "replacement" },
])("rejects invalid or extra preference fields: %j", async (body) => {
  const { appFor, state } = fixture();
  expect((await appFor("alice").request(path, patch(body))).status).toBe(400);
  expect(state.size).toBe(0);
});

test("refuses malformed JSON, unauthenticated callers, and unavailable storage", async () => {
  const { appFor, state } = fixture();
  expect(
    (await appFor("alice").request(path, { method: "PATCH", body: "{" }))
      .status,
  ).toBe(400);
  for (const request of [undefined, patch({ messageListEmphasis: "agent" })]) {
    expect((await appFor(null).request(path, request)).status).toBe(401);
    expect((await appFor("alice", false).request(path, request)).status).toBe(
      503,
    );
  }
  expect(state.size).toBe(0);
});

test("saves the self-host banner dismissal without touching message list emphasis", async () => {
  const { appFor } = fixture();
  const alice = appFor("alice");
  await alice.request(path, patch({ messageListEmphasis: "agent" }));
  const saved = await alice.request(
    path,
    patch({ selfHostBannerDismissed: true }),
  );
  expect(saved.status).toBe(200);
  expect(await (await appFor("alice").request(path)).json()).toEqual({
    preferences: {
      messageListEmphasis: "agent",
      selfHostBannerDismissed: true,
      narration: null,
      proactive: "on",
      skillsReviseRequiresApproval: false,
      learningSignalsOptIn: false,
      delegatedRoutineRequiresApproval: false,
    },
  });
  expect(await (await appFor("bob").request(path)).json()).toEqual({
    preferences: {
      messageListEmphasis: "thread",
      selfHostBannerDismissed: false,
      narration: null,
      proactive: "on",
      skillsReviseRequiresApproval: false,
      learningSignalsOptIn: false,
      delegatedRoutineRequiresApproval: false,
    },
  });
});

test("keeps the person's narration choice without touching the others, and starts with none made", async () => {
  // The Browser page asks before the first recording, and the microphone stays closed until it is answered.
  const { appFor } = fixture();
  const alice = appFor("alice");
  expect((await (await alice.request(path)).json()).preferences.narration).toBe(
    null,
  );
  await alice.request(path, patch({ messageListEmphasis: "agent" }));
  const saved = await alice.request(path, patch({ narration: "on" }));
  expect(saved.status).toBe(200);
  expect(await (await appFor("alice").request(path)).json()).toEqual({
    preferences: {
      messageListEmphasis: "agent",
      selfHostBannerDismissed: false,
      narration: "on",
      proactive: "on",
      skillsReviseRequiresApproval: false,
      learningSignalsOptIn: false,
      delegatedRoutineRequiresApproval: false,
    },
  });
  await alice.request(path, patch({ narration: "off" }));
  expect(
    (await (await appFor("alice").request(path)).json()).preferences.narration,
  ).toBe("off");
  expect(
    (await (await appFor("bob").request(path)).json()).preferences.narration,
  ).toBe(null);
});

test("an old build's look key is accepted and ignored, and the save keeps the other preferences", async () => {
  const { appFor } = fixture();
  const alice = appFor("alice");
  await alice.request(path, patch({ messageListEmphasis: "agent" }));
  const saved = await alice.request(
    path,
    patch({ skin: "look-of-an-older-build" }),
  );
  expect(saved.status).toBe(200);
  // The key is not part of this build's preferences: it is not stored and not answered back.
  expect(await saved.json()).toEqual({
    preferences: {
      messageListEmphasis: "agent",
      selfHostBannerDismissed: false,
      narration: null,
      proactive: "on",
      skillsReviseRequiresApproval: false,
      learningSignalsOptIn: false,
      delegatedRoutineRequiresApproval: false,
    },
  });
  const reread = (await (await appFor("alice").request(path)).json()) as {
    preferences: UserPreferences & { skin?: unknown };
  };
  expect(reread.preferences.messageListEmphasis).toBe("agent");
  expect(reread.preferences.skin).toBeUndefined();
});

test("a look key that is not a string is refused like any other malformed field", async () => {
  const { appFor } = fixture();
  const malformed = await appFor("alice").request(path, patch({ skin: 42 }));
  expect(malformed.status).toBe(400);
});

test("check-ins start on, and a person's off is kept without touching the others", async () => {
  // Off stops every one of this person's Bots checking in; the default keeps them checking.
  const { appFor } = fixture();
  const alice = appFor("alice");
  expect((await (await alice.request(path)).json()).preferences.proactive).toBe(
    "on",
  );
  const saved = await alice.request(path, patch({ proactive: "off" }));
  expect(saved.status).toBe(200);
  expect(await (await appFor("alice").request(path)).json()).toEqual({
    preferences: {
      messageListEmphasis: "thread",
      selfHostBannerDismissed: false,
      narration: null,
      proactive: "off",
      skillsReviseRequiresApproval: false,
      learningSignalsOptIn: false,
      delegatedRoutineRequiresApproval: false,
    },
  });
  expect(
    (await (await appFor("bob").request(path)).json()).preferences.proactive,
  ).toBe("on");
  await alice.request(path, patch({ proactive: "on" }));
  expect(
    (await (await appFor("alice").request(path)).json()).preferences.proactive,
  ).toBe("on");
});
