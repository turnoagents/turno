import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Looking at a Bot's browser never opens it (#277).
 *
 * The conversation's panel and the live screen only SHOW a browser the Bot opened. They used to ask for
 * "the page", which launches Chromium when nothing is running, so a browser that Stop had killed came
 * back within seconds while a conversation was open (108 MiB, 826 with a page, 91 after Stop, 712 again
 * after twelve seconds of a panel polling). `watchedPage` is the question that cannot launch.
 *
 * ASKED FOR BY NAME, like `browser-close-announcement.test.ts`: `profiles.ts` imports Playwright at
 * module scope.
 *
 *   bun run test:live-screen
 */

const asked = process.env.OPENBOT_LIVE_SCREEN === "1";
let root = "";
const IDLE = "COMPUTER_BROWSER_IDLE_MS";
let before: string | undefined;

beforeAll(async () => {
  if (!asked) return;
  before = process.env[IDLE];
  root = await mkdtemp(join(tmpdir(), "agent-computer-watch-"));
});

afterAll(async () => {
  if (!asked) return;
  if (before === undefined) delete process.env[IDLE];
  else process.env[IDLE] = before;
  await rm(root, { recursive: true, force: true });
});

describe.skipIf(!asked)("a panel that only looks", () => {
  test("a closed browser stays closed however often it is looked at", async () => {
    process.env.COMPUTER_BROWSER_IDLE_MS = String(30 * 60_000);
    const { createProfiles } = (await import(
      `../src/profiles?closed=${Date.now()}`
    )) as typeof import("../src/profiles");
    const profiles = createProfiles(join(root, "closed"), () => undefined);

    // Twelve rounds, the panel's poll for twelve seconds.
    for (let look = 0; look < 12; look++)
      expect(await profiles.watchedPage("looked-at")).toBeUndefined();

    expect(profiles.liveCount()).toBe(0);
    expect(profiles.isLive("looked-at")).toBe(false);
    await profiles.closeAll();
  }, 60_000);

  test("after Stop it stays closed, and the Bot acting later opens it with its login intact", async () => {
    process.env.COMPUTER_BROWSER_IDLE_MS = String(30 * 60_000);
    const { createProfiles } = (await import(
      `../src/profiles?stopped=${Date.now()}`
    )) as typeof import("../src/profiles");
    const profiles = createProfiles(join(root, "stopped"), () => undefined);
    const site = "https://example.test";

    const first = await profiles.page("agent");
    await first.context().addCookies([
      {
        name: "session",
        value: "signed-in",
        url: site,
        expires: Math.floor(Date.now() / 1000) + 86_400,
      },
    ]);
    // Open, a look answers with the Bot's own page and starts nothing.
    expect(await profiles.watchedPage("agent")).toBe(first);

    expect(await profiles.stop("agent")).toBe(true);
    for (let look = 0; look < 12; look++)
      expect(await profiles.watchedPage("agent")).toBeUndefined();
    expect(profiles.liveCount()).toBe(0);

    // The Bot acting is what opens it again, and the profile (the login) is still there.
    const again = await profiles.page("agent");
    expect(profiles.liveCount()).toBe(1);
    expect(await again.context().cookies(site)).toHaveLength(1);
    await profiles.closeAll();
  }, 90_000);

  test("looking does not keep an idle browser alive", async () => {
    process.env.COMPUTER_BROWSER_IDLE_MS = "1";
    const { createProfiles } = (await import(
      `../src/profiles?idle=${Date.now()}`
    )) as typeof import("../src/profiles");
    const told: string[] = [];
    const profiles = createProfiles(join(root, "idle"), (botId) => {
      told.push(botId);
    });

    await profiles.page("quiet");
    await new Promise((resolve) => setTimeout(resolve, 25));
    // A panel looking right before the sweep: it used to count as use and the browser stayed.
    expect(await profiles.watchedPage("quiet")).toBeDefined();
    await profiles.sweepIdleNow();

    expect(told).toEqual(["quiet"]);
    expect(profiles.liveCount()).toBe(0);
    // And the close is not undone by the next look.
    expect(await profiles.watchedPage("quiet")).toBeUndefined();
    expect(profiles.liveCount()).toBe(0);
    await profiles.closeAll();
  }, 60_000);
});
