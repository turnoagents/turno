import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StartFresh } from "./StartFresh";
import { EXACT } from "./pt-BR";

beforeAll(() => {
  GlobalRegistrator.register({
    settings: { navigation: { disableChildPageNavigation: true } },
  });
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});
afterEach(cleanup);

const DATABASE = "turno-desktop_postgres-data";
const problem = {
  said: "OpenBot found a database from a previous installation, but its encryption key is unavailable.",
  detail: null,
  connection: null,
  database_reset: DATABASE,
};

test("the failure card says the database is kept, and Start fresh needs a second press", async () => {
  let calls = 0;
  const view = render(
    <StartFresh
      busy={false}
      containers={[]}
      database
      databaseVolume={DATABASE}
      onStartFresh={async () => {
        calls += 1;
      }}
      problem={problem}
      volumes={[DATABASE]}
    />,
  );
  expect(
    view.getByText(/keeps the old database in a dated backup/i),
  ).toBeTruthy();
  expect(view.queryByText(/permanently deletes/i)).toBeNull();
  // The destructive step is a confirmation, never the Enter default of a form.
  expect(document.querySelector("form")).toBeNull();
  fireEvent.keyDown(document.body, { key: "Enter" });
  expect(calls).toBe(0);
  await userEvent.click(view.getByRole("button", { name: "Start fresh" }));
  expect(view.getByRole("heading", { name: "Start fresh?" })).toBeTruthy();
  expect(calls).toBe(0);
  const confirm = view.getAllByRole("button", { name: "Start fresh" }).at(-1)!;
  expect(confirm.hasAttribute("autofocus")).toBe(false);
  fireEvent.keyDown(document.body, { key: "Enter" });
  expect(calls).toBe(0);
  await userEvent.click(confirm);
  expect(calls).toBe(1);
});

test("the Portuguese strings say the database is kept, not deleted", () => {
  const pairs = new Map(EXACT);
  expect(pairs.get("Start fresh?")).toBe("Começar do zero?");
  expect(pairs.get("What Start fresh keeps")).toBe(
    "O que Começar do zero guarda",
  );
  expect(
    pairs.get(
      "Its encryption key isn't on this computer; Start fresh keeps the old database in a dated backup and opens a new Turno.",
    ),
  ).toContain("guarda o banco antigo em uma cópia com data");
});

/*
 * Item 3, front half. App.tsx falls back to the fixed `turno-desktop_postgres-data` when an older
 * shell or an IPC hop drops `database_reset`, and passes `database={Boolean(database_reset)}` —
 * false. The card then presents a database volume as removable files. The native offer is empty in
 * that path, so the button also cannot complete; the copy is wrong either way.
 */
test("a database volume is described as kept, even when the flag is missing", () => {
  const view = render(
    <StartFresh
      busy={false}
      containers={[]}
      database={false}
      onStartFresh={async () => {}}
      problem={{ ...problem, database_reset: null }}
      volumes={[DATABASE]}
    />,
  );
  expect(view.getByText("What Start fresh keeps")).toBeTruthy();
});

/*
 * The same fallback has no `databaseVolume`, so the details fall back to the example name
 * `openbot_postgres-data` instead of the verified `turno-desktop_postgres-data`.
 */
test("database card without a volume name uses the real backup name", () => {
  const view = render(
    <StartFresh
      busy={false}
      containers={[]}
      database
      onStartFresh={async () => {}}
      problem={problem}
      volumes={[DATABASE]}
    />,
  );
  expect(
    view.getAllByText(new RegExp(`${DATABASE}-backup-`)).length,
  ).toBeGreaterThan(0);
});
