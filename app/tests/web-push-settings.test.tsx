import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { WebPushSection } from "@/components/settings/web-push";
import {
  pushKeyBytes,
  webPushSupportOf,
  webPushUiState,
} from "@/lib/push/web-push";
import { settleReactWork } from "./settle-react-work";

/**
 * #282 — Settings › Notifications › Alerts on this device.
 *
 * The browser is faked at the three APIs the section reads: Notification's permission, the service
 * worker's registration, and the PushManager. The server is the fake `fetch`; the test checks the
 * exact body the route receives, because the endpoint and keys must leave the page only through it.
 */

const KEY =
  "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U";
const ENDPOINT = "https://push.example.test/subscription/abc";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalPushManager = (window as { PushManager?: unknown }).PushManager;
  originalUserAgent = navigator.userAgent;
});
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
const originalNotification = globalThis.Notification;
let originalPushManager: unknown;
let originalUserAgent = "";

afterEach(() => {
  global.fetch = originalFetch;
  if (originalNotification === undefined) {
    delete (globalThis as { Notification?: unknown }).Notification;
  } else {
    globalThis.Notification = originalNotification;
  }
  (window as { PushManager?: unknown }).PushManager = originalPushManager;
  Object.defineProperty(navigator, "userAgent", {
    configurable: true,
    value: originalUserAgent,
  });
});

const fakeNotification = {
  permission: "default" as NotificationPermission,
  requestPermission: async (): Promise<NotificationPermission> =>
    fakeNotification.permission,
};

type Written = { method: string; path: string; body: unknown };
let writes: Written[] = [];
let unsubscribeCalls = 0;
let current: FakeSubscription | null = null;

class FakeSubscription {
  endpoint = ENDPOINT;
  options: PushSubscriptionOptions = {
    userVisibleOnly: true,
    applicationServerKey: pushKeyBytes(KEY).buffer,
  };

  toJSON(): PushSubscriptionJSON {
    return {
      endpoint: this.endpoint,
      expirationTime: null,
      keys: { p256dh: "p256dh-value", auth: "auth-value" },
    };
  }

  async unsubscribe(): Promise<boolean> {
    unsubscribeCalls += 1;
    if (current === this) current = null;
    return true;
  }
}

function serving({
  existing = false,
  unavailable = false,
}: {
  existing?: boolean;
  unavailable?: boolean;
} = {}) {
  writes = [];
  unsubscribeCalls = 0;
  current = existing ? new FakeSubscription() : null;
  fakeNotification.permission = "default";
  globalThis.Notification = fakeNotification as unknown as typeof Notification;
  (window as { PushManager?: unknown }).PushManager = class PushManager {};
  Object.defineProperty(window, "isSecureContext", {
    configurable: true,
    value: true,
  });

  const registration = {
    pushManager: {
      getSubscription: async () => current,
      subscribe: async () => {
        current = new FakeSubscription();
        return current;
      },
    },
  };
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: {
      getRegistration: async () => registration,
      register: async () => registration,
      ready: Promise.resolve(registration),
    },
  });
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const path = String(input).split("?")[0] ?? String(input);
      const method = init?.method ?? "GET";
      if (method !== "GET") {
        writes.push({
          method,
          path,
          body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
        });
      }
      if (path === "/api/push/web/key") {
        if (method === "GET") {
          return unavailable
            ? Response.json({ code: "web_push_unavailable" }, { status: 503 })
            : Response.json({ publicKey: KEY });
        }
      }
      if (path === "/api/push/web/subscribe") {
        return method === "DELETE"
          ? new Response(null, { status: 204 })
          : Response.json({ id: "subscription-1" }, { status: 201 });
      }
      return new Response(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
}

function draw() {
  return render(<WebPushSection />);
}

test("off offers the switch and turning it on subscribes and registers this browser", async () => {
  serving();
  fakeNotification.permission = "default";
  const view = draw();
  const toggle = await view.findByRole("switch", {
    name: "Alerts on this device",
  });
  expect(toggle.getAttribute("aria-checked")).toBe("false");

  fakeNotification.permission = "granted";
  fireEvent.click(toggle);

  await waitFor(() =>
    expect(
      view
        .getByRole("switch", { name: "Alerts on this device" })
        .getAttribute("aria-checked"),
    ).toBe("true"),
  );
  expect(writes).toEqual([
    {
      method: "POST",
      path: "/api/push/web/subscribe",
      body: {
        subscription: {
          endpoint: ENDPOINT,
          expirationTime: null,
          keys: { p256dh: "p256dh-value", auth: "auth-value" },
        },
      },
    },
  ]);
});

