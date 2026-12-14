import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { AppUpdate } from "./UpdateOffer";

/*
 * The shell's three commands, answered the way main.rs answers them: `app_update_offer` from what
 * the shell last read in its feed, `dismiss_app_update` remembering the version, and
 * `install_app_update` resolving only when it failed (on success the app restarts).
 */
let offer: AppUpdate | null = null;
let offerFailure: unknown = null;
let installFailure: unknown = null;
let dismissFailure: unknown = null;
let installRelease: (() => void) | null = null;
const calls: { command: string; args: unknown }[] = [];

async function handle(command: string, args: unknown) {
  if (command === "app_update_offer") {
    if (offerFailure) throw offerFailure;
    return offer;
  }
  calls.push({ command, args });
  if (command === "dismiss_app_update") {
    if (dismissFailure) throw dismissFailure;
    if (offer) offer = { ...offer, version: null };
    return null;
  }
  if (command === "install_app_update") {
    if (installFailure) throw installFailure;
    await new Promise<void>((resolve) => {
      installRelease = resolve;
    });
    return null;
  }
  throw new Error(`unexpected command ${command}`);
}

// The seam App.test.tsx and the other desktop tests use; see RuntimeUpdates.test.tsx.
mock.module("@tauri-apps/api/core", () => ({
  transformCallback: () => 0,
  isTauri: () => true,
  invoke: (command: string, args?: unknown) => handle(command, args),
}));
const { UpdateOffer, changelogUrl, describe, parseNotes } = await import(
  "./UpdateOffer"
);

beforeAll(() =>
  GlobalRegistrator.register({
    settings: { navigation: { disableChildPageNavigation: true } },
  }),
);
afterEach(() => {
  offer = null;
  offerFailure = null;
  installFailure = null;
  dismissFailure = null;
  installRelease?.();
  installRelease = null;
  calls.length = 0;
  cleanup();
});
afterAll(() => GlobalRegistrator.unregister());

function available(version = "0.3.2", notes?: string): AppUpdate {
  return {
    version,
    current: "0.3.1",
    installing: null,
    updatesItself: true,
    notes,
  };
}

const NOTES = JSON.stringify({
  pt: ["Cartão de atualização com a cara do Turno", "Menu lateral anima"],
  en: ["Update card with the Turno look", "Side menu animates"],
});

test("a shell with nothing to say says nothing", async () => {
  offerFailure = "plugin not found";
  const view = render(<UpdateOffer />);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(view.container.textContent).toBe("");
  expect(view.queryByRole("alert")).toBeNull();
});

test("no newer version, or one already closed, says nothing", async () => {
  offer = {
    version: null,
    current: "0.3.1",
    installing: null,
    updatesItself: true,
  };
  const view = render(<UpdateOffer />);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(view.container.textContent).toBe("");
});

test("a newer version is offered small: the version, its beta mark and Update", async () => {
  offer = available("1.0.3-beta.4");
  const view = render(<UpdateOffer />);
  expect(await view.findByText("1.0.3-beta.4")).toBeTruthy();
  expect(view.getByText("New version")).toBeTruthy();
  expect(view.getByText("beta")).toBeTruthy();
  expect(view.getByRole("button", { name: "Update" })).toBeTruthy();
  // Closed: the arrow says so, and what is new is out of reach of the keyboard.
  const more = view.getByRole("button", { name: "Show what's new" });
  expect(more.getAttribute("aria-expanded")).toBe("false");
  expect(
    view.container.querySelector("#update-card-more")?.hasAttribute("inert"),
  ).toBe(true);
  // The old technical sentence is gone.
  expect(view.container.textContent).not.toContain("downloads the new version");
});

test("a final release has no beta mark", async () => {
  offer = available("1.0.3");
  const view = render(<UpdateOffer />);
  await view.findByText("1.0.3");
  expect(view.queryByText("beta")).toBeNull();
});

