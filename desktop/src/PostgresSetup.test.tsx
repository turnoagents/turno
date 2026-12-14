import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { previewBoundary } from "./tauri-boundary";

const calls: Array<{ command: string; args?: unknown }> = [];
let failInstall = false;
/** What the stub rejects with; the sentence and kind come from the native side. */
let failWith: {
  said: string;
  detail?: string;
  kind?: string;
  database_reset?: string;
  leftover_reset?: string[];
  leftover_containers?: string[];
} = {
  said: "The local software could not be installed.",
};
/** The phase the stub reports before it rejects; empty keeps the "no phase known" case. */
let failAtPhase = "";
/** When true, `install_postgres` never settles: the install is "in flight" for the test. */
let installPending = false;
/** Last `setup:mode` held on the native side, returned by `current_setup_mode`. */
let currentMode: { mode: string; version?: string } | null = null;

/**
 * The native boundary, answered by the test: the same two calls the install makes, without a Tauri
 * shell (#445). `previewBoundary` is the seam the preview uses too, so the test and the capture
 * exercise the same road.
 */
const boundary = previewBoundary({
  invoke: async (command, args) => {
    calls.push({ command, args });
    if (command === "current_setup_mode") return currentMode;
    if (command === "default_root") return "/tmp/turno-test";
    if (command === "install_postgres") {
      if (installPending) await new Promise<void>(() => {});
      if (failInstall) {
        failInstall = false;
        if (failAtPhase) boundary.emit("setup:progress", { step: failAtPhase });
        await new Promise((resolve) => setTimeout(resolve, 5));
        throw failWith;
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
      return null;
    }
    return null;
  },
});
const restoreBoundary = boundary.install();
const emitPhase = (step: string) => boundary.emit("setup:progress", { step });

const {
  PostgresSetup,
  installationProblem,
  currentStepIndex,
  detailText,
  downloadPercent,
  SETUP_STEPS,
  MACHINE_STEPS,
  diskSpaceSaid,
} = await import("./PostgresSetup");

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3020/" }));
afterEach(() => {
  cleanup();
  calls.length = 0;
  // Each test states its own phase; one that leaves the previous test's would name a step that
  // install never reported.
  failAtPhase = "";
  failInstall = false;
  failWith = { said: "The local software could not be installed." };
  installPending = false;
  currentMode = null;
});
afterAll(async () => {
  // React flushes on a later task and reads `window` there: let it run before the DOM goes away.
  await new Promise((resolve) => setTimeout(resolve, 0));
  restoreBoundary();
  await GlobalRegistrator.unregister();
});

test("a clean install prepares the engine and the deployment, starts the services and hands over", async () => {
  const view = render(<PostgresSetup autoStart={false} />);
  await userEvent.click(view.getByRole("button", { name: "Start Turno" }));

  await waitFor(() =>
    expect(
      calls
        .map((call) => call.command)
        .filter((command) => command !== "current_setup_mode"),
    ).toEqual(["default_root", "install_postgres"]),
  );
  expect(
    calls.find((call) => call.command === "install_postgres")?.args,
  ).toEqual({ root: "/tmp/turno-test" });
});

test("a failed step is shown, and its own card is the way to try again", async () => {
  calls.length = 0;
  failInstall = true;
  const view = render(<PostgresSetup autoStart={false} />);
  await userEvent.click(view.getByRole("button", { name: "Start Turno" }));
  await waitFor(() =>
    expect(view.getByText(/could not be installed/)).toBeTruthy(),
  );
  /*
   * The card carries Try again now, and the loose Start is gone: it sat under the card, a duplicate
   * of the same action, and pushed over the progress bar (#445). The card's button runs the install
   * again — that is the assertion, not the button's old place on the page.
   */
  await userEvent.click(view.getByRole("button", { name: "Try again" }));
  await waitFor(() =>
    expect(calls.filter((c) => c.command === "install_postgres")).toHaveLength(
      2,
    ),
  );
});

test("a previous database without its key offers Start fresh, resets and installs again", async () => {
  calls.length = 0;
  failInstall = true;
  failWith = {
    said: "OpenBot found a database from a previous installation, but its encryption key is unavailable.",
    database_reset: "fixture_postgres-data",
    leftover_reset: ["fixture_postgres-data"],
  };
  const view = render(<PostgresSetup autoStart={false} />);
  await userEvent.click(view.getByRole("button", { name: "Start Turno" }));
  const startFresh = await view.findByRole("button", { name: "Start fresh" });
  expect(view.queryByText("That didn’t finish")).toBeNull();
  expect(view.getByText(/dated backup/)).toBeTruthy();
  await userEvent.click(startFresh);
  expect(view.getByRole("heading", { name: "Start fresh?" })).toBeTruthy();
  await userEvent.click(view.getByRole("button", { name: "Start fresh" }));
  await waitFor(() =>
    expect(
      calls.filter((call) => call.command === "reset_leftover_database"),
    ).toEqual([
      {
        command: "reset_leftover_database",
        args: {
          root: "/tmp/turno-test",
          volumes: ["fixture_postgres-data"],
          containers: [],
          confirmed: true,
        },
      },
    ]),
  );
  await waitFor(() =>
    expect(
      calls.filter((call) => call.command === "install_postgres"),
    ).toHaveLength(2),
  );
});

test("a failure after the listed steps never says ready and marks the last step stopped", async () => {
  calls.length = 0;
  failInstall = true;
  failAtPhase = "installation";
  failWith = { said: "OpenBot could not finish starting." };
  const view = render(<PostgresSetup autoStart={false} />);
  await userEvent.click(view.getByRole("button", { name: "Start Turno" }));
  await view.findByText(/could not finish starting/);
  expect(view.queryByRole("heading", { name: "Turno is ready" })).toBeNull();
  expect(
    view.getByRole("heading", { name: "Installation stopped" }),
  ).toBeTruthy();
  expect(view.getByText("Stopped")).toBeTruthy();
  failAtPhase = "";
});

test("a failure without the native offer keeps the ordinary card and no Start fresh", async () => {
  calls.length = 0;
  failInstall = true;
  failWith = { said: "A previous database remains." };
  const view = render(<PostgresSetup autoStart={false} />);
  await userEvent.click(view.getByRole("button", { name: "Start Turno" }));
  await view.findByText(/A previous database remains/);
  expect(view.queryByRole("button", { name: "Start fresh" })).toBeNull();
  expect(view.getByRole("button", { name: "Try again" })).toBeTruthy();
});

test("the step list follows the install and the current step is marked", () => {
  expect(currentStepIndex("")).toBe(0);
  expect(currentStepIndex("engine")).toBe(0);
  expect(currentStepIndex("preflight")).toBe(1);
  expect(currentStepIndex("deployment")).toBe(2);
  expect(currentStepIndex("installation")).toBe(SETUP_STEPS.length);
  expect(currentStepIndex("services")).toBe(SETUP_STEPS.length - 1);
  expect(currentStepIndex("some-unknown-step")).toBe(-1);
});

test("an English line from the install is never shown; a known one is translated", () => {
  expect(detailText("Starting Turno's services.")).toBe(
    "Ligando as conversas e os agentes.",
  );
  expect(detailText("Some English line nobody listed.")).toBe("");
});

test("download progress is a percentage only once its size is known", () => {
  expect(downloadPercent(null)).toBeNull();
  expect(
    downloadPercent({
      step: "images",
      ok: true,
      detail: "",
      downloads: { bytes: 5 },
    }),
  ).toBeNull();
  expect(
    downloadPercent({
      step: "images",
      ok: true,
      detail: "",
      downloads: { bytes: 50, size: 200 },
    }),
  ).toBe(25);
});

test("the first-run card has no English and does not show the PostgreSQL sentence or fake bar", () => {
  const view = render(<PostgresSetup autoStart={false} />);
  act(() => {
    boundary.emit("setup:mode", { mode: "installing" });
  });
  const text = view.container.textContent ?? "";
  expect(text).toContain("Setting up Turno");
  expect(text).not.toMatch(/PostgreSQL/);
  // No engine's word on the card: "services", "installing" and the like live in the step list.
  expect(text).not.toMatch(/docker|container|WSL/i);
  // No invented progress bar before real download bytes/size arrive (#719).
  expect(view.queryByRole("progressbar")).toBeNull();
});

test("the Start button is hidden while the install runs and real download bytes show the bar", async () => {
  calls.length = 0;
  installPending = true;
  const view = render(<PostgresSetup autoStart={false} />);
  act(() => {
    boundary.emit("setup:mode", { mode: "installing" });
  });
  expect(view.getByRole("button", { name: "Start Turno" })).toBeTruthy();
  expect(view.container.querySelector(".v2-setup-agent")).not.toBeNull();
  await userEvent.click(view.getByRole("button", { name: "Start Turno" }));
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Start Turno" })).toBeNull(),
  );
  // Real download progress with known size reveals the bar and percentage.
  act(() => {
    boundary.emit("setup:progress", {
      step: "images",
      ok: true,
      detail: "",
      downloads: { bytes: 600_000_000, size: 1_000_000_000 },
    });
  });
  expect(view.getByRole("progressbar")).toBeTruthy();
  expect(view.getByText("60%")).toBeTruthy();
  installPending = false;
});

