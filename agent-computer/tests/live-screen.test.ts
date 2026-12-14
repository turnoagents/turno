import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reservePort } from "../../tests/support/reserved-port";

/**
 * The live screen, driven against the real process with a real browser.
 *
 * `viewer.test.ts` covers who owns the screen and what that lets them do, and it cannot cover
 * whether the handlers ask. That gap is the whole of this bug: every failure here reads as correct
 * in a unit test of the decision, because the decision was never the part that was wrong. So this
 * one imports `index.ts`, opens real sockets against the port it listens on, and lets it launch
 * Chromium.
 *
 * ASKED FOR BY NAME, like `tests/smoke/journey.test.ts`, and for a related reason. `index.ts` imports
 * Playwright at module scope, `playwright` is declared only in this directory's own `package.json`,
 * and CI installs the root workspaces plus the two Bots and never this one. An ungated file would
 * therefore throw on import there, and `bun run test:ci` asserts a floor on the number of tests
 * executed, so that failure reddens the build rather than skipping quietly. Reading the flag before
 * the dynamic import below is what keeps the default suite honest on a machine where Playwright was
 * never installed:
 *
 *   bun run test:live-screen
 *
 * Everything here is timing against a browser that has to start, so the waits are generous. They are
 * not the thing under test; what is under test is whether anything relaunches a browser nobody asked
 * to start, and whether input reaches a page it does not belong to.
 */

const asked = process.env.OPENBOT_LIVE_SCREEN === "1";

const TOKEN = "test-computer-token";

let BASE = "";
let WS = "";

/**
 * How long "it did not come back" has to keep being true.
 *
 * A single check one tick later cannot tell a relaunch that never happened from one still in flight:
 * `evict` reads only the browsers already running, and a launch is not one of those until it
 * finishes, so both answer `wasRunning: false`. Holding the answer across several ticks and a whole
 * cold start is what makes it mean the loop is gone rather than merely slow.
 */
const STAYS_STOPPED_MS = 9_000;

/** Long enough for a close to land and the follow loop to tick once after it. */
const AFTER_ONE_FOLLOW_TICK_MS = 1_600;
/** A cold Chromium launch here takes under two seconds; this leaves room on a slower machine. */
const LAUNCH_MS = 8_000;

/**
 * The test pages, served over HTTP by this file's own site.
 *
 * They were `data:` URLs, and `/navigate` accepts http(s) only: the navigation answered 400 and the
 * browser stayed on the egress block page. A key still "landed" in the read text whenever that page
 * happened to contain the letter ("network" has a "k"), which is how the typing cases passed while
 * proving nothing. HTTP also needs a network policy in this harness, which `openBrowser` pushes.
 */
const TYPING_PATH = "/typing";
const TEXT_FIELD_PATH = "/field";

/** A page that writes every key it receives into the body, so input that lands is readable back. */
const TYPING_PAGE =
  "<body>start</body><script>addEventListener('keydown',e=>{document.body.textContent+=e.key})</script>";

/** A focused field whose value becomes page text, so character insertion is observable via /read. */
const TEXT_FIELD_PAGE =
  "<input autofocus><output>empty</output><script>const input=document.querySelector('input');const output=document.querySelector('output');input.addEventListener('input',()=>output.textContent=input.value||'empty')</script>";

const PAGES: Record<string, string> = {
  [TYPING_PATH]: TYPING_PAGE,
  [TEXT_FIELD_PATH]: TEXT_FIELD_PAGE,
};

let root = "";
let closing: Array<() => void> = [];
/** A page for the Bot to open (#277): the live screen no longer opens a browser, so the Bot does. */
let site: { port: number; stop: (force?: boolean) => void } | undefined;