test("the arrow opens what is new: the lines, the changelog link, and the two buttons", async () => {
  offer = available("1.0.3-beta.4", NOTES);
  const view = render(<UpdateOffer />);
  fireEvent.click(await view.findByRole("button", { name: "Show what's new" }));
  const more = view.getByRole("button", { name: "Hide what's new" });
  expect(more.getAttribute("aria-expanded")).toBe("true");
  expect(
    view.container.querySelector("#update-card-more")?.hasAttribute("inert"),
  ).toBe(false);
  expect(
    view.getByText("Cartão de atualização com a cara do Turno"),
  ).toBeTruthy();
  expect(view.getByText("Menu lateral anima")).toBeTruthy();
  const link = view.getByRole("link", { name: /See all what's new/ });
  expect(link.getAttribute("href")).toBe(
    "https://turnoagents.com/novidades#v1.0.3-beta.4",
  );
  expect(view.getByRole("button", { name: "Update and restart" })).toBeTruthy();
  expect(view.getByRole("button", { name: "Not now" })).toBeTruthy();
  // One way to start it: the top Update gives way to the one in the panel, the arrow stays.
  expect(view.queryByRole("button", { name: "Update" })).toBeNull();
  fireEvent.click(more);
  expect(view.getByRole("button", { name: "Update" })).toBeTruthy();
});

test("without notes, or with a plain sentence, it opens with the link and no list", async () => {
  offer = available("1.0.3-beta.4", "Turno 1.0.3-beta.4 — beta privada");
  const view = render(<UpdateOffer />);
  fireEvent.click(await view.findByRole("button", { name: "Show what's new" }));
  expect(view.queryByRole("heading", { name: "What's new" })).toBeNull();
  expect(view.container.querySelector("li")).toBeNull();
  expect(view.getByRole("link", { name: /See all what's new/ })).toBeTruthy();
});

test("Escape closes it and gives the arrow its focus back", async () => {
  offer = available("1.0.3-beta.4", NOTES);
  const view = render(<UpdateOffer />);
  fireEvent.click(await view.findByRole("button", { name: "Show what's new" }));
  fireEvent.keyDown(document, { key: "Escape" });
  const arrow = view.getByRole("button", { name: "Show what's new" });
  expect(arrow.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(arrow);
});

test("a press outside closes it, and a press inside does not", async () => {
  offer = available("1.0.3-beta.4", NOTES);
  const view = render(<UpdateOffer />);
  fireEvent.click(await view.findByRole("button", { name: "Show what's new" }));
  fireEvent.pointerDown(view.getByText("Menu lateral anima"));
  expect(
    view
      .getByRole("button", { name: "Hide what's new" })
      .getAttribute("aria-expanded"),
  ).toBe("true");
  fireEvent.pointerDown(document.body);
  expect(
    view
      .getByRole("button", { name: "Show what's new" })
      .getAttribute("aria-expanded"),
  ).toBe("false");
});

test("installing asks the shell, and shows the bar and the shell's progress until it restarts", async () => {
  offer = available();
  const view = render(<UpdateOffer />);
  fireEvent.click(await view.findByRole("button", { name: "Update" }));
  await waitFor(() =>
    expect(calls).toEqual([{ command: "install_app_update", args: undefined }]),
  );
  // Nothing to press while it downloads: the buttons gave way to the bar.
  expect(view.queryByRole("button", { name: "Update" })).toBeNull();
  expect(view.queryByRole("button", { name: "Show what's new" })).toBeNull();
  offer = {
    ...available(),
    installing: { downloaded: 0, total: 200, restarting: false },
  };
  await waitFor(() =>
    expect(view.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(
      "0",
    ),
  );
  offer = {
    ...available(),
    installing: { downloaded: 100, total: 200, restarting: false },
  };
  await waitFor(() =>
    expect(view.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(
      "50",
    ),
  );
  expect(view.getByRole("status").textContent).toBe("Downloading… 50%");
  offer = {
    ...available(),
    installing: { downloaded: 200, total: 200, restarting: false },
  };
  await waitFor(() =>
    expect(view.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(
      "100",
    ),
  );
  expect(view.getByRole("status").textContent).toBe("Downloading… 100%");
  offer = {
    ...available(),
    installing: { downloaded: 200, total: 200, restarting: true },
  };
  await waitFor(() =>
    expect(view.getByRole("status").textContent).toBe("Restarting…"),
  );
});

test("waiting for conversations shows how many and offers Update now", async () => {
  offer = available();
  const view = render(<UpdateOffer />);
  fireEvent.click(await view.findByRole("button", { name: "Update" }));
  await waitFor(() =>
    expect(calls).toEqual([{ command: "install_app_update", args: undefined }]),
  );
  offer = {
    ...available(),
    installing: {
      downloaded: 200,
      total: 200,
      restarting: false,
      waitingConversations: 2,
    },
  };
  await waitFor(() =>
    expect(view.getByRole("status").textContent).toBe(
      "Waiting for 2 conversations to finish",
    ),
  );
  expect(view.queryByRole("progressbar")).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Update now" }));
  await waitFor(() =>
    expect(calls).toContainEqual({
      command: "install_app_update",
      args: { force: true },
    }),
  );
});

test("a download whose size is not known yet is a bar with no number", async () => {
  offer = {
    ...available(),
    installing: { downloaded: 10, total: null, restarting: false },
  };
  const view = render(<UpdateOffer />);
  const bar = await view.findByRole("progressbar");
  expect(bar.hasAttribute("aria-valuenow")).toBe(false);
  expect(bar.getAttribute("data-indeterminate")).toBe("true");
  expect(view.getByRole("status").textContent).toBe("Downloading…");
});

test("an install that fails says so inside the card and offers it again", async () => {
  offer = available();
  installFailure = { said: "signature verification failed" };
  const view = render(<UpdateOffer />);
  fireEvent.click(await view.findByRole("button", { name: "Update" }));
  const alert = await view.findByRole("alert");
  expect(alert.textContent).toBe(
    "Turno could not install the update: signature verification failed",
  );
  expect(alert.closest(".update-card")).not.toBeNull();
  expect(view.getByRole("button", { name: "Try again" })).toBeTruthy();
});

test("Not now closes it and asks the shell to remember which version", async () => {
  offer = available("0.3.2", NOTES);
  const view = render(<UpdateOffer />);
  fireEvent.click(await view.findByRole("button", { name: "Show what's new" }));
  fireEvent.click(view.getByRole("button", { name: "Not now" }));
  await waitFor(() => expect(view.container.textContent).toBe(""));
  expect(calls).toEqual([
    { command: "dismiss_app_update", args: { version: "0.3.2" } },
  ]);
});

test("Not now still closes it for this run when the shell could not remember it", async () => {
  offer = available("0.3.2", NOTES);
  dismissFailure = { said: "read-only disk" };
  const view = render(<UpdateOffer />);
  fireEvent.click(await view.findByRole("button", { name: "Show what's new" }));
  fireEvent.click(view.getByRole("button", { name: "Not now" }));
  await waitFor(() => expect(view.container.textContent).toBe(""));
  // The shell still offers it; this window does not, until a newer one.
  expect(offer?.version).toBe("0.3.2");
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(view.container.textContent).toBe("");
});

test("the notes are read in the window's language, five lines at most, and nothing else is news", () => {
  expect(parseNotes(NOTES, "pt-BR")).toEqual([
    "Cartão de atualização com a cara do Turno",
    "Menu lateral anima",
  ]);
  expect(parseNotes(NOTES, "en")).toEqual([
    "Update card with the Turno look",
    "Side menu animates",
  ]);
  const many = JSON.stringify({
    pt: ["1", "2", "3", "4", "5", "6", "7"],
    en: [],
  });
  expect(parseNotes(many, "pt-BR")).toHaveLength(5);
  expect(parseNotes(JSON.stringify({ pt: ["só português"] }), "en")).toEqual(
    [],
  );
  expect(parseNotes("Turno 1.0.3 — beta privada", "pt-BR")).toEqual([]);
  expect(parseNotes(null, "pt-BR")).toEqual([]);
  expect(parseNotes(undefined, "en")).toEqual([]);
  expect(
    parseNotes(JSON.stringify({ pt: [1, "", "  ok  "] }), "pt-BR"),
  ).toEqual(["ok"]);
});

test("the changelog is on the site, in the window's language, at the version's anchor", () => {
  expect(changelogUrl("1.0.3-beta.4", "pt-BR")).toBe(
    "https://turnoagents.com/novidades#v1.0.3-beta.4",
  );
  expect(changelogUrl("1.0.3-beta.4", "en")).toBe(
    "https://turnoagents.com/en/novidades#v1.0.3-beta.4",
  );
});

test("progress reads as a person would say it", () => {
  expect(describe(null)).toBe("Downloading…");
  expect(describe({ downloaded: 0, total: null, restarting: false })).toBe(
    "Downloading…",
  );
  expect(describe({ downloaded: 199, total: 200, restarting: false })).toBe(
    "Downloading… 100%",
  );
  expect(describe({ downloaded: 200, total: 200, restarting: true })).toBe(
    "Restarting…",
  );
  expect(
    describe({
      downloaded: 200,
      total: 200,
      restarting: false,
      waitingConversations: 1,
    }),
  ).toBe("Waiting for 1 conversation to finish");
});