test("the native mode says updating or starting before the first progress line", () => {
  const view = render(<PostgresSetup autoStart={false} />);
  act(() => {
    boundary.emit("setup:mode", {
      mode: "updating",
      version: "1.1.0-beta.18",
    });
  });
  expect(view.getByText("Updating Turno")).toBeTruthy();
  expect(view.getByText(/Version 1\.1\.0-beta\.18/)).toBeTruthy();
  expect(view.getByText("Downloading the new version")).toBeTruthy();
  expect(view.container.querySelectorAll(".v2-setup-card li")).toHaveLength(3);
  view.unmount();

  const short = render(<PostgresSetup autoStart={false} />);
  act(() => {
    boundary.emit("setup:mode", { mode: "starting" });
  });
  expect(short.getByText("Starting Turno…")).toBeTruthy();
  expect(short.queryByRole("progressbar")).toBeNull();
  expect(short.queryByRole("list")).toBeNull();
});

test("the first-run screen shows the four Iris agents and all six steps", () => {
  const view = render(<PostgresSetup autoStart={false} />);
  act(() => {
    boundary.emit("setup:mode", { mode: "installing" });
  });
  expect(view.container.querySelectorAll(".v2-setup-agent svg")).toHaveLength(
    4,
  );
  expect(view.container.querySelectorAll(".v2-setup-card li")).toHaveLength(
    SETUP_STEPS.length,
  );
});

