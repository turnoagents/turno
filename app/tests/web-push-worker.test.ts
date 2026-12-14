import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

/**
 * #282 — the service worker's two events, without a browser.
 *
 * `sw.js` is shipped as plain JavaScript, so the test evaluates the real file with a fake `self`:
 * the push event must show the server's title, body and URL, and a click must focus an app tab and
 * navigate it (or open a new one). A worker that quietly drops the URL is the difference between an
 * alert that opens the conversation and one that opens the home page.
 */

type Listener = (event: unknown) => void;

type Shown = { title: string; options: Record<string, unknown> };

function loadWorker() {
  const listeners = new Map<string, Listener>();
  const shown: Shown[] = [];
  let opened: string | null = null;
  let focused = 0;
  let navigated: string | null = null;
  const windows: {
    url: string;
    focus: () => Promise<void>;
    navigate: (url: string) => Promise<void>;
  }[] = [];

  const self = {
    addEventListener(type: string, listener: Listener) {
      listeners.set(type, listener);
    },
    location: { origin: "https://turno.test" },
    registration: {
      showNotification: async (
        title: string,
        options: Record<string, unknown>,
      ) => {
        shown.push({ title, options });
      },
    },
    clients: {
      matchAll: async () => windows,
      openWindow: async (url: string) => {
        opened = url;
      },
    },
  };

  const source = readFileSync(
    new URL("../public/sw.js", import.meta.url),
    "utf8",
  );
  new Function("self", source)(self);
  return {
    listeners,
    shown,
    windows,
    opened: () => opened,
    focused: () => focused,
    navigated: () => navigated,
    addWindow(url: string) {
      windows.push({
        url,
        focus: async () => {
          focused += 1;
        },
        navigate: async (next: string) => {
          navigated = next;
        },
      });
    },
  };
}

test("a push shows the server's title, body and URL", async () => {
  const worker = loadWorker();
  let shown: Promise<unknown> | null = null;
  worker.listeners.get("push")?.({
    data: {
      json: () => ({
        title: "Nova resposta",
        body: "A Ana terminou o resumo.",
        url: "/channel/abc",
      }),
    },
    waitUntil: (promise: Promise<unknown>) => {
      shown = promise;
    },
  });
  await shown;

  expect(worker.shown).toEqual([
    {
      title: "Nova resposta",
      options: {
        body: "A Ana terminou o resumo.",
        icon: "/icon-512.png",
        badge: "/icon-512.png",
        data: { url: "/channel/abc" },
      },
    },
  ]);
});

test("a generic web-push shape keeps its notification and data", async () => {
  const worker = loadWorker();
  let shown: Promise<unknown> | null = null;
  worker.listeners.get("push")?.({
    data: {
      json: () => ({
        notification: { title: "Aprovação", body: "O agente precisa de você." },
        data: { url: "/channel/xyz" },
      }),
    },
    waitUntil: (promise: Promise<unknown>) => {
      shown = promise;
    },
  });
  await shown;
  expect(worker.shown[0]).toEqual({
    title: "Aprovação",
    options: {
      body: "O agente precisa de você.",
      icon: "/icon-512.png",
      badge: "/icon-512.png",
      data: { url: "/channel/xyz" },
    },
  });
});

test("a click focuses an open app tab and navigates it to the payload URL", async () => {
  const worker = loadWorker();
  worker.addWindow("https://turno.test/bots");
  let clicked: Promise<unknown> | null = null;
  worker.listeners.get("notificationclick")?.({
    notification: {
      data: { url: "/channel/abc" },
      close: () => undefined,
    },
    waitUntil: (promise: Promise<unknown>) => {
      clicked = promise;
    },
  });
  await clicked;

  expect(worker.focused()).toBe(1);
  expect(worker.navigated()).toBe("https://turno.test/channel/abc");
  expect(worker.opened()).toBeNull();
});

test("with no app tab open, a click opens the payload URL", async () => {
  const worker = loadWorker();
  let clicked: Promise<unknown> | null = null;
  worker.listeners.get("notificationclick")?.({
    notification: {
      data: { url: "/channel/abc?requestId=1" },
      close: () => undefined,
    },
    waitUntil: (promise: Promise<unknown>) => {
      clicked = promise;
    },
  });
  await clicked;

  expect(worker.opened()).toBe("https://turno.test/channel/abc?requestId=1");
});
