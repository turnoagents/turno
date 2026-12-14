import { expect, test } from "bun:test";
import { chromium } from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";
import {
  seedFakePlanForEmail,
  waitForFakePlanListed,
} from "../support/fake-plan";

/**
 * One card from "Start" to "done" through the panel (#703), with nothing stood in but the model: the
 * agent works, the card asks for a review, a change sends it back, and the approval closes it.
 *
 * Run it with `E2E_ONE_PERSON=1`, the Mac's own case: with two people on one shared computer the
 * server refuses the turn, and the card would stay in progress.
 */
const BASE = e2eConfig.baseURL;

type Card = { id: string; status: string };
type Story = { canAskAgent: boolean; events: { kind: string }[] };

test.skipIf(process.env.E2E_ONE_PERSON !== "1")(
  "a card is started, reviewed, sent back, reviewed again and approved",
  async () => {
    const { accountId } = seedFakePlanForEmail(e2eConfig.adminEmail);
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext({
        baseURL: BASE,
        viewport: e2eConfig.desktop,
      });
      await context.addInitScript(() =>
        localStorage.setItem("openbot.locale", "pt-BR"),
      );
      const page = await context.newPage();
      page.setDefaultTimeout(20_000);
      await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
      const api = page.request;
      await api.post(`${BASE}/api/me/onboarding`, {
        data: { completed: true },
      });
      await waitForFakePlanListed(page, BASE, accountId);
      const made = await api.post(`${BASE}/api/agents`, {
        data: {
          name: "Lyra",
          title: "Marketing",
          roleDescription: "Marketing",
          visibility: "private",
        },
      });
      const agent = ((await made.json()) as { agent: { id: string } }).agent.id;
      const saved = await api.patch(`${BASE}/api/agents/${agent}`, {
        data: { model: { provider: "openai", model: "gpt-6-luna", accountId } },
      });
      expect(saved.ok()).toBe(true);
      const created = await api.post(`${BASE}/api/board/items`, {
        data: {
          title: "Escrever a proposta",
          status: "todo",
          assignee: { kind: "agent", id: agent },
        },
      });
      expect(created.status()).toBe(201);

      const card = async () => {
        const answer = await api.get(`${BASE}/api/board/cards`);
        const found = ((await answer.json()) as { cards: Card[] }).cards.find(
          (item) => item.status !== "archived",
        );
        if (!found) throw new Error("the card is gone");
        return found;
      };
      const id = (await card()).id;
      const story = async () => {
        const answer = await api.get(
          `${BASE}/api/board/items/${id}/activity?limit=100`,
        );
        return (await answer.json()) as Story;
      };
      /** The story's kinds, once it has the line that is waited for that many times. */
      const told = async (kind: string, times: number) => {
        const end = Date.now() + 45_000;
        let kinds: string[] = [];
        while (Date.now() < end) {
          kinds = (await story()).events.map((event) => event.kind);
          if (kinds.filter((item) => item === kind).length >= times)
            return kinds;
          await Bun.sleep(300);
        }
        throw new Error(`"${kind}" never came ${times}x: ${kinds.join(", ")}`);
      };

      const panel = page.locator('[data-slot="card-panel"]');
      await page.goto(`/tasks/board?card=${id}`);
      await panel.getByRole("button", { name: "Iniciar" }).click();
      await told("moved_to_review", 1);
      expect((await story()).canAskAgent).toBe(true);

      await page.goto(`/tasks/board?card=${id}`);
      await panel.getByRole("button", { name: "Pedir ajuste" }).click();
      await page.keyboard.type("Troque o preço do plano anual");
      await page.keyboard.press("Enter");
      await panel.getByText("Troque o preço do plano anual").waitFor();
      await told("moved_to_review", 2);

      await page.reload();
      await panel.getByRole("button", { name: "Aprovar e concluir" }).click();
      await panel.getByText("aprovou e concluiu").waitFor();
      expect((await card()).status).toBe("done");
      expect(await told("approved", 1)).toEqual([
        "created",
        "agent_started",
        "agent_comment",
        "moved_to_review",
        "changes_requested",
        "agent_comment",
        "moved_to_review",
        "approved",
      ]);
    } finally {
      await browser.close();
    }
  },
  240_000,
);