test("connection failures are explained without changing other failures", () => {
  expect(
    installationProblem({
      said: "Download failed",
      detail: "Could not resolve host",
    }).said,
  ).toMatch(/connection/);
  expect(installationProblem({ said: "Different failure" }).said).toBe(
    "Different failure",
  );
});

/*
 * CPK-OUT (#75): no CopilotKit Intelligence in Turno. The first run that a new installation actually
 * shows is this screen, so it is where the absence has to be proved: no CopilotKit sign-in, no
 * evaluation agreement, no dashboard, and nothing that opens a `copilotkit.ai` host.
 */
test("the first run offers no CopilotKit sign-in, agreement or dashboard", () => {
  calls.length = 0;
  const view = render(<PostgresSetup autoStart={false} />);
  const text = view.container.textContent ?? "";
  expect(text).not.toMatch(/CopilotKit/i);
  expect(text).not.toMatch(/conta|login|entrar|contrato|licen[çc]a/i);
  const buttons = [...view.container.querySelectorAll("button")].map(
    (button) => button.textContent ?? "",
  );
  expect(buttons).toEqual(["Start Turno"]);
  // Nothing on this screen needs the account, the contract or the CLI's sign-in.
  const asked = calls.map((call) => call.command);
  for (const command of [
    "sign_in_to_local_eval",
    "chat_sign_in_page",
    "local_eval_terms",
    "connect_local_eval_apps",
    "offer_local_intelligence",
  ]) {
    expect(asked).not.toContain(command);
  }
});

