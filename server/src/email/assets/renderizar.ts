/**
 * Renders the three emails as a mail client would show them (#311): the `cid:` images swapped for the
 * attachments' own bytes, one PNG per message, language, width and colour scheme.
 *   bun server/src/email/assets/renderizar.ts <output folder>
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import {
  invitationEmail,
  resetPasswordEmail,
  verifyEmail,
  waitlistAlertEmail,
  waitlistReceivedEmail,
} from "../templates";

const out = process.argv[2] ?? "capturas";
mkdirSync(out, { recursive: true });
const url = "https://app.turnoagents.com/sign?invite=exemplo";
const to = "maya@vinhoria.com.br";
const messages = [
  ["convite-pt", invitationEmail({ to, name: "Maya", url, locale: "pt-BR" })],
  ["convite-en", invitationEmail({ to, name: "Maya", url, locale: "en" })],
  [
    "convite-equipe-pt",
    invitationEmail({
      to,
      name: "Maya",
      url,
      invitedBy: "Ana Souza",
      locale: "pt-BR",
    }),
  ],
  ["reset-pt", resetPasswordEmail({ to, name: "Maya", url })],
  ["verificar-pt", verifyEmail({ to, name: "Maya", url })],
  [
    "lista-beta-pt",
    waitlistReceivedEmail({ to, kind: "beta", locale: "pt-BR" }),
  ],
  ["lista-beta-en", waitlistReceivedEmail({ to, kind: "beta", locale: "en" })],
  [
    "aviso-empresas",
    waitlistAlertEmail({
      to,
      origin: "empresas-tarde-de-prova",
      adminUrl: "https://app.turnoagents.com/settings",
      company: "Vinhoria",
      name: "Maya",
      contact: "+55 11 91234-5678",
      size: "4 a 10",
      routine: "cobrar boleto vencido",
      whereRuns: "no meu computador",
      locale: "pt-BR",
    }),
  ],
] as const;

const browser = await chromium.launch();
for (const [name, message] of messages) {
  let html = message.html;
  for (const a of message.attachments ?? [])
    html = html.replaceAll(
      `cid:${a.contentId}`,
      `data:${a.contentType};base64,${a.content}`,
    );
  writeFileSync(join(out, `${name}.html`), html);
  for (const [w, h] of [
    [600, 900],
    [390, 900],
  ] as const)
    for (const scheme of ["light", "dark"] as const) {
      const ctx = await browser.newContext({
        viewport: { width: w, height: h },
        colorScheme: scheme,
        deviceScaleFactor: 2,
      });
      const page = await ctx.newPage();
      await page.setContent(html);
      await page.screenshot({
        path: join(
          out,
          `${name}-${w}-${scheme === "light" ? "claro" : "escuro"}.png`,
        ),
        fullPage: true,
      });
      await ctx.close();
    }
}
await browser.close();
console.log("ok");
