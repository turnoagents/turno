import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup } from "@testing-library/react";
import { type AuditEvent, whenText } from "@/components/audit/audit-cells";
import { freeAppSummary } from "@/components/connections/free-apps";
import i18n from "@/i18n";
import { whatIfText } from "@/lib/what-if/text";

/*
 * The last English in Admin: the What-if grant sentence and its tool names, the Audit date, and the
 * catalogue description shown on Plugins. Each is a string the server sends or a date the browser
 * formats; the screen owns the pt-BR version.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

test("the What-if grant sentence names the tool and the app in pt-BR", async () => {
  await i18n.changeLanguage("pt-BR");
  try {
    expect(
      whatIfText({
        t: "{{bot}} has been given {{tool}}.",
        v: {
          bot: "Assistente de e-mails",
          tool: {
            t: '"{{tool}}" on {{app}}',
            v: { tool: { t: "List routines" }, app: { t: "Routines" } },
          },
        },
      }),
    ).toBe('Assistente de e-mails recebeu "Listar rotinas" em Rotinas.');
  } finally {
    await i18n.changeLanguage("en");
  }
});

test("the Audit date reads in pt-BR rather than English", async () => {
  await i18n.changeLanguage("pt-BR");
  try {
    const text = whenText({
      createdAt: "2026-11-12T12:00:00.000Z",
    } as AuditEvent);
    expect(text).toContain("nov");
    expect(text).not.toContain("Nov");
  } finally {
    await i18n.changeLanguage("en");
  }
});

test("a catalogue description the server sends is translated on Plugins", async () => {
  await i18n.changeLanguage("pt-BR");
  try {
    expect(
      freeAppSummary(
        "parallel-authenticated",
        "Public-web search and extraction using this deployment's Parallel API key.",
      ),
    ).toBe(
      "Busca e extração na web com a chave de API do Parallel desta instalação.",
    );
  } finally {
    await i18n.changeLanguage("en");
  }
});