test("the first run opens no copilotkit.ai host", async () => {
  const opened: string[] = [];
  const original = window.open;
  window.open = (url?: string | URL) => {
    opened.push(String(url ?? ""));
    return null;
  };
  try {
    const view = render(<PostgresSetup autoStart={false} />);
    await userEvent.click(view.getByRole("button", { name: "Start Turno" }));
    await waitFor(() =>
      expect(calls.some((call) => call.command === "install_postgres")).toBe(
        true,
      ),
    );
    const links = [...view.container.querySelectorAll("a")].map(
      (link) => link.getAttribute("href") ?? "",
    );
    for (const url of [...opened, ...links]) {
      expect(url).not.toMatch(/copilotkit\.ai/i);
    }
  } finally {
    window.open = original;
  }
});

/**
 * A FASE ÚNICA, CONGELADA NA FALHA (#445, revisão do Atlas).
 *
 * The card said "Stopped at Starting the services" while the step list highlighted the first step:
 * the card read one value and the bar read another, and on failure the live phase is `""`, which the
 * step list treats as step 0. Both read one frozen index now, and with no phase known the card
 * omits "Stopped at" rather than naming a step it never reached.
 */
test("the card and the step list name the same phase when the install fails", async () => {
  failInstall = true;
  failAtPhase = "env";
  const view = render(<PostgresSetup autoStart={false} />);
  /*
   * The order the install really has: it announces the phase it reached, then the call rejects.
   * "env" is the fourth of the five, so the two wrong answers — step 0, and no step — would both
   * show.
   */
  await userEvent.click(view.getByRole("button", { name: "Start Turno" }));
  // Announced while the install is in flight, which is when the real event arrives.
  emitPhase("env");
  await waitFor(
    () => expect(view.getByText(/could not be installed/)).toBeTruthy(),
    { timeout: 3000 },
  );
  const failedRow = view.container.querySelector(
    '.v2-setup-card [data-state="failed"] .v2-setup-row-label',
  );
  expect(failedRow?.textContent?.trim()).toBe("Saving your preferences");
});

test("with no phase known, the card does not claim a step it never reached", async () => {
  failInstall = true;
  const view = render(<PostgresSetup autoStart={false} />);
  await userEvent.click(view.getByRole("button", { name: "Start Turno" }));
  await waitFor(() =>
    expect(view.getByText(/could not be installed/)).toBeTruthy(),
  );
  // The stub rejects before any `setup:progress` event, so there is no phase to name.
  expect(view.getByRole("alert").textContent).not.toContain("Stopped at");
});

/**
 * #566: the app reopened over an installation that was already running. The last row that reported
 * anything was the engine, which was fine; the refusal came from the installation check. The card
 * named the engine, showed the logs, and never said what had actually happened.
 */
test("an installation already running names its own step, says what to close, and hides the logs", async () => {
  failInstall = true;
  failAtPhase = "engine";
  failWith = {
    said: "Turno is already running in another installation. Close it before continuing.",
    kind: "installation-running",
  };
  const view = render(<PostgresSetup autoStart={false} />);
  await userEvent.click(view.getByRole("button", { name: "Start Turno" }));
  await waitFor(() =>
    expect(
      view.getByText(/already running in another installation/),
    ).toBeTruthy(),
  );
  const failedRow = view.container.querySelector(
    '.v2-setup-card [data-state="failed"] .v2-setup-row-label',
  );
  expect(failedRow?.textContent?.trim()).toBe("Preparing the installation");
  // A known refusal does not ask for machine output first.
  expect(view.queryByRole("button", { name: "Copy logs" })).toBeNull();
  // And it offers the one safe action: close what this app holds, then try again.
  expect(
    view.getByRole("button", { name: "Close Turno and try again" }),
  ).toBeTruthy();
});

