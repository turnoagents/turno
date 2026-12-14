import { afterEach, describe, expect, jest, mock, test } from "bun:test";
import { COPIED_PASSWORD_CLEAR_MS, copySavedPassword } from "./mutations";

const PASSWORD = "Tr0ub4dor&3-never-show-me";
const realFetch = globalThis.fetch;

function fakeClipboard() {
  let value = "";
  return {
    get value() {
      return value;
    },
    writeText: mock(async (text: string) => {
      value = text;
    }),
    readText: mock(async () => value),
  };
}

describe("copying a saved password", () => {
  afterEach(() => {
    globalThis.fetch = realFetch;
    jest.useRealTimers();
  });

  test("asks the server with a POST and puts the password on the clipboard, nowhere else", async () => {
    const calls: { url: string; method?: string }[] = [];
    globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method });
      return new Response(
        JSON.stringify({ username: "alice", password: PASSWORD }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;
    const clipboard = fakeClipboard();
    const result = await copySavedPassword("login 1", clipboard, false);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toContain("/api/passwords/login%201/copy");
    expect(calls[0]?.method).toBe("POST");
    expect(clipboard.value).toBe(PASSWORD);
    expect(JSON.stringify(result)).not.toContain(PASSWORD);
    // A browser cannot promise to clear it.
    expect(result).toEqual({ clears: false });
  });

  test("in the Desktop window, empties the clipboard after 30 s only if it still holds the password", async () => {
    jest.useFakeTimers();
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ username: "a", password: PASSWORD }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch;

    const untouched = fakeClipboard();
    expect(await copySavedPassword("x", untouched, true)).toEqual({
      clears: true,
    });
    jest.advanceTimersByTime(COPIED_PASSWORD_CLEAR_MS);
    await Promise.resolve();
    await Promise.resolve();
    expect(untouched.value).toBe("");

    const replaced = fakeClipboard();
    await copySavedPassword("x", replaced, true);
    await replaced.writeText("something the person copied later");
    jest.advanceTimersByTime(COPIED_PASSWORD_CLEAR_MS);
    await Promise.resolve();
    await Promise.resolve();
    expect(replaced.value).toBe("something the person copied later");
  });

  test("a refusal copies nothing", async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          error: "Only you, signed in to Turno, can copy a password.",
        }),
        {
          status: 403,
          headers: { "content-type": "application/json" },
        },
      )) as unknown as typeof fetch;
    const clipboard = fakeClipboard();
    await expect(copySavedPassword("x", clipboard, true)).rejects.toThrow();
    expect(clipboard.writeText).not.toHaveBeenCalled();
  });
});