test("a slow first read cannot turn the switch back off after a successful enable", async () => {
  serving();
  fakeNotification.permission = "granted";
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  const registration = (await navigator.serviceWorker.getRegistration("/")) as {
    pushManager: {
      getSubscription: () => Promise<FakeSubscription | null>;
    };
  };
  registration.pushManager.getSubscription = async () => {
    calls += 1;
    // The read the section started when it mounted: it resolves late, carrying what was true
    // before the person pressed the switch.
    if (calls === 1) {
      await gate;
      return null;
    }
    return current;
  };

  const view = draw();
  const toggle = await view.findByRole("switch", {
    name: "Alerts on this device",
  });
  expect(toggle.getAttribute("aria-checked")).toBe("false");

  fireEvent.click(toggle);
  await waitFor(() =>
    expect(
      view
        .getByRole("switch", { name: "Alerts on this device" })
        .getAttribute("aria-checked"),
    ).toBe("true"),
  );

  release();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(
    view
      .getByRole("switch", { name: "Alerts on this device" })
      .getAttribute("aria-checked"),
  ).toBe("true");
});

test("on turns off: unsubscribes in the browser and deletes the server's copy", async () => {
  serving({ existing: true });
  fakeNotification.permission = "granted";
  const view = draw();
  const toggle = await view.findByRole("switch", {
    name: "Alerts on this device",
  });
  expect(toggle.getAttribute("aria-checked")).toBe("true");

  fireEvent.click(toggle);

  await waitFor(() =>
    expect(
      view
        .getByRole("switch", { name: "Alerts on this device" })
        .getAttribute("aria-checked"),
    ).toBe("false"),
  );
  expect(unsubscribeCalls).toBe(1);
  expect(writes).toEqual([
    {
      method: "DELETE",
      path: "/api/push/web/subscribe",
      body: { endpoint: ENDPOINT },
    },
  ]);
});

test("a server without VAPID keys says alerts are not set up here", async () => {
  serving({ unavailable: true });
  fakeNotification.permission = "granted";
  const view = draw();
  fireEvent.click(
    await view.findByRole("switch", { name: "Alerts on this device" }),
  );
  expect(
    await view.findByText("Alerts are not set up on this server."),
  ).toBeTruthy();
  expect(writes).toEqual([]);
});

test("denied says what to change in the browser and offers no switch", async () => {
  serving();
  fakeNotification.permission = "denied";
  const view = draw();
  expect(
    await view.findByText(
      "Alerts are blocked for this site. Allow them in your browser's settings, then come back.",
    ),
  ).toBeTruthy();
  expect(view.queryByRole("switch")).toBeNull();
});

test("an iPhone outside the Home Screen gets the install sentence, not a switch", async () => {
  serving();
  (window as { PushManager?: unknown }).PushManager = undefined;
  Object.defineProperty(navigator, "userAgent", {
    configurable: true,
    value:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1",
  });
  const view = draw();
  expect(
    await view.findByText(/On iPhone, add Turno to the Home Screen from/),
  ).toBeTruthy();
  expect(view.queryByRole("switch")).toBeNull();
});

test("a browser without PushManager is unsupported, and the pure state follows the four cases", () => {
  expect(
    webPushSupportOf({
      secure: true,
      serviceWorker: true,
      pushManager: false,
      notification: true,
      device: { family: "other", install: "browser", phone: false },
    }),
  ).toBe("unsupported");
  expect(
    webPushUiState({
      support: "ok",
      permission: "denied",
      subscribed: false,
    }),
  ).toBe("denied");
  expect(
    webPushUiState({
      support: "ok",
      permission: "granted",
      subscribed: false,
    }),
  ).toBe("off");
  expect(
    webPushUiState({
      support: "ok",
      permission: "granted",
      subscribed: true,
    }),
  ).toBe("on");
});