/**
 * TROCAR DE IDIOMA NÃO PODE MEXER NA INSTALAÇÃO (#445, revisão do Atlas, ponto 1).
 *
 * The first version remounted the tree on a language change (`key={locale}` in `main.tsx`). Mid-install
 * that wiped `busy`, `phase` and `problem`: the card vanished, "Start Turno" came back, and pressing it
 * started a second `install_postgres` while the first was still running. In a failure, the error went
 * away. This is the red test for that: with the install in flight and with a failure on screen, the
 * language may change and the screen must be exactly as it was.
 */
test("changing the language mid-install keeps the phase, the single call, and hides Start", async () => {
  calls.length = 0;
  failAtPhase = "services";
  // The install never settles for this test: it is "in flight" for as long as the language changes.
  installPending = true;
  const view = render(<PostgresSetup autoStart={false} />);
  act(() => {
    boundary.emit("setup:mode", { mode: "installing" });
  });
  await userEvent.click(view.getByRole("button", { name: "Start Turno" }));
  await waitFor(() =>
    expect(calls.some((c) => c.command === "install_postgres")).toBe(true),
  );
  // The step the install reached, announced as the native side does.
  emitPhase("services");
  await waitFor(() =>
    expect(
      view.container.querySelector(
        '.v2-setup-card [aria-current="step"] .v2-setup-row-label',
      )?.textContent,
    ).toBe("Starting services"),
  );

  // PT -> EN -> PT, the way the header does it, without unmounting anything.
  window.dispatchEvent(new CustomEvent("turno:locale", { detail: "en" }));
  act(() => {});
  window.dispatchEvent(new CustomEvent("turno:locale", { detail: "pt-BR" }));
  act(() => {});

  // One call, still running: no second install, and no Start to press.
  expect(calls.filter((c) => c.command === "install_postgres")).toHaveLength(1);
  expect(view.queryByRole("button", { name: "Start Turno" })).toBeNull();
  expect(view.queryByRole("button", { name: "Iniciar o Turno" })).toBeNull();
  installPending = false;
});

test("changing the language with a failure on screen keeps the failure", async () => {
  calls.length = 0;
  failInstall = true;
  failAtPhase = "env";
  const view = render(<PostgresSetup autoStart={false} />);
  await userEvent.click(view.getByRole("button", { name: "Start Turno" }));
  await waitFor(
    () => expect(view.getByText(/could not be installed/)).toBeTruthy(),
    { timeout: 3000 },
  );
  const before = view.getByRole("alert").textContent;

  window.dispatchEvent(new CustomEvent("turno:locale", { detail: "en" }));
  act(() => {});
  window.dispatchEvent(new CustomEvent("turno:locale", { detail: "pt-BR" }));
  act(() => {});

  expect(view.getByRole("alert").textContent).toBe(before);
});

test("Turno's machine, first opening: three steps, no download, and the help line (#653 M4)", () => {
  const view = render(<PostgresSetup autoStart={false} />);
  act(() => {
    boundary.emit("setup:mode", { mode: "machine" });
  });
  expect(view.getByText("Preparing this computer")).toBeTruthy();
  expect(view.getByText(/gets its files ready on this computer/)).toBeTruthy();
  expect(view.getByText(/only happens the first time/)).toBeTruthy();
  const rows = () =>
    [...view.container.querySelectorAll(".v2-setup-card li")].map((row) => [
      row.textContent?.replace(/\d+ s$/, ""),
      row.getAttribute("data-state"),
    ]);
  expect(rows()).toEqual(
    MACHINE_STEPS.map((step, index) => [
      step.label,
      index === 0 ? "current" : "todo",
    ]),
  );
  expect(view.queryByRole("progressbar")).toBeNull();
  act(() => emitPhase("vm-check"));
  act(() => emitPhase("vm-disk"));
  expect(rows().map(([, state]) => state)).toEqual(["done", "current", "todo"]);
});

