import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { accountQueryOptions } from "@/lib/auth/account";
import { installDesktopShell } from "./desktop-shell.fixture";

/*
 * THE ACCOUNT ON THIS MAC (#391, security review point 3). The identity never enters the local
 * server: the desktop app keeps it and the screen reads it by command. There is no route to ask,
 * no dev-actor, and no address the page can choose, so these tests hold the page to `account` and
 * fail if it starts asking `/api/me/account` again.
 */

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});

afterAll(async () => {
  await GlobalRegistrator.unregister();
});

const ACCOUNT = {
  linked: true,
  identity: { id: "person-1", email: "ana@example.com", name: "Ana" },
};

function clearShell() {
  (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = undefined;
}

afterEach(clearShell);

async function state(options: Parameters<typeof installDesktopShell>[0] = {}) {
  const { calls } = installDesktopShell(options);
  const answer = await accountQueryOptions().queryFn?.({} as never);
  return { answer, calls };
}

describe("the account this Mac is signed in to", () => {
  test("is read by the desktop command, never by a route", async () => {
    const { answer, calls } = await state({ account: ACCOUNT });
    expect(calls.map((call) => call.command)).toEqual([
      "plugin:openbot-desktop|account",
    ]);
    expect(answer).toEqual({
      linked: true,
      account: { id: "person-1", email: "ana@example.com", name: "Ana" },
    });
  });

  test("a name the server left empty is the e-mail, which the menu can show", async () => {
    const { answer } = await state({
      account: {
        linked: true,
        identity: { id: "person-1", email: "ana@example.com", name: "  " },
      },
    });
    expect(answer).toEqual({
      linked: true,
      account: {
        id: "person-1",
        email: "ana@example.com",
        name: "ana@example.com",
      },
    });
  });

  test("no account, an older app and a browser all read as not linked", async () => {
    // An app from before this command answers nothing.
    expect((await state()).answer).toEqual({
      linked: false,
      account: null,
    });
    expect((await state({ account: { linked: false } })).answer).toEqual({
      linked: false,
      account: null,
    });
    // A browser has no desktop app to ask.
    clearShell();
    const answer = await accountQueryOptions().queryFn?.({} as never);
    expect(answer).toEqual({ linked: false, account: null });
  });
});
