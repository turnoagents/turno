import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { ClientVersionGate } from "@/components/layout/client-version-gate";
import i18n from "@/i18n";
import {
  clearClientRefusal,
  clientRefusal,
  noteClientRefusal,
} from "@/lib/client-version/refusal";
import { settleReactWork } from "./settle-react-work";

/**
 * The app-version screen: a refused build sees one way forward instead of every route failing.
 *
 * The refusal is set here the way a real answer sets it (`noteClientRefusal` on the body the server
 * sends), so the test covers the store and the screen together, not a prop invented for the test.
 */
beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});
afterEach(() => {
  cleanup();
  clearClientRefusal();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
  await i18n.changeLanguage("en");
});

test("a served app draws its children", () => {
  const { getByText, queryByTestId } = render(
    <ClientVersionGate>
      <div>the app</div>
    </ClientVersionGate>,
  );
  expect(getByText("the app")).toBeTruthy();
  expect(queryByTestId("client-version-detail")).toBeNull();
});

test("a refused app reads the way forward in Portuguese", async () => {
  await i18n.changeLanguage("pt-BR");
  expect(
    noteClientRefusal({
      error: "CLIENT_UPDATE_REQUIRED",
      client: "web",
      version: "1.0.0",
      minimumVersion: "1.2.0",
      downloadUrl: "https://turno.test/download",
    }),
  ).toBe(true);
  const { getByRole, getByText, getByTestId } = render(
    <ClientVersionGate>
      <div>the app</div>
    </ClientVersionGate>,
  );
  expect(
    getByRole("heading", { name: "Atualize o Turno para continuar" }),
  ).toBeTruthy();
  expect(
    getByText(
      "Esta versão do Turno é mais antiga que o servidor com que ela fala. Instale a nova versão para continuar.",
    ),
  ).toBeTruthy();
  const download = getByText("Baixar o Turno").closest("a");
  expect(download?.getAttribute("href")).toBe("https://turno.test/download");
  expect(getByTestId("client-version-detail").textContent).toContain(
    "web 1.0.0",
  );
});

test("the refusal names the app and the minimum it must reach", () => {
  noteClientRefusal({
    error: "CLIENT_UPDATE_REQUIRED",
    client: "desktop",
    version: "1.9.0",
    minimumVersion: "2.0.0",
  });
  expect(clientRefusal()).toEqual({
    client: "desktop",
    version: "1.9.0",
    minimumVersion: "2.0.0",
  });
});

test("an answer that is not this refusal is left alone", () => {
  expect(noteClientRefusal({ error: "budget_exceeded" })).toBe(false);
  expect(noteClientRefusal(null)).toBe(false);
  expect(noteClientRefusal({ error: "CLIENT_UPDATE_REQUIRED" })).toBe(false);
  expect(clientRefusal()).toBeNull();
});
