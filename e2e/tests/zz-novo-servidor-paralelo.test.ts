// Captura da janela "Novo servidor em outro computador" (Figma 491:501503), não commitar.
import { test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { captureVariants } from "../support/capturas";

const OUT = `${process.env.CAPTURES_DIR ?? "/tmp/novo-servidor-shots"}-paralelo`;
mkdirSync(OUT, { recursive: true });

const STATES: Record<string, object> = {
  "1-esperando": { state: "waiting", secondsLeft: 742 },
  "2-instalando": { state: "installing", step: "installing", secondsLeft: 600 },
  "3-falhou": {
    state: "failed",
    code: "port_in_use",
    message:
      "Porta(s) já em uso: 80. Libere essa(s) porta(s) antes de instalar o Turno.",
    secondsLeft: 500,
  },
  "4-conectado": {
    state: "registered",
    server: {
      id: "srv_1",
      name: "vps-hetzner-01",
      address: "https://vps.example.com",
    },
  },
};

test("novo servidor (paralelo)", async () => {
  const notes: string[] = [];
  const result = await captureVariants({
    out: OUT,
    concurrency: Number(process.env.CAPTURE_LANES ?? 4),
    run: async ({ page, tag }) => {
      let current = "1-esperando";
      await page.route(/\/api\/servers\/claims\/[^/?]+$/, (route) =>
        route.fulfill({
          json: {
            expiresAt: new Date(Date.now() + 14 * 60_000).toISOString(),
            ...STATES[current],
          },
        }),
      );
      await page.route(/\/api\/servers\/claims$/, (route) =>
        route.fulfill({
          status: 201,
          json: {
            claim: "tc_shot",
            expiresAt: new Date(Date.now() + 14 * 60_000).toISOString(),
            expiresInSeconds: 840,
            command:
              "{ echo TURNO_CLAIM=tc_shot; echo TURNO_ACCOUNT_URL=https://app.turnoagents.com; curl -fsSL https://app.turnoagents.com/install-server.sh; } | sudo bash -s",
            commandForAgent:
              "Install a Turno server on this machine and connect it to the account.",
          },
        }),
      );
      await page.goto("/servers");
      await page
        .getByRole("button", { name: /Other options|Outras opções/ })
        .first()
        .click();
      await page
        .getByText(
          /New server on another computer|Novo servidor em outro computador/,
        )
        .first()
        .click();
      await page.getByTestId("claim-command").waitFor();
      for (const name of Object.keys(STATES)) {
        current = name;
        await page.waitForTimeout(3600); // one poll
        const dialog = page.locator('[role="dialog"]');
        await dialog.screenshot({ path: join(OUT, `${tag}-${name}.png`) });
        const over = await dialog.evaluate(
          (el) =>
            [...el.querySelectorAll("*")].filter(
              (n) =>
                n.children.length === 0 &&
                n.scrollWidth > n.clientWidth + 1 &&
                getComputedStyle(n).overflow !== "visible",
            ).length,
        );
        if (over) notes.push(`${tag}-${name}: ${over} elemento(s) cortado(s)`);
      }
      await page.screenshot({ path: join(OUT, `${tag}-0-tela.png`) });
    },
  });
  console.log(`TEMPO paralelo: ${(result.ms / 1000).toFixed(1)} s`);
  const all = [...notes, ...result.notes];
  console.log("NOTAS:", all.length ? all.join(" | ") : "nenhuma");
  if (result.notes.length) throw new Error(result.notes.join("\n"));
}, 600_000);
