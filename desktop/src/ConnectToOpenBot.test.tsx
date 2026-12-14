import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Problem } from "./Problem";

type Invoke = (command: string, args?: unknown) => Promise<unknown>;

let invokeCalls: Array<{ command: string; args?: unknown }> = [];
let invokeHandler: Invoke = async () => {
  throw new Error("invoke handler was not installed");
};

mock.module("@tauri-apps/api/core", () => ({
  transformCallback: () => 0,
  isTauri: () => true,
  invoke: (command: string, args?: unknown) => {
    invokeCalls.push({ command, args });
    return invokeHandler(command, args);
  },
}));

const { Welcome } = await import("./Welcome");

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  invokeCalls = [];
  invokeHandler = async () => {
    throw new Error("invoke handler was not installed");
  };
});
afterAll(() => GlobalRegistrator.unregister());

function draw(props: Parameters<typeof Welcome>[0] = { onInstall: () => {} }) {
  const view = render(<Welcome {...props} />);
  const user = userEvent.setup({ document: view.baseElement.ownerDocument });
  return { view, user };
}

function called(command: string) {
  return invokeCalls.find((call) => call.command === command);
}

const CLOUD = "https://app.turnoagents.com";

test("the first screen is one way in, with no choice cards and no Install", () => {
  const { view } = draw();
  expect(view.getByRole("heading", { name: "Welcome to Turno" })).toBeTruthy();
  expect(view.getByText("Sign in to open your workspace.")).toBeTruthy();
  expect(view.getByRole("button", { name: "Sign in with email" })).toBeTruthy();
  expect(
    view.getByRole("button", { name: "Continue with Google" }),
  ).toBeTruthy();
  expect(
    view.getByRole("button", { name: "Continue with Microsoft" }),
  ).toBeTruthy();
  expect(view.queryByRole("radio")).toBeNull();
  expect(view.queryByLabelText("Turno address")).toBeNull();
  expect(
    view.getByRole("link", { name: "Create account" }).getAttribute("href"),
  ).toBe("https://app.turnoagents.com/sign?mode=signup");
  expect(
    view.getByRole("button", { name: "Use your own server" }),
  ).toBeTruthy();
  expect(
    view.getByRole("button", {
      name: "Use only this computer, without an account",
    }),
  ).toBeTruthy();
  expect(view.queryByRole("button", { name: "Install" })).toBeNull();
});

test("Sign in opens the cloud workspace in the browser, and Cancel stops the wait", async () => {
  let finish!: (value: unknown) => void;
  const waiting = new Promise((resolve) => {
    finish = resolve;
  });
  invokeHandler = async (command, args) => {
    if (command === "check_openbot_address")
      return { address: (args as { address: string }).address };
    if (command === "connect_to_openbot") return waiting;
    if (command === "cancel_connect") return null;
    throw new Error(`unexpected ${command}`);
  };
  const { view, user } = draw();
  await user.click(view.getByRole("button", { name: "Sign in with email" }));
  await view.findByText(
    "Finish in your browser. This window goes on by itself.",
  );
  expect(
    view.getByRole("button", { name: "Opening the sign-in…" }),
  ).toBeTruthy();
  expect(called("check_openbot_address")?.args).toEqual({ address: CLOUD });
  expect(called("connect_to_openbot")?.args).toEqual({ address: CLOUD });
  await user.click(view.getByRole("button", { name: "Cancel" }));
  await waitFor(() =>
    expect(invokeCalls.some((call) => call.command === "cancel_connect")).toBe(
      true,
    ),
  );
  expect(view.getByRole("button", { name: "Sign in with email" })).toBeTruthy();
  finish(null);
});

test("Use your own server reveals the address, prefilled, and signs in to the typed one", async () => {
  invokeHandler = async (command, args) => {
    if (command === "check_openbot_address")
      return { address: (args as { address: string }).address };
    if (command === "connect_to_openbot") return null;
    throw new Error(`unexpected ${command}`);
  };
  const { view, user } = draw();
  await user.click(view.getByRole("button", { name: "Use your own server" }));
  const field = view.getByLabelText("Turno address") as HTMLInputElement;
  expect(field.value).toBe(CLOUD);
  expect(
    view.getByText("Use another one only if your company runs its own Turno."),
  ).toBeTruthy();
  await user.clear(field);
  await user.type(field, "https://turno.example.test");
  await user.click(view.getByRole("button", { name: "Sign in with email" }));
  await waitFor(() =>
    expect(called("check_openbot_address")?.args).toEqual({
      address: "https://turno.example.test",
    }),
  );
});