/** The Bot acting: opens its browser, which is the one thing that does. Not the screen's job any more. */
async function openBrowser(botId: string, path = "/") {
  // This harness is a bare computer, so no server ever pushed it a network policy and every address
  // was refused. The pages here are local and the test is input, not egress.
  const policy = await api("/egress-policy", botId, {
    method: "PUT",
    body: JSON.stringify({ policy: { mode: "allow_all", rules: [] } }),
  });
  expect(policy.status).toBe(200);
  const response = await api("/navigate", botId, {
    method: "POST",
    body: JSON.stringify({ url: `http://127.0.0.1:${site?.port}${path}` }),
  });
  expect(response.status).toBe(200);
}

function api(path: string, botId: string, init?: RequestInit) {
  return fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      "x-openbot-bot-id": botId,
      "x-openbot-computer-token": TOKEN,
      ...(init?.headers ?? {}),
    },
  });
}

async function takeControl(botId: string) {
  const requested = await api("/control/request", botId, {
    method: "POST",
    body: JSON.stringify({ reason: "Manual control for the screen test" }),
  });
  const state: { request: { id: string } } = await requested.json();
  const taken = await api("/control/take", botId, {
    method: "POST",
    body: JSON.stringify({ requestId: state.request.id }),
  });
  expect(taken.status).toBe(200);
}

type Frames = {
  socket: WebSocket;
  /** Every error the server sent this socket, in order. */
  errors: string[];
  /** How many times the server said "browser closed" (#277), which is not an error. */
  closed: { count: number };
  /**
   * Resolves when the connection is up, which is when the server's `open` handler starts running.
   *
   * The cold-launch window opens here, not when the socket is constructed. A socket closed before it
   * has connected never reaches the handler at all, so nothing is ever stranded and the failure this
   * file exists to catch cannot happen. Waiting for this is what puts the close inside the launch.
   */
  connected: Promise<void>;
  /** Resolves once a frame of the page has arrived, which means this socket is the one casting. */
  casting: Promise<void>;
  close: () => void;
};

function watch(botId: string): Frames {
  const socket = new WebSocket(`${WS}/stream?bot=${botId}&token=${TOKEN}`);
  const errors: string[] = [];
  const closed = { count: 0 };
  let sawFrame = () => {};
  const casting = new Promise<void>((resolve) => {
    sawFrame = resolve;
  });
  let opened = () => {};
  const connected = new Promise<void>((resolve) => {
    opened = resolve;
  });
  socket.addEventListener("open", () => opened());
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as {
      type?: string;
      error?: string;
      open?: boolean;
    };
    if (message.type === "frame") sawFrame();
    if (message.type === "browser" && message.open === false) closed.count++;
    if (message.type === "error" || message.type === "input-error")
      errors.push(message.error ?? "");
  });
  const close = () => {
    try {
      socket.close();
    } catch {
      // Already gone.
    }
  };
  closing.push(close);
  return { socket, errors, closed, connected, casting, close };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Wait for something to become true, rather than sleeping a guessed amount and hoping. */
async function until(
  what: () => boolean,
  budgetMs: number,
  why: string,
  refresh?: () => Promise<void>,
): Promise<void> {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    await refresh?.();
    if (what()) return;
    await wait(25);
  }
  throw new Error(`Timed out waiting for ${why}`);
}

/** Keep asking, and fail the moment the browser comes back rather than only at the end. */
async function staysStopped(botId: string): Promise<void> {
  const deadline = Date.now() + STAYS_STOPPED_MS;
  while (Date.now() < deadline) {
    if (await stopped(botId)) {
      throw new Error(
        "Something started the browser again after it was stopped",
      );
    }
    await wait(250);
  }
}

async function stopped(botId: string): Promise<boolean> {
  const response = await api("/computers/stop", botId, { method: "POST" });
  const body = (await response.json()) as { wasRunning?: boolean };
  return body.wasRunning === true;
}

