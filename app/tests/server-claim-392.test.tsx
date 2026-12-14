import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  within,
} from "@testing-library/react";
import { OtherComputerDialog } from "@/components/servers/new-server-dialog";
import i18n from "@/i18n";
import { claimKeys, localTime } from "@/lib/servers/claims";
import { accountServerKeys } from "@/lib/servers/queries";
import { settleReactWork } from "./settle-react-work";

/*
 * #392 & #103's screen, reached from "Other options › New server on another computer": the command
 * that installs Turno elsewhere, live installation progress, failure reporting, desktop opening,
 * and automatic list invalidation when registered.
 */

const CLAIM = {
  claim: "tc_9xQ2",
  expiresAt: "2026-11-21T18:15:00.000Z",
  expiresInSeconds: 900,
  command:
    "{ echo TURNO_CLAIM=tc_9xQ2; echo TURNO_ACCOUNT_URL=https://app.turnoagents.com; curl -fsSL https://app.turnoagents.com/install-server.sh; } | sudo bash -s",
  commandForAgent:
    "Install a Turno server on this machine and connect it to the account.",
};

let REAL_TAURI: unknown;
const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
  },
});

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  REAL_TAURI = (window as { __TAURI_INTERNALS__?: unknown })
    .__TAURI_INTERNALS__;
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ =
    REAL_TAURI;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function renderDialog() {
  serveClaim();
  return render(
    <QueryClientProvider client={queryClient}>
      <OtherComputerDialog onOpenChange={() => {}} open />
    </QueryClientProvider>,
  );
}

let claimsMade = 0;
function serveClaim() {
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost/");
      if (url.pathname === "/api/servers/claims") {
        claimsMade += 1;
        return new Response(JSON.stringify(CLAIM), {
          status: 201,
          headers: { "content-type": "application/json" },
        });
      }
      // The window asks for the claim's state as soon as it opens: it is waiting until a test says otherwise.
      if (url.pathname === `/api/servers/claims/${CLAIM.claim}`) {
        return Response.json({
          state: "waiting",
          expiresAt: CLAIM.expiresAt,
          secondsLeft: 742,
        });
      }
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: (globalThis.fetch as typeof fetch).preconnect },
  );
}

/** The command is there as soon as the window opens: nothing to press first (Figma 491:501504). */
async function openOther(view: ReturnType<typeof renderDialog>) {
  return view.findByTestId("claim-command");
}

test("the command appears with its two ways to copy and its expiry", async () => {
  await i18n.changeLanguage("en");
  const view = renderDialog();
  const block = await openOther(view);
  expect(block.textContent).toContain("install-server.sh");
  expect(view.getByTestId("claim-copy")).toBeTruthy();
  expect(view.getByTestId("claim-copy-agent")).toBeTruthy();
  const expected = localTime(CLAIM.expiresAt, "en-US");
  expect(view.getByText(`Works once. Expires at ${expected}.`)).toBeTruthy();
});

test("while it waits, the screen says so", async () => {
  await i18n.changeLanguage("en");
  const view = renderDialog();
  await openOther(view);
  queryClient.setQueryData(claimKeys.one(CLAIM.claim), {
    state: "waiting",
    expiresAt: CLAIM.expiresAt,
    secondsLeft: 742,
  });
  const waiting = await view.findByTestId("claim-waiting");
  expect(waiting.textContent).toContain(
    "Waiting for the command to run on your server",
  );
});

test("while installing, the screen shows the live installation step (#103)", async () => {
  await i18n.changeLanguage("en");
  const view = renderDialog();
  await openOther(view);
  queryClient.setQueryData(claimKeys.one(CLAIM.claim), {
    state: "installing",
    step: "installing",
    expiresAt: CLAIM.expiresAt,
    secondsLeft: 720,
  });
  const installing = await view.findByTestId("claim-installing");
  expect(installing.textContent).toContain("Installing Turno");
  expect(installing.textContent).toContain("Joining your account");
});

test("when installation fails, the screen displays the failure reason (#103)", async () => {
  await i18n.changeLanguage("en");
  const view = renderDialog();
  await openOther(view);
  queryClient.setQueryData(claimKeys.one(CLAIM.claim), {
    state: "failed",
    code: "insufficient_ram",
    message: "Not enough RAM (2048 MB). Turno needs at least 3.5 GB.",
    expiresAt: CLAIM.expiresAt,
    secondsLeft: 700,
  });
  const failed = await view.findByTestId("claim-failed");
  expect(failed.textContent).toContain("at least 4 GB of RAM");
  // The installer's own sentence is in Portuguese; an English screen does not mix the two.
  expect(failed.textContent).not.toContain("Not enough RAM");
  expect(failed.textContent).toContain("run the same command again");
  expect(view.getByTestId("claim-copy-again")).toBeTruthy();
  expect(view.queryByTestId("claim-waiting")).toBeNull();
});

