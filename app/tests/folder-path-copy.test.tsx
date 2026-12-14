import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { FolderPath } from "@/components/manage/folder-path";
import i18n from "@/i18n";
import { settleReactWork } from "./settle-react-work";

const PATH = "/private/tmp/turno-dogfood-repo/reports/2026/august.csv";

beforeAll(async () => {
  GlobalRegistrator.register();
  await i18n.changeLanguage("pt-BR");
});
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  await i18n.changeLanguage("en");
  GlobalRegistrator.unregister();
});

test("the approved folder shows both ends of its real path, the whole path on hover, and copies it", async () => {
  const writeText = spyOn(
    { writeText: async (_value: string) => {} },
    "writeText",
  );
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });

  const view = render(<FolderPath path={PATH} />);
  const shown = view.getByTitle(PATH);
  expect(shown.textContent).toContain("turno-dogfood-repo");
  expect(shown.textContent).toContain("august.csv");
  expect(shown.textContent).not.toBe(PATH);
  expect(shown.textContent).toContain("…");

  fireEvent.click(
    view.getByRole("button", { name: "Copiar caminho da pasta" }),
  );
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(PATH));
});
