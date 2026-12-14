import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import i18n, { brandText } from "@/i18n";
import ptBR from "@/i18n/locales/pt-BR.json";
import { appConfig } from "@/lib/generated/application-config";

/*
 * BRAND-PT (#67): nothing a person reads in the first use says "OpenBot".
 *
 * Seen in a personal-edition build of the app (the edition the Mac runs): Rotinas, Sobre e
 * atualizações, Minhas contas de IA, Perfil and the home screen all said "OpenBot", and a starter
 * agent called "Personal Assistant", "Powered by OpenBot", came with it. Two causes, both pinned
 * here:
 *
 *  1. every sentence goes through `brandText` with the package's `product_name`, and the personal
 *     and hermes packages still said `product_name: OpenBot`;
 *  2. the starter agent and its channel were English text written with the upstream name.
 *
 * `no-upstream-name.test.tsx` draws every screen under whichever package built this run; this file
 * reads the packages themselves, and the whole catalogue in both languages.
 */

const examples = join(import.meta.dir, "../../examples");
const read = (path: string) => readFileSync(join(examples, path), "utf8");

describe("the packages that ship to people name the product Turno", () => {
  for (const name of ["personal", "hermes", "empresa", "fintech"]) {
    test(`${name}/brand.yaml`, () => {
      const brand = parse(read(`${name}/brand.yaml`)) as {
        tenant: { product_name: string };
      };
      expect(brand.tenant.product_name).not.toBe("OpenBot");
    });
  }
});

describe("the personal edition's first agent and channel", () => {
  const agents = (
    parse(read("personal/agents.yaml")) as {
      agents: Record<string, string>[];
    }
  ).agents;
  const starter = agents.find((agent) => agent.id === "personal-assistant");

  test("the starter keeps its id and takes its name from the installation's brand", () => {
    expect(starter?.name).toMatch(/^\$\{PRODUCT_NAME\}$/);
  });

  test("nothing a person reads about it names the upstream product", () => {
    const channels = (
      parse(read("personal/channels.yaml")) as {
        channels: Record<string, string>[];
      }
    ).channels;
    const shown = [
      starter?.name,
      starter?.title,
      starter?.role_description,
      ...channels.flatMap((channel) => [channel.name, channel.description]),
    ].join("\n");
    expect(shown).not.toContain("OpenBot");
    expect(shown).not.toContain("Personal Assistant");
  });
});

describe("the catalogue, in both languages", () => {
  const withName = Object.entries(ptBR as Record<string, string>).filter(
    ([key, value]) => key.includes("OpenBot") || value.includes("OpenBot"),
  );

  test("the catalogue still carries the upstream name, so the check below is not empty", () => {
    expect(withName.length).toBeGreaterThan(100);
  });

  test("the app's own product name is not the upstream one", () => {
    expect(appConfig.brand.productName).not.toBe("OpenBot");
  });

  for (const language of ["en", "pt-BR"] as const) {
    test(`every sentence that names the product says ${appConfig.brand.productName} in ${language}`, async () => {
      await i18n.changeLanguage(language);
      try {
        const leaks = withName
          .map(([key]) => i18n.t(key))
          .filter((shown) => shown.includes("OpenBot"));
        expect(leaks).toEqual([]);
      } finally {
        await i18n.changeLanguage(appConfig.brand.defaultLocale);
      }
    });
  }

  test("a name written into a label read aloud is swapped the same way", () => {
    expect(brandText("Início de OpenBot", "Turno")).toBe("Início de Turno");
    expect(brandText("OpenBot home", "Turno")).toBe("Turno home");
  });
});