beforeAll(async () => {
  if (!asked) return;
  root = await mkdtemp(join(tmpdir(), "agent-computer-live-screen-"));
  const port = await reservePort();
  BASE = `http://127.0.0.1:${port}`;
  WS = `ws://127.0.0.1:${port}`;
  process.env.COMPUTER_TOKEN = TOKEN;
  process.env.PORT = String(port);
  process.env.PROFILES_DIR = join(root, "profiles");
  process.env.WORKSPACE_DIR = join(root, "workspace");
  await mkdir(join(root, "profiles"), { recursive: true });
  // After the environment is set, because the module reads it while it loads, and behind the flag,
  // because this is the import that needs Playwright present.
  site = Bun.serve({
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      return new Response(PAGES[path] ?? "<h1>oi</h1>", {
        headers: { "content-type": "text/html" },
      });
    },
  });
  await import("../src/index");
});

afterAll(async () => {
  if (!asked) return;
  for (const close of closing) close();
  closing = [];
  site?.stop(true);
  // Every browser this file started, so the rest of the suite does not inherit a stray Chromium.
  for (const botId of [
    "cold-close",
    "supersede",
    "late-close",
    "wheel",
    "stop-viewer",
    "reset-viewer",
    "wont-launch",
    "still-starting",
    "punctuation",
    "opens-later",
  ]) {
    await api("/computers/stop", botId, { method: "POST" }).catch(
      () => undefined,
    );
  }
  await rm(root, { recursive: true, force: true });
  // Generous, because it is stopping real browsers: the default hook budget is shorter than a
  // Chromium shutdown and the file would fail on its own cleanup rather than on anything it tested.
}, 60_000);

describe.skipIf(!asked)(
  "a screen connecting to a closed browser (#277)",
  () => {
    test("opens nothing, says the browser is closed, and nothing starts it later", async () => {
      // Was "a socket that closes while the browser is starting": connecting used to LAUNCH the browser and
      // the test caught a follow loop that kept relaunching it after a Stop. The live screen no longer opens
      // a browser at all, so the same observable now reads the other way round: nothing was started, however
      // long the socket stayed, and the person is told "closed" (not an error).
      const botId = "cold-close";
      const viewer = watch(botId);
      await viewer.connected;
      await until(
        () => viewer.closed.count > 0,
        5_000,
        "the screen to be told the browser is closed",
      );
      expect(viewer.errors).toEqual([]);

      // Long enough for a launch and for several follow ticks.
      await wait(LAUNCH_MS);
      expect(await stopped(botId)).toBe(false);
      viewer.close();
      await staysStopped(botId);
    }, 40_000);

    test("picks the screen up when the Bot opens the browser, with no reconnect", async () => {
      const botId = "opens-later";
      const viewer = watch(botId);
      await viewer.connected;
      await until(() => viewer.closed.count > 0, 5_000, "the closed notice");

      await openBrowser(botId);
      await viewer.casting;
      expect(viewer.errors).toEqual([]);
    }, 40_000);
  },
);

describe.skipIf(!asked)("a socket that another connection replaced", () => {
  test("cannot type into the screen that replaced it, and is told so", async () => {
    // Failure 3. The input handler dispatched through whatever the session held, so the replaced
    // window's keys went into the page the current viewer was watching, and the sender heard nothing
    // because the old check returned before reaching anything that could report.
    const botId = "supersede";
    await openBrowser(botId, TYPING_PATH);

    const first = watch(botId);
    await first.casting;
    const second = watch(botId);
    await second.casting;

    await takeControl(botId);
    first.socket.send(JSON.stringify({ type: "key", key: "z" }));

    // The exact refusal, not merely some error. Dispatching through a cast the sender does not own
    // also fails, and fails loudly, so "an error arrived" passes just as well when the ownership
    // check is gone. Only the wording separates being refused from blundering into a null.
    await until(
      () => first.errors.some((e) => /no longer live/i.test(e)),
      5_000,
      "the replaced socket to be told its screen is no longer live",
    );

    const read = await api("/read", botId);
    const { text } = (await read.json()) as { text: string };
    expect(text).not.toContain("z");
  }, 30_000);
});

