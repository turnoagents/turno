/**
 * #448 (n) — the beta invitation through the link the guest list actually returns.
 *
 * WHY THIS FILE EXISTS, AND WHY IT IS ALONE. The (n) proof of the guest beta lived in a delivery
 * folder and drove the waiting list, the approval, the `/sign?invite=` screen and the invitation
 * endpoint; nothing in `e2e/tests` kept it. This is that part only, against the mounted app, so the
 * link the product generates and the screen it opens can never drift apart unnoticed. Nothing else
 * from that run is here: no route inventory, no sweeping, no WebSocket.
 *
 * IT IS SKIPPED, NOT GREEN, WITHOUT THE TWO FLAGS. `SIGNUP_INVITE_ONLY` and `ACCOUNTS_IDENTITY_ONLY`
 * are read by the SERVER at boot (server/src/config.ts), and `e2e/run.ts` starts one server for
 * every file, so a file cannot turn them on for itself. The acceptance runs this file in its own
 * pass:
 *
 *   SIGNUP_INVITE_ONLY=true ACCOUNTS_IDENTITY_ONLY=true scripts/verify-e2e.sh convites-448
 *
 * Without them the test is skipped and its name says why; a skipped file is not a pass, and
 * `verify-e2e.sh` refuses a run with no `N pass` line (scripts/verify-e2e.sh, last block).
 *
 * THE PUBLIC FORM HAS A WINDOW. `POST /api/lista-espera` allows five requests per hour per address
 * (server/src/waitlist/rate-limit.ts:12), so this file makes two — the used invitation and the
 * expired one — and nothing else in a normal run touches it. The rate door of Better Auth
 * (`/sign-in*` and `/sign-up*`: three per ten seconds) is avoided by giving each raw request a
 * different documentation address, the same device the server's own invitation test uses; the
 * screen keeps the real one.
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "bun";
import { chromium } from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

setDefaultTimeout(300_000);

const REQUIRED =
  process.env.SIGNUP_INVITE_ONLY === "true" &&
  process.env.ACCOUNTS_IDENTITY_ONLY === "true";
const BASE = e2eConfig.baseURL;
const API = `http://127.0.0.1:${process.env.E2E_SERVER_PORT ?? "3928"}`;
const SUFFIX = String(process.pid);
const PASSWORD = "Convidado-N-SEM-Papel-2026!";

type Row = { status: number; body: string; json: Record<string, unknown> };

function psql(sql: string): string {
  const container = process.env.E2E_DB_CONTAINER;
  const database = process.env.E2E_DB_NAME;
  const user = process.env.E2E_DB_USER;
  const password = process.env.E2E_DB_PASSWORD;
  if (!container || !database || !user || !password)
    throw new Error(
      "the e2e database environment is incomplete (E2E_DB_CONTAINER/NAME/USER/PASSWORD)",
    );
  const result = spawnSync({
    cmd: [
      "docker",
      "exec",
      "-e",
      `PGPASSWORD=${password}`,
      container,
      "psql",
      "-h",
      "127.0.0.1",
      "-U",
      user,
      "-d",
      database,
      "-tA",
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      sql,
    ],
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0)
    throw new Error(`psql failed: ${result.stderr.toString().slice(0, 400)}`);
  return result.stdout.toString().trim();
}

const accounts = (email: string) =>
  psql(
    `select count(*) from users where email = '${email.replaceAll("'", "''")}'`,
  );
const roles = (email: string) =>
  psql(
    `select count(*) from user_roles r join users u on u.id = r.user_id where u.email = '${email.replaceAll("'", "''")}'`,
  );

/** One request to the API, with its own client address so the auth door does not merge the cases. */
async function call(
  visitor: number,
  method: string,
  path: string,
  body?: Record<string, unknown>,
): Promise<Row> {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: {
      origin: BASE,
      "accept-language": "pt-BR",
      "x-forwarded-for": `198.51.100.${visitor}`,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // A redirect or an HTML answer: the status is the fact.
  }
  return { status: response.status, body: text, json };
}

const errorOf = (row: Row) => String(row.json.error ?? "");

