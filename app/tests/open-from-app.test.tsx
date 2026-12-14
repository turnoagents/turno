import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, cleanup, render } from "@testing-library/react";
import { OpenFromApp } from "@/components/desktop/open-from-app";
import i18n from "@/i18n";
import { refusedForNotBeingItsApp } from "@/lib/auth/queries";
import { ClientError } from "@/lib/client";
import { ONLY_ITS_OWN_APP } from "@/lib/desktop/install";
import { settleReactWork } from "./settle-react-work";

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://127.0.0.1:3010/" });
  await act(async () => {
    await i18n.changeLanguage("en");
  });
});
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

test("the browser is told where Turno opens, with the one link that brings it forward", () => {
  const view = render(<OpenFromApp />);
  expect(
    view.getByRole("heading", { name: "Open Turno from its app" }),
  ).toBeTruthy();
  expect(
    view.getByText(
      "This Turno only opens from its own app. Open or update the Turno app.",
    ),
  ).toBeTruthy();
  expect(
    (view.getByRole("link", { name: "Open Turno" }) as HTMLAnchorElement).href,
  ).toBe("turno://open");
});

test("the same page in Portuguese", async () => {
  await act(async () => {
    await i18n.changeLanguage("pt-BR");
  });
  const view = render(<OpenFromApp />);
  expect(
    view.getByRole("heading", { name: "Abra o Turno pelo aplicativo" }),
  ).toBeTruthy();
  expect(view.getByRole("link", { name: "Abrir o Turno" })).toBeTruthy();
  await act(async () => {
    await i18n.changeLanguage("en");
  });
});

test("only the installation's own sentence is the app refusal, never the status alone", () => {
  expect(refusedForNotBeingItsApp(new ClientError(403, ONLY_ITS_OWN_APP))).toBe(
    true,
  );
  expect(refusedForNotBeingItsApp(new ClientError(403, "Forbidden"))).toBe(
    false,
  );
  expect(refusedForNotBeingItsApp(new ClientError(401, ONLY_ITS_OWN_APP))).toBe(
    false,
  );
  expect(refusedForNotBeingItsApp(new Error(ONLY_ITS_OWN_APP))).toBe(false);
});
