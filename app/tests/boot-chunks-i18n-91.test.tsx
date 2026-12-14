import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import i18n, { ensureLocaleLoaded, setLocale } from "@/i18n";
import { selectOpenBotManualChunk } from "../vite.config";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterAll(async () => {
  window.localStorage.clear();
  await i18n.changeLanguage("en");
  GlobalRegistrator.unregister();
});

describe("Phase 1 boot & code-splitting guards (91)", () => {
  test("selectOpenBotManualChunk isolates pt-BR.json into locale-pt-br", () => {
    expect(
      selectOpenBotManualChunk("/repo/app/src/i18n/locales/pt-BR.json"),
    ).toBe("locale-pt-br");
  });

  test("ensureLocaleLoaded and setLocale load pt-BR and switch languages cleanly", async () => {
    await ensureLocaleLoaded("en");
    await ensureLocaleLoaded("pt-BR");
    expect(i18n.hasResourceBundle("pt-BR", "translation")).toBe(true);

    setLocale("pt-BR");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(window.localStorage.getItem("openbot.locale")).toBe("pt-BR");
    expect(i18n.language).toBe("pt-BR");
    expect(i18n.t("Projects")).toBe("Projetos");

    setLocale("en");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(window.localStorage.getItem("openbot.locale")).toBe("en");
    expect(i18n.language).toBe("en");
    expect(i18n.t("Projects")).toBe("Projects");
  });

  test("extracted route files export only Route so TanStack Router autoCodeSplitting stays active", () => {
    const routesDir = path.resolve(import.meta.dir, "../src/routes");
    const routeFiles = [
      "_authed/_app/tasks.board.tsx",
      "_authed/_app/servers.tsx",
      "_authed/_app/routines.tsx",
      "_authed/_app/knowledge.memory.tsx",
      "_authed/_app/projects.tsx",
      "_authed/_app/projects_.$projectId.tsx",
      "_authed/admin/providers.tsx",
      "_authed/admin/what-if.tsx",
      "_authed/settings/route.tsx",
      "_authed/settings/this-computer.tsx",
      "_authed/settings/phone.tsx",
      "_authed/settings/browsers.tsx",
    ];
    for (const rel of routeFiles) {
      const content = fs.readFileSync(path.join(routesDir, rel), "utf8");
      const extraExports = [
        ...content.matchAll(
          /^export\s+(?:async\s+)?(?:function|const|class)\s+([A-Za-z0-9_]+)/gm,
        ),
      ]
        .map((match) => match[1])
        .filter((name) => name !== "Route");
      expect(extraExports).toEqual([]);
    }
  });
});