test("an address the shell refuses is said under the field, and the sign-in stays possible", async () => {
  const problem: Problem = {
    said: "That address isn't a Turno we can connect to. Check it and try again.",
    kind: "address-invalid",
  };
  invokeHandler = async (command) => {
    if (command === "check_openbot_address") throw problem;
    throw new Error(`unexpected ${command}`);
  };
  const { view, user } = draw();
  await user.click(view.getByRole("button", { name: "Use your own server" }));
  await user.click(view.getByRole("button", { name: "Sign in with email" }));
  const alert = await view.findByRole("alert");
  expect(alert.textContent).toContain(problem.said);
  expect(
    view.getByLabelText("Turno address").getAttribute("aria-invalid"),
  ).toBe("true");
  // The address is what to fix, so the primary action is the same one, and still active.
  const again = view.getByRole("button", { name: "Sign in with email" });
  expect((again as HTMLButtonElement).disabled).toBe(false);
});

test("a sign-in failure keeps the sign-in one press away, and the local install is still one link away", async () => {
  const problem: Problem = {
    said: "The sign-in could not be saved on this computer.",
    kind: "sign-in-failed",
  };
  let local = 0;
  invokeHandler = async (command) => {
    if (command === "check_openbot_address") return { address: CLOUD };
    if (command === "connect_to_openbot") throw problem;
    throw new Error(`unexpected ${command}`);
  };
  const { view, user } = draw({ onInstall: () => (local += 1) });
  await user.click(view.getByRole("button", { name: "Sign in with email" }));
  const alert = await view.findByRole("alert");
  expect(alert.textContent).toContain(problem.said);
  expect(view.getByRole("button", { name: "Sign in with email" })).toBeTruthy();
  await user.click(
    view.getByRole("button", {
      name: "Use only this computer, without an account",
    }),
  );
  expect(local).toBe(1);
});

test("a saved address of the person's own opens the field with the reason it stopped", () => {
  const { view } = draw({
    onInstall: () => {},
    saved: {
      address: "https://turno.example.test",
      problem: {
        said: "The sign-in for this Turno ended. Sign in again.",
        kind: "session-ended",
      },
    },
  });
  expect((view.getByLabelText("Turno address") as HTMLInputElement).value).toBe(
    "https://turno.example.test",
  );
  expect(view.getByRole("alert").textContent).toContain(
    "The sign-in for this Turno ended. Sign in again.",
  );
  expect(view.getByRole("button", { name: "Sign in with email" })).toBeTruthy();
});

test("Google and Microsoft start the same sign-in and carry the provider to the browser's page", async () => {
  invokeHandler = async (command, args) => {
    if (command === "check_openbot_address")
      return { address: (args as { address: string }).address };
    if (command === "connect_to_openbot") return new Promise(() => {});
    if (command === "cancel_connect") return null;
    throw new Error(`unexpected ${command}`);
  };
  const { view, user } = draw();
  await user.click(view.getByRole("button", { name: "Continue with Google" }));
  await view.findByText(
    "Finish in your browser. This window goes on by itself.",
  );
  expect(called("connect_to_openbot")?.args).toEqual({
    address: CLOUD,
    provider: "google",
  });
  // The pressed button says what it is doing; the others only wait.
  expect(view.getByRole("button", { name: "Opening Google…" })).toBeTruthy();
  expect(
    (
      view.getByRole("button", {
        name: "Continue with Microsoft",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  await user.click(view.getByRole("button", { name: "Cancel" }));
  invokeCalls = [];
  await user.click(
    view.getByRole("button", { name: "Continue with Microsoft" }),
  );
  await view.findByRole("button", { name: "Opening Microsoft…" });
  expect(called("connect_to_openbot")?.args).toEqual({
    address: CLOUD,
    provider: "microsoft",
  });
});

test("the way out sits in the buttons' own column, right after the sign-in block", () => {
  const { view } = draw();
  const form = view.container.querySelector("form.connect-to-openbot");
  const foot = view.container.querySelector(".ent-pe");
  expect(form).toBeTruthy();
  expect(foot).toBeTruthy();
  // One column holds the logo, the heading, the buttons and the two links, in that order.
  expect(foot?.parentElement === form?.parentElement).toBe(true);
  expect(foot?.previousElementSibling === form).toBe(true);
});
