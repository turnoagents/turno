import { describe, expect, test } from "bun:test";
import { createEmailService, EmailRateLimitedError } from "../src/email";
import { createLogTransport, type LoggedEmail } from "../src/email/log";
import { createEmailRateLimiter } from "../src/email/rate-limit";
import {
  invitationEmail,
  resetPasswordEmail,
  waitlistAlertEmail,
  waitlistReceivedEmail,
} from "../src/email/templates";

const URL = "https://turno.example/reset-password?token=secret-token";

describe("email templates", () => {
  test("reset is bilingual, names the brand and carries the link", () => {
    const message = resetPasswordEmail({
      to: "ada@example.com",
      name: "Ada",
      url: URL,
    });
    expect(message.subject).toContain("Redefinir sua senha");
    expect(message.subject).toContain("Reset your password");
    expect(message.text).toContain("Ada");
    expect(message.text).toContain(URL);
    expect(message.text).toContain("1 hora");
    expect(message.text).toContain("1 hour");
    expect(message.html).toContain(
      'href="https://turno.example/reset-password?token=secret-token"',
    );
    expect(message.html).toContain('src="cid:turno-logo"');
    expect(message.html).toContain('src="cid:turno-equipe"');
    expect(message.html).not.toContain("<svg");
    expect(message.html).not.toContain("http://");
    expect(message.html).not.toMatch(/<img[^>]+src="https?:/);
    expect(message.html).toContain("prefers-color-scheme: dark");
    expect(message.html).toContain('content="light dark"');
    // No steps on a reset, and the plain text stays complete.
    expect(message.text).not.toContain("1. Crie a conta");
    expect(message.html).toContain("Seus agentes trabalham. Você decide.");
    expect(message.html).toContain("Your agents do the work. You decide.");
    expect(message.text).toContain("Seus agentes trabalham. Você decide.");
    expect(message.attachments?.[0]?.contentId).toBe("turno-logo");
    expect(message.attachments?.[0]?.contentType).toBe("image/png");
    expect(message.attachments?.[0]?.content.length).toBeGreaterThan(100);
    expect(message.attachments?.map((a) => a.contentId)).toEqual([
      "turno-logo",
      "turno-equipe",
    ]);
  });

  test("an invitation says how long the link lives and escapes a name", () => {
    const message = invitationEmail({
      to: "ada@example.com",
      name: "<script>Ada</script>",
      url: URL,
      invitedBy: "Grace",
    });
    expect(message.text).toContain("7 dias");
    expect(message.text).toContain("7 days");
    expect(message.text).toContain("Grace");
    expect(message.html).not.toContain("<script>");
    expect(message.html).toContain("&lt;script&gt;");
  });
});

describe("the beta invitation", () => {
  const base = { to: "ada@example.com", name: "Ada", url: URL };

  test("Portuguese: the waitlist voice, three steps and the small print", () => {
    const message = invitationEmail({ ...base, locale: "pt-BR" });
    expect(message.subject).toBe("Sua vaga no Turno abriu");
    for (const line of [
      "Chegou a sua vez.",
      "Ada, você estava na lista de espera da beta do Turno, e a sua vaga abriu.",
      "Criar minha conta",
      "1. Crie a conta",
      "2. Conecte a sua conta de IA",
      "3. Dê a primeira tarefa ao seu agente",
      "7 dias",
      "uso único",
      "suporte@turnoagents.com",
      "turnoagents.com",
      URL,
    ])
      expect(message.text).toContain(line);
    expect(message.text).not.toContain("Your Turno spot");
    expect(message.html).toContain('lang="pt-BR"');
    expect(message.html).not.toContain("It's your turn.");
  });

  test("English: the same, in English", () => {
    const message = invitationEmail({ ...base, locale: "en" });
    expect(message.subject).toBe("Your Turno spot is open");
    for (const line of [
      "It's your turn.",
      "Ada, you were on the Turno beta waitlist, and your spot is open.",
      "Create my account",
      "1. Create your account",
      "2. Connect your AI account",
      "3. Give your agent its first task",
      "7 days",
      "works once",
      URL,
    ])
      expect(message.text).toContain(line);
    expect(message.text).not.toContain("Chegou a sua vez");
  });

  test("the beta invitation says the beta begins on a computer, in text and HTML, in both languages", () => {
    const pt = invitationEmail({ ...base, locale: "pt-BR" });
    const sentencePt =
      "A beta começa no computador: abra este convite no seu Mac ou Windows, ou crie a conta no celular e leve o link para lá.";
    expect(pt.text).toContain(sentencePt);
    expect(pt.html).toContain(sentencePt);

    const en = invitationEmail({ ...base, locale: "en" });
    const sentenceEn =
      "The beta starts on your computer: open this invitation on your Mac or Windows, or create your account on your phone and take the link there.";
    expect(en.text).toContain(sentenceEn);
    expect(en.html).toContain(sentenceEn);
  });

  test("with no known language it carries both, in order", () => {
    const message = invitationEmail(base);
    expect(message.subject).toBe(
      "Sua vaga no Turno abriu · Your Turno spot is open",
    );
    expect(message.text.indexOf("Chegou a sua vez.")).toBeLessThan(
      message.text.indexOf("It's your turn."),
    );
  });

  test("an administrator's approval (waitlist) is still the beta voice; a colleague's invitation keeps its meaning", () => {
    const approved = invitationEmail({
      ...base,
      invitedBy: "admin@turno.example",
      waitlist: true,
      locale: "pt-BR",
    });
    expect(approved.subject).toBe("Sua vaga no Turno abriu");
    expect(approved.text).not.toContain("admin@turno.example");
    const team = invitationEmail({
      ...base,
      invitedBy: "Grace",
      locale: "pt-BR",
    });
    expect(team.subject).toBe("Convite para o Turno");
    expect(team.text).toContain("Grace convidou você");
    expect(team.text).not.toContain("1. Crie a conta");
  });

  test("the button is a table cell with a background, so it survives Outlook and blocked images", () => {
    const html = invitationEmail({ ...base, locale: "pt-BR" }).html;
    expect(html).toMatch(/<td class="t-btn" bgcolor="#3355ff"/);
    expect(html).toContain(`href="${URL}"`);
    expect(html).toContain('bgcolor="#0b0b0c"');
  });
});

describe("waitlist confirmation and admin alert emails", () => {
  test("waitlistReceivedEmail renders beta confirmation in PT and EN", () => {
    const pt = waitlistReceivedEmail({
      to: "ada@example.com",
      kind: "beta",
      locale: "pt-BR",
    });
    expect(pt.template).toBe("waitlist-received");
    expect(pt.subject).toBe("Você está na lista da beta do Turno");
    expect(pt.text).toContain("Você está na lista.");
    expect(pt.html).toContain('bgcolor="#3355ff"');
    expect(pt.html).toContain('src="cid:turno-logo"');
    expect(pt.html).toContain('src="cid:turno-equipe"');

    const en = waitlistReceivedEmail({
      to: "ada@example.com",
      kind: "beta",
      locale: "en",
    });
    expect(en.subject).toBe("You're on the Turno beta waitlist");
    expect(en.text).toContain("You're on the list.");
  });

  test("waitlistReceivedEmail renders trial afternoon confirmation with company and routine", () => {
    const pt = waitlistReceivedEmail({
      to: "maya@vinhoria.com.br",
      kind: "trial",
      locale: "pt-BR",
      name: "Maya",
      company: "Vinhoria",
      routine: "cobrar boleto vencido",
    });
    expect(pt.subject).toContain("tarde de prova");
    expect(pt.text).toContain("Vinhoria");
    expect(pt.text).toContain("cobrar boleto vencido");
    expect(pt.html).toContain("Vinhoria");
  });

  test("waitlistAlertEmail includes all submitted enterprise fields and escapes HTML", () => {
    const alert = waitlistAlertEmail({
      to: "admin@turnoagents.com",
      origin: "empresas-tarde-de-prova",
      adminUrl: "https://app.turnoagents.com/settings",
      company: "<script>Padaria Silva</script>",
      name: "Carlos",
      contact: "+55 11 91234-5678",
      size: "4 a 10",
      routine: "cobrar boleto vencido",
      whereRuns: "no meu computador",
      locale: "pt-BR",
    });
    expect(alert.template).toBe("waitlist-alert");
    expect(alert.subject).toContain("[Turno Empresas] Tarde de prova:");
    expect(alert.text).toContain("+55 11 91234-5678");
    expect(alert.text).toContain("cobrar boleto vencido");
    expect(alert.html).not.toContain("<script>");
    expect(alert.html).toContain("&lt;script&gt;Padaria Silva&lt;/script&gt;");
  });
});

describe("the transports", () => {
  test("log records metadata and never the body or the link", async () => {
    const logged: LoggedEmail[] = [];
    const transport = createLogTransport({
      from: "Turno <onboarding@resend.dev>",
      sink: (entry) => logged.push(entry),
    });
    await transport.send(
      resetPasswordEmail({ to: "ada@example.com", url: URL }),
    );
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({
      to: "ada@example.com",
      template: "reset-password",
    });
    expect(JSON.stringify(logged[0])).not.toContain("secret-token");
    expect(transport.configured).toBe(false);
  });

  test("Resend is called with the bearer key, the sender and both bodies", async () => {
    let captured: { url: string; init: RequestInit } | undefined;
    const service = createEmailService({
      apiKey: "re_test_key",
      from: "Turno <onboarding@resend.dev>",
      fetch: (async (url: string | URL | Request, init?: RequestInit) => {
        captured = { url: String(url), init: init ?? {} };
        return Response.json({ id: "email_123" });
      }) as typeof fetch,
    });
    const result = await service.sendTemplate("verify-email", {
      to: "ada@example.com",
      url: URL,
    });
    expect(result.id).toBe("email_123");
    expect(captured?.url).toBe("https://api.resend.com/emails");
    const sent = captured;
    if (!sent) throw new Error("Resend was not called.");
    const headers = sent.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer re_test_key");
    const body = JSON.parse(String(sent.init.body)) as {
      from: string;
      to: string[];
      subject: string;
      html: string;
      text: string;
      attachments?: {
        filename: string;
        content: string;
        content_id: string;
        content_type: string;
      }[];
    };
    expect(body.from).toBe("Turno <onboarding@resend.dev>");
    expect(body.to).toEqual(["ada@example.com"]);
    expect(body.html).toContain(URL);
    expect(body.text).toContain(URL);
    expect(body.attachments?.[0]).toMatchObject({
      filename: "turno-logo.png",
      content_id: "turno-logo",
      content_type: "image/png",
    });
  });

  test("a Resend refusal is an error without the key in its message", async () => {
    const service = createEmailService({
      apiKey: "re_secret_key",
      from: "Turno <onboarding@resend.dev>",
      fetch: (async () =>
        Response.json(
          { message: "The domain is not verified." },
          { status: 403 },
        )) as typeof fetch,
    });
    let message = "";
    try {
      await service.sendTemplate("invitation", {
        to: "ada@example.com",
        url: URL,
      });
    } catch (error) {
      message = String(error);
    }
    expect(message).toContain("403");
    expect(message).not.toContain("re_secret_key");
  });

  test("the status says when the test domain is in use, and never the key", () => {
    const service = createEmailService({
      from: "Turno <onboarding@resend.dev>",
    });
    expect(service.status()).toEqual({
      configured: false,
      transport: "log",
      from: "Turno <onboarding@resend.dev>",
      testDomain: true,
    });
    expect(JSON.stringify(service.status())).not.toContain("re_");

    const configured = createEmailService({
      apiKey: "re_secret",
      from: "Turno <hello@turno.example>",
    });
    expect(configured.status()).toEqual({
      configured: true,
      transport: "resend",
      from: "Turno <hello@turno.example>",
      testDomain: false,
    });
  });
});

describe("the send limiter", () => {
  test("allows three in the window and then names the wait", () => {
    let now = 0;
    const limiter = createEmailRateLimiter({
      windowMs: 60_000,
      max: 3,
      now: () => now,
    });
    for (let i = 0; i < 3; i += 1) {
      expect(limiter.check("reset:ada@example.com").allowed).toBe(true);
      limiter.record("reset:ada@example.com");
    }
    const refused = limiter.check("reset:ada@example.com");
    expect(refused.allowed).toBe(false);
    if (!refused.allowed) expect(refused.retryAfterSeconds).toBeGreaterThan(0);
    now = 61_000;
    expect(limiter.check("reset:ada@example.com").allowed).toBe(true);
  });

  test("the service refuses the fourth message before the transport", async () => {
    let sends = 0;
    const service = createEmailService({
      from: "Turno <onboarding@resend.dev>",
      fetch: (async () => {
        sends += 1;
        return Response.json({ id: "email" });
      }) as typeof fetch,
      apiKey: "re_test",
    });
    for (let i = 0; i < 3; i += 1)
      await service.sendTemplate("invitation", {
        to: "ada@example.com",
        url: URL,
      });
    let refused: unknown;
    try {
      await service.sendTemplate("invitation", {
        to: "ada@example.com",
        url: URL,
      });
    } catch (error) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(EmailRateLimitedError);
    expect(sends).toBe(3);
  });
});
