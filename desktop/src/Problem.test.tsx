import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { previewBoundary } from "./tauri-boundary";

let invokeCalls: Array<{ command: string; args?: unknown }> = [];
let invokeFailure: string | null = null;

/*
 * THE BOUNDARY, ANSWERED HERE (#445, r6). A module mock replaces `@tauri-apps/api/core` for every file
 * that comes after this one in the same process, which is how the suite lost ~127 tests; the product
 * reaches the shell through `tauri-boundary` now, and this installs its own answer for the length of
 * the file.
 */
let restoreBoundary: () => void = () => {};

const { Failure, InlineFailure, LocaleSwitch, TroubleshootingLogs } =
  await import("./Problem");

const previousSupportUrl = process.env.VITE_OPENBOT_SUPPORT_URL;

beforeAll(() => {
  GlobalRegistrator.register({
    settings: { navigation: { disableChildPageNavigation: true } },
  });
  restoreBoundary = previewBoundary({
    invoke: (command: string, args?: unknown) => {
      invokeCalls.push({ command, args });
      if (invokeFailure) return Promise.reject(invokeFailure);
      return Promise.resolve(null);
    },
  }).install();
});
afterEach(() => {
  invokeCalls = [];
  invokeFailure = null;
  if (previousSupportUrl === undefined)
    delete process.env.VITE_OPENBOT_SUPPORT_URL;
  else process.env.VITE_OPENBOT_SUPPORT_URL = previousSupportUrl;
  cleanup();
});
afterAll(async () => {
  restoreBoundary();
  await GlobalRegistrator.unregister();
});

test("problem_ui_has_no_credential_restore_action", () => {
  const view = render(
    <Failure
      problem={{
        said: "Synthetic credential failure.",
        detail: "synthetic path refusal",
      }}
    />,
  );

  expect(view.getByRole("alert").textContent).toContain(
    "Synthetic credential failure.",
  );
  // Only the troubleshooting logs' own buttons: nothing that restores a credential.
  expect(
    view.getAllByRole("button").map((button) => button.textContent),
  ).toEqual(["Copy logs", "Save to a file"]);
  expect(invokeCalls).toEqual([]);
});

test("a command in a failure is a block of its own, not words in the sentence", () => {
  /*
   * #143: `brew install docker-compose` used to sit inside the sentence, so copying the command took
   * the prose with it. It is now its own `<pre><code>`; a name in backticks (`docker-compose`, on the
   * PATH) stays inline as code, without the backticks showing.
   */
  const said =
    "Falta ao Turno uma peça. Se voltar a acontecer: Instale o Compose v2: " +
    "`brew install docker-compose`, ou instale o Docker Desktop, e confira que " +
    "`docker-compose` está no PATH.";
  const view = render(<Failure problem={{ said }} />);
  const block = view.getByRole("alert").querySelector("pre.said-command");
  expect(block?.textContent).toBe("brew install docker-compose");
  // The sentence does not carry the command, and no backtick is left on screen.
  const prose = [...view.getByRole("alert").querySelectorAll("p")]
    .map((one) => one.textContent ?? "")
    .join(" ");
  expect(prose).not.toContain("brew install");
  expect(view.getByRole("alert").textContent).not.toContain("`");
  // The name on the PATH is inline code, so it is still marked as code.
  expect(
    [...view.getByRole("alert").querySelectorAll("code")].map(
      (one) => one.textContent,
    ),
  ).toEqual(["brew install docker-compose", "docker-compose"]);
});

test("a failure offers its troubleshooting logs, with what failed", async () => {
  const copied: string[] = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text: string) => void copied.push(text) },
  });
  const view = render(
    <Failure problem={{ said: "Turno couldn't start.", detail: "exit 1" }} />,
  );
  expect(view.getByRole("alert").textContent).toContain(
    "Send these logs to the Turno team",
  );

  fireEvent.click(view.getByRole("button", { name: "Copy logs" }));
  await view.findByRole("button", { name: "Copied" });
  expect(invokeCalls[0]).toEqual({
    command: "troubleshooting_logs",
    args: { failure: "Turno couldn't start.\nexit 1" },
  });
  // The stub answers null; what reaches the clipboard is whatever the native side returned.
  expect(copied).toEqual([null as unknown as string]);

  fireEvent.click(view.getByRole("button", { name: "Save to a file" }));
  expect(invokeCalls[1]).toEqual({
    command: "save_troubleshooting_logs",
    args: { failure: "Turno couldn't start.\nexit 1" },
  });
  await view.findByText("Saved in the log folder.");
});

test("the logs say what is taken out before they are pasted anywhere", () => {
  const view = render(<TroubleshootingLogs />);
  expect(view.container.textContent).toContain(
    "Turno hides anything shaped like a key, a token or an email address",
  );
});

test("troubleshooting logs that cannot be saved say so", async () => {
  invokeFailure = "synthetic refusal";
  const view = render(<TroubleshootingLogs />);
  fireEvent.click(view.getByRole("button", { name: "Save to a file" }));
  await view.findByText("Couldn't save the logs. Try Copy logs.");
  expect(invokeCalls).toEqual([
    { command: "save_troubleshooting_logs", args: { failure: null } },
  ]);
});