test("once the server registers, Open server appears and accountServerKeys.all is invalidated (#103)", async () => {
  await i18n.changeLanguage("en");
  let invalidated = false;
  const originalInvalidate = queryClient.invalidateQueries.bind(queryClient);
  queryClient.invalidateQueries = ((filters: unknown) => {
    const key = (filters as { queryKey?: unknown })?.queryKey;
    if (Array.isArray(key) && key[0] === accountServerKeys.all[0]) {
      invalidated = true;
    }
    return originalInvalidate(filters as never);
  }) as typeof queryClient.invalidateQueries;

  try {
    const view = renderDialog();
    await openOther(view);
    await act(async () => {
      queryClient.setQueryData(claimKeys.one(CLAIM.claim), {
        state: "registered",
        expiresAt: CLAIM.expiresAt,
        secondsLeft: 700,
        server: {
          id: "srv_1",
          name: "VPS da Ana",
          address: "https://time.acme.com",
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const registered = await view.findByTestId("claim-registered");
    expect(
      within(registered).getByText("VPS da Ana is connected"),
    ).toBeTruthy();
    expect(view.getByText("Open server")).toBeTruthy();
    expect(view.queryByTestId("claim-waiting")).toBeNull();
    expect(invalidated).toBe(true);
  } finally {
    queryClient.invalidateQueries = originalInvalidate;
  }
});

test("on desktop, Open server switches inside the Mac app instead of window.location.assign (#103)", async () => {
  await i18n.changeLanguage("en");
  const invoked: { cmd: string; args: unknown }[] = [];
  (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
    transformCallback: () => 0,
    invoke: async (cmd: string, args?: unknown) => {
      invoked.push({ cmd, args });
      return null;
    },
  };

  const view = renderDialog();
  await openOther(view);
  await act(async () => {
    queryClient.setQueryData(claimKeys.one(CLAIM.claim), {
      state: "registered",
      expiresAt: CLAIM.expiresAt,
      secondsLeft: 700,
      server: {
        id: "srv_1",
        name: "VPS da Ana",
        address: "https://time.acme.com",
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  const openBtn = await view.findByText("Open server");
  await act(async () => {
    fireEvent.click(openBtn);
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
  expect(
    invoked.some(
      (call) =>
        call.cmd === "plugin:openbot-desktop|choose_server" &&
        (call.args as { address?: string })?.address ===
          "https://time.acme.com",
    ),
  ).toBe(true);
});

test("an expired claim says so and offers a new command", async () => {
  await i18n.changeLanguage("en");
  const view = renderDialog();
  await openOther(view);
  queryClient.setQueryData(claimKeys.one(CLAIM.claim), {
    state: "expired",
    expiresAt: CLAIM.expiresAt,
    secondsLeft: 0,
  });
  const expired = await view.findByTestId("claim-expired");
  expect(expired.textContent).toContain("Make a new command");
  expect(view.getByText("This command has expired.")).toBeTruthy();
  expect(view.getByTestId("claim-new")).toBeTruthy();
});

test("the poll asks every three seconds while waiting or installing and stops after (#103)", async () => {
  const { claimStateQueryOptions } = await import("@/lib/servers/claims");
  const options = claimStateQueryOptions("tc_9xQ2");
  const interval = options.refetchInterval;
  expect(typeof interval).toBe("function");
  const ask = interval as (query: {
    state: { data?: { state: string } };
  }) => number | false;
  expect(ask({ state: { data: { state: "waiting" } } })).toBe(3000);
  expect(ask({ state: { data: { state: "installing" } } })).toBe(3000);
  expect(ask({ state: { data: { state: "failed" } } })).toBe(3000);
  expect(ask({ state: { data: { state: "registered" } } })).toBe(false);
  expect(ask({ state: { data: { state: "expired" } } })).toBe(false);
});

test("opening the window again goes on with the same command; New command makes another", async () => {
  await i18n.changeLanguage("en");
  claimsMade = 0;
  const first = renderDialog();
  await openOther(first);
  first.unmount();
  const second = renderDialog();
  await openOther(second);
  expect(claimsMade).toBe(1);
  await act(async () => {
    fireEvent.click(second.getByTestId("claim-new"));
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
  expect(claimsMade).toBe(2);
});
