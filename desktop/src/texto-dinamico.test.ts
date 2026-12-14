import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { installTranslation } from "./i18n";

/*
 * This file came from the review. Bun walks every test file in one process, so the document has to be
 * registered and taken down here, like every other file in this folder — registering at import time
 * threw "Happy DOM has already been globally registered" as soon as another file had one open.
 */
beforeAll(() => {
  if (typeof document === "undefined")
    GlobalRegistrator.register({ url: "http://localhost:3020/" });
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

test("texto que o React muda continua mudando com a traducao ligada", async () => {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const text = document.createTextNode("12%");
  root.appendChild(text);
  const off = installTranslation(root);
  text.nodeValue = "47%";
  await new Promise((r) => setTimeout(r, 20));
  expect(text.nodeValue).toBe("47%");
  off();
  expect(text.nodeValue).toBe("47%");
});

test("rotulo que muda continua mudando", async () => {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const text = document.createTextNode("Stopped");
  root.appendChild(text);
  const off = installTranslation(root);
  text.nodeValue = "Running";
  await new Promise((r) => setTimeout(r, 20));
  expect(text.nodeValue).not.toMatch(/Parad|Stopped/);
  off();
});