test("not enough space on the machine's disk names the numbers and opens the storage settings (#653 M4)", async () => {
  failInstall = true;
  failAtPhase = "vm-disk";
  failWith = {
    said: "Turno's virtual machine needs at least 2 GB free on this Mac, and only 1.4 GB are free. Free up space and try again.",
    kind: "disk-space",
    detail: `need:${2 * 1024 ** 3} free:${Math.round(1.4 * 1024 ** 3)}`,
  };
  const view = render(<PostgresSetup autoStart={false} />);
  act(() => {
    boundary.emit("setup:mode", { mode: "machine" });
  });
  await userEvent.click(view.getByRole("button", { name: "Start Turno" }));
  await waitFor(() =>
    expect(
      view.getByText("There isn't enough space for the Turno files"),
    ).toBeTruthy(),
  );
  expect(
    view.getByText(
      "Turno needs 2 GB free; this computer has 1.4 GB. Free up space, then try again.",
    ),
  ).toBeTruthy();
  const failed = view.container.querySelector('li[data-state="failed"]');
  expect(failed?.textContent).toContain("Preparing the disk for Turno");
  expect(failed?.textContent).toContain("not enough space");
  expect(view.queryByRole("button", { name: "Copy logs" })).toBeNull();
  await userEvent.click(
    view.getByRole("button", { name: "Open storage settings" }),
  );
  expect(calls.some((call) => call.command === "open_storage_settings")).toBe(
    true,
  );
});

test("the disk sentence is built only from the native numbers", () => {
  expect(diskSpaceSaid({ said: "x" })).toBeNull();
  expect(
    diskSpaceSaid({ said: "x", kind: "disk-space", detail: "free:1" }),
  ).toBeNull();
  expect(
    diskSpaceSaid({
      said: "x",
      kind: "disk-space",
      detail: `need:${2 * 1024 ** 3} free:${3 * 1024 ** 3}`,
    }),
  ).toBe(
    "Turno needs 2 GB free; this computer has 3 GB. Free up space, then try again.",
  );
});

test("before any mode arrives, the screen stays neutral without the six installation steps", async () => {
  const view = render(<PostgresSetup autoStart={false} />);
  expect(view.getByRole("heading", { name: "Opening Turno" })).toBeTruthy();
  expect(view.queryByText("Setting up Turno")).toBeNull();
  expect(view.queryByText(/First time on this computer/)).toBeNull();
  expect(view.container.querySelectorAll(".v2-setup-card li")).toHaveLength(0);
  await waitFor(() =>
    expect(calls.some((call) => call.command === "current_setup_mode")).toBe(
      true,
    ),
  );
  expect(view.getByRole("heading", { name: "Opening Turno" })).toBeTruthy();
});

test("a setup:mode emitted before the listener is recovered via current_setup_mode", async () => {
  // Rust emitted "starting" before the setup window mounted and subscribed.
  currentMode = { mode: "starting" };
  const view = render(<PostgresSetup autoStart={false} />);
  await waitFor(() =>
    expect(view.getByRole("heading", { name: "Starting Turno…" })).toBeTruthy(),
  );
  expect(view.queryByText("Setting up Turno")).toBeNull();
  expect(view.container.querySelectorAll(".v2-setup-card li")).toHaveLength(0);
});

test("updating mode with version shows Updating Turno and the version", () => {
  const view = render(<PostgresSetup autoStart={false} />);
  act(() => {
    boundary.emit("setup:mode", {
      mode: "updating",
      version: "1.1.0-beta.21",
    });
  });
  expect(view.getByRole("heading", { name: "Updating Turno" })).toBeTruthy();
  expect(view.getByText(/Version 1\.1\.0-beta\.21/)).toBeTruthy();
});

test("explicit installing mode shows Setting up Turno and all six steps", () => {
  const view = render(<PostgresSetup autoStart={false} />);
  expect(view.container.querySelectorAll(".v2-setup-card li")).toHaveLength(0);
  act(() => {
    boundary.emit("setup:mode", { mode: "installing" });
  });
  expect(view.getByRole("heading", { name: "Setting up Turno" })).toBeTruthy();
  expect(view.container.querySelectorAll(".v2-setup-card li")).toHaveLength(
    SETUP_STEPS.length,
  );
});