/** The link the product returns: `/sign?invite=<token>` (server/src/beta/waitlist-approval.ts:99). */
function tokenOf(link: string): string {
  return new URL(link).searchParams.get("invite") ?? "";
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test.skipIf(!REQUIRED)(
  "(n) convites pelo link real, no app montado — exige SIGNUP_INVITE_ONLY=true e ACCOUNTS_IDENTITY_ONLY=true no servidor",
  async () => {
    const emailUsed = `convite.trava.usado.${SUFFIX}@turno.local`;
    const emailOther = `convite.trava.outro.${SUFFIX}@turno.local`;
    const emailGarbage = `convite.trava.lixo.${SUFFIX}@turno.local`;
    const emailExpired = `convite.trava.vencido.${SUFFIX}@turno.local`;
    const emailNone = `convite.trava.sem.${SUFFIX}@turno.local`;
    const browser = await chromium.launch();
    try {
      const admin = await browser.newContext({
        baseURL: BASE,
        viewport: e2eConfig.desktop,
      });
      const page = await admin.newPage();
      await page.goto(`${BASE}/sign`, { waitUntil: "domcontentloaded" });
      await page.locator('input[type="email"]').waitFor({ timeout: 120_000 });
      await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);

      /**
       * The invitation the way the product makes it: the site's form, then an administrator's
       * approval, whose answer carries the link when no mail sender is configured (the e2e has
       * none). The address is never sent anywhere.
       */
      const invite = async (email: string) => {
        const signedUp = await admin.request.post(`${BASE}/api/lista-espera`, {
          form: { origem: "site-beta", email, idioma: "pt-BR" },
        });
        expect(signedUp.status(), `lista de espera de ${email}`).toBeLessThan(
          400,
        );
        const listed = (await (
          await admin.request.get(`${BASE}/api/admin/lista-espera`)
        ).json()) as { entries?: { id: string; email: string }[] };
        const entry = listed.entries?.find(
          (candidate) => candidate.email.toLowerCase() === email.toLowerCase(),
        );
        expect(entry, `o convite de ${email} na lista`).toBeDefined();
        const approved = await admin.request.post(
          `${BASE}/api/admin/lista-espera/${entry?.id}/approve`,
          { data: {} },
        );
        expect(approved.status(), `aprovação de ${email}`).toBeLessThan(400);
        const link = (
          (await approved.json()) as { delivery?: { link?: string } }
        ).delivery?.link;
        expect(link, `o link de ${email}`).toBeDefined();
        return link ?? "";
      };

      // 1) The real link, read from the parameter the screen reads.
      const link = await invite(emailUsed);
      const token = tokenOf(link);
      expect(new URL(link).pathname, "o caminho do link").toBe("/sign");
      expect(token.length, "o token do link").toBeGreaterThanOrEqual(32);
      expect(token, "o convite não é a palavra sign").not.toBe("sign");
      const read = await call(
        1,
        "GET",
        `/api/auth/invite?token=${encodeURIComponent(token)}`,
      );
      expect(read.status, "a leitura do convite").toBe(200);
      expect(read.json.valid, "o convite é válido").toBe(true);
      expect(String(read.json.email).toLowerCase(), "o e-mail do convite").toBe(
        emailUsed,
      );
      console.log(
        `(n) link ${new URL(link).pathname}?invite=<${token.length} chars>`,
      );

      // 2) Another address with this invitation: refused, no row, and the invitation is not spent.
      const other = await call(2, "POST", "/api/auth/invite/sign-up", {
        token,
        email: emailOther,
        password: PASSWORD,
        name: "Outra Pessoa",
      });
      expect(other.status, `outro e-mail: ${other.body.slice(0, 160)}`).toBe(
        403,
      );
      expect(errorOf(other), "o código da recusa").toBe(
        "invite_email_mismatch",
      );
      expect(accounts(emailOther), "contas do outro e-mail").toBe("0");
      const stillThere = await call(
        3,
        "GET",
        `/api/auth/invite?token=${encodeURIComponent(token)}`,
      );
      expect(stillThere.status, "o convite depois da recusa").toBe(200);

      // 3) Text that is not an invitation.
      const garbage = "sign";
      const garbageRead = await call(
        4,
        "GET",
        `/api/auth/invite?token=${garbage}`,
      );
      expect(garbageRead.status, "a leitura de um texto qualquer").toBe(410);
      expect(errorOf(garbageRead), "o erro da leitura").toBe("invite_invalid");
      const garbageSignUp = await call(5, "POST", "/api/auth/invite/sign-up", {
        token: garbage,
        email: emailGarbage,
        password: PASSWORD,
        name: "Texto Qualquer",
      });
      expect(garbageSignUp.status, "o cadastro com texto qualquer").toBe(410);
      expect(errorOf(garbageSignUp), "o erro do cadastro").toBe(
        "invite_invalid",
      );
      expect(accounts(emailGarbage), "contas com texto qualquer").toBe("0");

      // 4) Expired: the same real link, with its validity moved into the past in the run's database.
      const expiredLink = await invite(emailExpired);
      const expiredToken = tokenOf(expiredLink);
      psql(
        `update beta_invites set token_expires_at = now() - interval '1 minute' where email = '${emailExpired}'`,
      );
      const expiredRead = await call(
        6,
        "GET",
        `/api/auth/invite?token=${encodeURIComponent(expiredToken)}`,
      );
      expect(expiredRead.status, "a leitura do vencido").toBe(410);
      const expiredSignUp = await call(7, "POST", "/api/auth/invite/sign-up", {
        token: expiredToken,
        email: emailExpired,
        password: PASSWORD,
        name: "Convite Vencido",
      });
      expect(
        expiredSignUp.status,
        `o cadastro do vencido: ${expiredSignUp.body.slice(0, 160)}`,
      ).toBe(410);
      expect(errorOf(expiredSignUp), "o erro do vencido").toBe(
        "invite_invalid",
      );
      expect(accounts(emailExpired), "contas do vencido").toBe("0");

      // 5) No invitation at all: the closed beta still refuses the raw sign-up.
      const none = await call(8, "POST", "/api/auth/sign-up/email", {
        email: emailNone,
        password: PASSWORD,
        name: "Sem Convite",
      });
      expect(none.status, `sem convite: ${none.body.slice(0, 160)}`).toBe(403);
      expect(none.body.toLowerCase(), "a recusa é a da beta fechada").toContain(
        "beta fechada",
      );
      expect(accounts(emailNone), "contas sem convite").toBe("0");

      // 6) The real invitation used once, through the screen the link opens.
      const guest = await browser.newContext({ baseURL: BASE });
      let screenStatus: number | null = null;
      try {
        const screen = await guest.newPage();
        await screen.goto(link, { waitUntil: "domcontentloaded" });
        const field = screen.locator('input[type="password"]').first();
        await field.waitFor({ timeout: 60_000 });
        const shownEmail = await screen
          .locator('input[name="email"]')
          .first()
          .inputValue();
        expect(shownEmail.toLowerCase(), "o e-mail fixo na tela").toBe(
          emailUsed,
        );
        await field.fill(PASSWORD);
        const response = screen.waitForResponse(
          (candidate) =>
            new URL(candidate.url()).pathname === "/api/auth/invite/sign-up",
          { timeout: 60_000 },
        );
        await screen
          .getByRole("button", { name: /Criar conta|Create account/i })
          .click();
        screenStatus = (await response.catch(() => null))?.status() ?? null;
        const deadline = Date.now() + 60_000;
        while (Date.now() < deadline && accounts(emailUsed) !== "1")
          await wait(500);
      } finally {
        await guest.close();
      }
      expect(screenStatus, "o cadastro pela tela").toBe(200);
      expect(accounts(emailUsed), "contas do convidado").toBe("1");
      expect(roles(emailUsed), "papéis do convidado").toBe("0");
      expect(
        psql(
          `select count(*) from users where email = '${emailUsed}' and email_verified = true`,
        ),
        "e-mail verificado",
      ).toBe("1");
      expect(
        psql(
          `select count(*) from beta_invites where email = '${emailUsed}' and used_at is not null`,
        ),
        "o convite marcado como gasto",
      ).toBe("1");

      // 7) The same invitation again: refused before any account, and the account is untouched.
      const reused = await call(9, "POST", "/api/auth/invite/sign-up", {
        token,
        email: emailUsed,
        password: "Outra-Senha-2026!",
        name: "Reuso",
      });
      expect(reused.status, `o reuso: ${reused.body.slice(0, 160)}`).toBe(410);
      expect(errorOf(reused), "o erro do reuso").toBe("invite_invalid");
      const reusedRead = await call(
        10,
        "GET",
        `/api/auth/invite?token=${encodeURIComponent(token)}`,
      );
      expect(reusedRead.status, "a leitura do convite usado").toBe(410);
      expect(accounts(emailUsed), "a conta depois do reuso").toBe("1");

      // 8) Google: no provider in this deployment, so the barrier there is not proven here.
      const google = await call(11, "POST", "/api/auth/sign-in/social", {
        provider: "google",
        callbackURL: "/",
      });
      console.log(
        `(n) Google simulado: ${google.status} — sem provedor neste deploy, a barreira do convite no Google não é provada`,
      );

      console.log(
        `(n): convite real (${token.length} chars) lido 200; outro e-mail 403; texto qualquer 410; vencido 410; sem convite ${none.status}; tela ${screenStatus}; conta 1, papéis 0, verificada 1, convite gasto 1; reuso 410; conta depois 1`,
      );
    } finally {
      await browser.close();
    }
  },
);