describe.skipIf(!asked)("a superseded socket closing later", () => {
  test("does not take the screen down with it", async () => {
    // What #191 fixed, at the level where it can actually go wrong again. Replacement does not close
    // the socket it superseded, so that socket closes on its own schedule, which on an ordinary
    // make-before-break reconnect is after the replacement is already casting. A close that stopped
    // whatever the slot held rather than naming its own socket would leave the person who just
    // reconnected watching a still image with input going nowhere, and nothing would say so.
    const botId = "late-close";
    await openBrowser(botId, TYPING_PATH);

    const first = watch(botId);
    await first.casting;
    const second = watch(botId);
    await second.casting;

    // The replaced socket goes away now, after its replacement is live.
    first.close();
    await wait(AFTER_ONE_FOLLOW_TICK_MS);

    // The survivor still owns the screen, and the proof is that its typing arrives: a cast that was
    // stopped underneath it, or an ownership it quietly lost, would refuse this instead.
    await takeControl(botId);
    // A key message carries its event since #488; without it the validation refuses before the
    // ownership check and this case proves nothing.
    second.socket.send(
      JSON.stringify({
        type: "key",
        event: "down",
        key: "k",
        code: "KeyK",
        text: "k",
      }),
    );
    second.socket.send(
      JSON.stringify({ type: "key", event: "up", key: "k", code: "KeyK" }),
    );

    let landed = "";
    await until(
      () => landed.includes("k"),
      5_000,
      "the surviving viewer's key to reach the page",
      async () => {
        const read = await api("/read", botId);
        landed = ((await read.json()) as { text: string }).text;
      },
    );

    expect(second.errors).toEqual([]);
  }, 30_000);
});

describe.skipIf(!asked)("printable punctuation from the live screen", () => {
  test("inserts a period using the browser key code sent by the surface", async () => {
    const botId = "punctuation";
    await openBrowser(botId, TEXT_FIELD_PATH);
    const viewer = watch(botId);
    await viewer.casting;
    await takeControl(botId);

    viewer.socket.send(
      JSON.stringify({
        type: "key",
        event: "down",
        key: ".",
        code: "Period",
        text: ".",
        windowsVirtualKeyCode: 190,
        modifiers: 0,
      }),
    );
    viewer.socket.send(
      JSON.stringify({
        type: "key",
        event: "up",
        key: ".",
        code: "Period",
        windowsVirtualKeyCode: 190,
        modifiers: 0,
      }),
    );
    // Older OpenBot surfaces did not send the browser keyCode. Keep their punctuation usable while
    // a deployment rolls the frontend and computer images independently.
    viewer.socket.send(
      JSON.stringify({
        type: "key",
        event: "down",
        key: ".",
        code: "Period",
        text: ".",
        modifiers: 0,
      }),
    );
    viewer.socket.send(
      JSON.stringify({
        type: "key",
        event: "up",
        key: ".",
        code: "Period",
        modifiers: 0,
      }),
    );

    let landed = "";
    await until(
      () => landed.includes(".."),
      5_000,
      "periods from current and legacy surfaces to be inserted into the focused field",
      async () => {
        const read = await api("/read", botId);
        landed = ((await read.json()) as { text: string }).text;
      },
    );

    expect(viewer.errors).toEqual([]);
  }, 30_000);
});

describe.skipIf(!asked)(
  "the wheel, with the ownership check in front of it",
  () => {
    test("still refuses the casting socket while the Bot holds it", async () => {
      // The control half of the reordering. The superseded case above runs with a person already
      // holding the wheel, so the control check is passive there and a rewiring that dropped it would
      // still pass. Here the socket genuinely owns the screen and nobody has taken control, which is
      // the only arrangement where that check is the one doing the refusing.
      const botId = "wheel";
      await openBrowser(botId, TYPING_PATH);
      // A fresh Bot starts with Bot ownership; no handoff exists to release.

      const viewer = watch(botId);
      await viewer.casting;

      // Well-formed since #488, so the refusal under test is the ownership one and not validation.
      viewer.socket.send(
        JSON.stringify({
          type: "key",
          event: "down",
          key: "q",
          code: "KeyQ",
          text: "q",
        }),
      );
      viewer.socket.send(
        JSON.stringify({ type: "key", event: "up", key: "q", code: "KeyQ" }),
      );

      await until(
        () => viewer.errors.length > 0,
        5_000,
        "the owner to be told to take control first",
      );
      expect(viewer.errors.some((e) => /control/i.test(e))).toBe(true);

      const read = await api("/read", botId);
      const { text } = (await read.json()) as { text: string };
      expect(text).not.toContain("q");
    }, 30_000);
  },
);