for (const Component of [Failure, InlineFailure]) {
  test(`${Component.name} offers external setup help without including error data`, () => {
    delete process.env.VITE_OPENBOT_SUPPORT_URL;
    const view = render(
      <Component
        problem={{
          said: "Synthetic start failure for private-user@example.test.",
          detail: "API_KEY=synthetic-private-key /Users/private-user/install",
        }}
      />,
    );
    const help = view.getByRole("link", { name: "Get setup help" });
    expect(help.getAttribute("href")).toBe(
      "https://github.com/turnoagents/releases",
    );
    expect(help.getAttribute("target")).toBe("_blank");
    expect(help.getAttribute("rel")).toBe("noreferrer");
    expect(invokeCalls).toEqual([]);
    fireEvent.click(help);
    expect(invokeCalls).toEqual([
      {
        command: "plugin:opener|open_url",
        args: {
          url: "https://github.com/turnoagents/releases",
        },
      },
    ]);
  });
}

test("setup help honors a branded support URL", () => {
  process.env.VITE_OPENBOT_SUPPORT_URL = "https://support.example.test/openbot";
  const view = render(<Failure problem={{ said: "Synthetic failure." }} />);
  expect(
    view.getByRole("link", { name: "Get setup help" }).getAttribute("href"),
  ).toBe("https://support.example.test/openbot");
  fireEvent.click(view.getByRole("link", { name: "Get setup help" }));
  expect(invokeCalls).toEqual([
    {
      command: "plugin:opener|open_url",
      args: { url: "https://support.example.test/openbot" },
    },
  ]);
});

test("setup help reports a failed browser open and allows retry", async () => {
  delete process.env.VITE_OPENBOT_SUPPORT_URL;
  invokeFailure = "synthetic browser refusal";
  const view = render(<Failure problem={{ said: "Synthetic failure." }} />);
  const help = view.getByRole("link", { name: "Get setup help" });

  fireEvent.click(help);
  const failure = await view.findByText(/Could not open your browser/);
  expect(failure.textContent).toContain("synthetic browser refusal");
  expect(failure.textContent).toContain(
    "https://github.com/turnoagents/releases",
  );

  invokeFailure = null;
  fireEvent.click(help);
  await waitFor(() =>
    expect(view.queryByText(/Could not open your browser/) === null).toBe(true),
  );
  expect(invokeCalls).toHaveLength(2);
});

/**
 * A FAILURE THAT NAMES ITS STEP AND OFFERS A WAY OUT (#445, CEO 22/11).
 *
 * The setup's failure screen said only "the agents could not be prepared": no step, no back, and a
 * repeat of the same failure read exactly like the first. The card now says where it stopped, offers
 * Back beside Try again, and on the second identical failure says that repeating is unlikely to help
 * and puts the logs first. There is deliberately no way to skip the step: without it there is no
 * database and no agents.
 */
test("a failure says which step stopped, in the screen's own words", () => {
  const view = render(
    <Failure
      problem={{ said: "Turno couldn't prepare the agents. Try again." }}
      step="Starting the services"
    />,
  );
  expect(view.getByText("Stopped at")).toBeTruthy();
  expect(view.getByText("Starting the services")).toBeTruthy();
});

test("a failure offers Try again and Back, and never a way to skip the step", () => {
  let retried = 0;
  let wentBack = 0;
  const view = render(
    <Failure
      onBack={() => void wentBack++}
      onRetry={() => void retried++}
      problem={{ said: "Turno couldn't prepare the agents. Try again." }}
    />,
  );
  fireEvent.click(view.getByRole("button", { name: "Try again" }));
  fireEvent.click(view.getByRole("button", { name: "Back" }));
  expect([retried, wentBack]).toEqual([1, 1]);
  expect(view.queryByRole("button", { name: /skip/i })).toBeNull();
});

test("the second identical failure says trying again is unlikely to help, and opens the detail", () => {
  const view = render(
    <Failure
      failedBefore
      onRetry={() => {}}
      problem={{
        said: "Turno couldn't prepare the agents. Try again.",
        detail: "docker compose up: exit 1",
      }}
      step="Starting the services"
    />,
  );
  expect(view.container.textContent).toContain(
    "It stopped at the same step again.",
  );
  // The real output is already open the second time: it is what has to be handed over.
  expect(view.getByText("docker compose up: exit 1")).toBeTruthy();
});

test("a first failure keeps the detail closed, so the sentence is the whole card", () => {
  const view = render(
    <Failure problem={{ said: "Turno couldn't start.", detail: "exit 1" }} />,
  );
  const detail = view.getByText("exit 1").closest("details");
  expect(detail?.open).toBe(false);
});

/**
 * PT | EN IN THIS WINDOW (#445, Atlas's review).
 *
 * The setup window is served from `tauri://localhost` and the app from `http://127.0.0.1:<port>`, and
 * `localStorage` belongs to an origin: the app's language is not visible here, and on a fresh install
 * it does not exist. The window carries its own switch, and its own key.
 */
test("the language switch offers both, marks the current one, and reports the choice", () => {
  const chosen: string[] = [];
  const view = render(
    <LocaleSwitch locale="pt-BR" onChange={(next) => void chosen.push(next)} />,
  );
  const pt = view.getByRole("button", { name: "PT" });
  const en = view.getByRole("button", { name: "EN" });
  expect(pt.getAttribute("aria-pressed")).toBe("true");
  expect(en.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(en);
  expect(chosen).toEqual(["en"]);
});