describe.skipIf(!asked)("stopping the computer out from under a viewer", () => {
  test("takes the screen down and does not come back", async () => {
    // Failure 2. Stopping released the wheel and left the viewer alone, so the follow loop's next
    // tick asked for a page, which starts a browser, and the computer somebody had just stopped was
    // running again a second later, refreshing its own idle timestamp every tick while it did.
    const botId = "stop-viewer";
    await openBrowser(botId);
    const viewer = watch(botId);
    await viewer.casting;

    expect(await stopped(botId)).toBe(true);

    // #277: told "browser closed" (a state, where it used to be an error that ended the screen), and the
    // viewer stays, so the screen comes back by itself when the Bot next opens a browser.
    await until(
      () => viewer.closed.count > 0,
      5_000,
      "the viewer to be told the browser closed",
    );
    expect(viewer.errors).toEqual([]);

    await staysStopped(botId);
  }, 30_000);

  test("the same holds when the computer is reset rather than stopped", async () => {
    // Reset wipes the profile as well, and had the identical hole: it released the wheel and never
    // touched the viewer. Its own response carries no `wasRunning`, so the relaunch is observed
    // through a following stop rather than through what reset itself answers.
    const botId = "reset-viewer";
    await openBrowser(botId);
    const viewer = watch(botId);
    await viewer.casting;

    await api("/computers/reset", botId, { method: "POST" });

    await until(
      () => viewer.closed.count > 0,
      5_000,
      "the viewer to be told its browser went away",
    );
    expect(viewer.errors).toEqual([]);

    await staysStopped(botId);
  }, 30_000);
});

describe.skipIf(!asked)("typing into a screen with no browser", () => {
  test("is told the browser is closed, not that the screen is starting (#277)", async () => {
    // Was "typing into a screen that is still opening": a screen with no cast used to mean a browser
    // launching, and "try again in a moment" was true. With nothing launching it would be a lie, because
    // nothing will open the browser for the person, so a closed browser says closed.
    const botId = "still-starting";
    const viewer = watch(botId);
    await viewer.connected;
    await until(() => viewer.closed.count > 0, 5_000, "the closed notice");
    viewer.socket.send(JSON.stringify({ type: "key", key: "s" }));

    await until(
      () => viewer.errors.length > 0,
      5_000,
      "the socket to be answered about its closed browser",
    );

    expect(viewer.errors[0]).toMatch(/browser is closed/i);
    expect(viewer.errors[0]).not.toMatch(/still starting/i);
  }, 40_000);
});

describe.skipIf(!asked)("a screen whose browser could not be started", () => {
  test("is told it is closed, and nothing tries to start it (#277)", async () => {
    // Was "says so and leaves nothing holding the session" through a profile path that was a file, so the
    // screen's own launch failed. The screen no longer launches, so there is no launch to fail: it says
    // closed, stays quiet, and the claim is released with the socket (`viewer.test.ts` pins that half).
    const botId = "wont-launch";
    await writeFile(join(root, "profiles", botId), "not a directory");

    const viewer = watch(botId);
    await viewer.connected;
    await until(
      () => viewer.closed.count > 0,
      5_000,
      "the socket to be told the browser is closed",
    );
    await wait(AFTER_ONE_FOLLOW_TICK_MS);

    expect(viewer.errors).toEqual([]);
    expect(viewer.socket.readyState).toBe(WebSocket.OPEN);
    viewer.close();
  }, 40_000);
});
