import {
  TURNO_LOGO_BASE64,
  TURNO_LOGO_CID,
  TURNO_LOGO_HEIGHT,
  TURNO_LOGO_WIDTH,
  TURNO_TEAM_BASE64,
  TURNO_TEAM_CID,
  TURNO_TEAM_HEIGHT,
  TURNO_TEAM_WIDTH,
} from "./logo";
import type { EmailLocale, EmailMessage, EmailTemplate } from "./types";

const BRAND = "Turno";
const SITE = "turnoagents.com";
const SITE_URL = "https://turnoagents.com";
const SUPPORT = "suporte@turnoagents.com";

/** The one place the campaign line changes. Messages without a known language carry both. */
export const EMAIL_TAGLINE = {
  pt: "Seus agentes trabalham. Você decide.",
  en: "Your agents do the work. You decide.",
} as const;

/**
 * The look of the site, in the five places an email client lets us draw it.
 *
 * LAYOUT is nested tables at 600 px with inline styles, the structure Cerberus (MIT,
 * github.com/TedGoas/Cerberus) and MJML (MIT) settled on because Outlook's Word engine ignores
 * almost everything else; the button is a table cell with a `bgcolor` around a block link, the
 * "bulletproof button" of the same lineage, so it stays a button with images blocked. The hidden
 * preheader and the `color-scheme` head tags are the React Email (MIT) and Maizzle (MIT) defaults.
 * Nothing here is copied from them; no build step, no dependency.
 *
 * COLOURS follow the Turno cobalt design system: light theme by default (accent #3355ff, ink #0b0b0c)
 * and dark theme under `prefers-color-scheme: dark` (accent #4d6bff, #0b0b0c, #141418, ink #f4f4f5)
 * for clients that honour it. The band at the top is night in both, as the hero is on the site.
 * Clients that ignore the query keep the light colours, which read well on their own.
 *
 * NO SVG, no web font, no remote image, no tracking link: the two images are PNG attachments
 * referenced by `cid:`, and with them blocked the band's own background colour and the alt text
 * still carry the message.
 */
const C = {
  light: {
    page: "#f4f6fb",
    card: "#ffffff",
    ink: "#0b0b0c",
    ink2: "#3f3f46",
    ink3: "#5c5c66",
    line: "#e5e7ef",
    accent: "#3355ff",
    accentInk: "#2240d8",
    chip: "#e8edff",
  },
  night: {
    page: "#0b0b0c",
    card: "#141418",
    ink: "#f4f4f5",
    ink2: "#c2c2cb",
    ink3: "#9a9aa6",
    line: "#272730",
    accent: "#4d6bff",
    accentInk: "#9cb0ff",
    chip: "#1b244d",
  },
} as const;
const BAND = "#0b0b0c";
const BAND_GLOW = "#121a3d";
const FONT =
  "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function greeting(name: string | undefined): string {
  const trimmed = name?.trim();
  return trimmed ? trimmed : "";
}

type Step = { title: string; text: string };

type DetailRow = { label: string; value: string };

/** Everything one language says. */
type Copy = {
  subject: string;
  /** The hidden line a mail list shows after the subject. */
  preheader: string;
  title: string;
  body: string[];
  /** Optional key-value rows (used for lead/request summaries). */
  details?: DetailRow[];
  action: string;
  /** "What happens next", numbered. Only the beta invitation has it. */
  stepsTitle?: string;
  steps?: Step[];
  /** The small print: what the link is, and what to do when it was not expected. */
  footer: string[];
};

const DARK_CSS = `
@media (prefers-color-scheme: dark) {
  .t-page { background:${C.night.page} !important; }
  .t-card { background:${C.night.card} !important; }
  .t-ink { color:${C.night.ink} !important; }
  .t-ink2 { color:${C.night.ink2} !important; }
  .t-ink3 { color:${C.night.ink3} !important; }
  .t-line { border-color:${C.night.line} !important; }
  .t-accent { color:${C.night.accentInk} !important; }
  .t-chip { background:${C.night.chip} !important; }
  .t-btn { background:${C.night.accent} !important; }
  .t-btn a { color:#ffffff !important; }
  .t-link { color:${C.night.accentInk} !important; }
  .t-meta { background:#1b1d26 !important; border-color:${C.night.line} !important; }
}
@media only screen and (max-width: 620px) {
  .t-wrap { width:100% !important; }
  .t-pad { padding-left:22px !important; padding-right:22px !important; }
  .t-h1 { font-size:28px !important; line-height:1.15 !important; }
}`;

/** One language's block: title, text, button, steps, small print. */
function section(copy: Copy, url: string, lang: "pt-BR" | "en"): string {
  const l = C.light;
  const body = copy.body
    .map(
      (line) =>
        `<p class="t-ink2" style="margin:0 0 14px;font:400 16px/1.6 ${FONT};color:${l.ink2}">${escapeHtml(line)}</p>`,
    )
    .join("");
  const details =
    copy.details && copy.details.length > 0
      ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="t-meta" style="margin:20px 0 0;background:#f7f9ff;border:1px solid ${l.line};border-radius:12px">` +
        copy.details
          .map(
            (row, idx) =>
              `<tr><td class="t-ink3${idx > 0 ? " t-line" : ""}" width="36%" valign="top" style="padding:10px 14px;${idx > 0 ? `border-top:1px solid ${l.line};` : ""}font:600 13px/1.45 ${FONT};color:${l.ink3}">${escapeHtml(row.label)}</td>` +
              `<td class="t-ink${idx > 0 ? " t-line" : ""}" valign="top" style="padding:10px 14px;${idx > 0 ? `border-top:1px solid ${l.line};` : ""}font:400 14px/1.45 ${FONT};color:${l.ink};word-break:break-word">${escapeHtml(row.value)}</td></tr>`,
          )
          .join("") +
        `</table>`
      : "";
  const button =
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:26px 0 0"><tr>` +
    `<td class="t-btn" bgcolor="${l.accent}" style="background:${l.accent};border-radius:10px">` +
    `<a href="${escapeHtml(url)}" style="display:block;padding:15px 30px;font:600 16px/1 ${FONT};color:#ffffff;text-decoration:none;border-radius:10px">${escapeHtml(copy.action)}</a>` +
    `</td></tr></table>` +
    `<p class="t-ink3" style="margin:12px 0 0;font:400 12px/1.5 ${FONT};color:${l.ink3};word-break:break-all">${escapeHtml(url)}</p>`;
  const steps = copy.steps
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="t-line" style="margin:30px 0 0;border-top:1px solid ${l.line}"><tr><td style="padding:24px 0 0">` +
      `<p class="t-accent" style="margin:0 0 14px;font:600 12px/1 ${FONT};letter-spacing:.08em;text-transform:uppercase;color:${l.accentInk}">${escapeHtml(copy.stepsTitle ?? "")}</p>` +
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">` +
      copy.steps
        .map(
          (step, index) =>
            `<tr><td width="40" valign="top" style="padding:0 0 16px">` +
            `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td class="t-chip t-accent" width="28" height="28" align="center" bgcolor="${l.chip}" style="width:28px;height:28px;border-radius:14px;background:${l.chip};font:700 14px/28px ${FONT};color:${l.accentInk};text-align:center">${index + 1}</td></tr></table>` +
            `</td><td valign="top" style="padding:0 0 16px">` +
            `<p class="t-ink" style="margin:0;font:600 16px/1.35 ${FONT};color:${l.ink}">${escapeHtml(step.title)}</p>` +
            `<p class="t-ink3" style="margin:2px 0 0;font:400 14px/1.5 ${FONT};color:${l.ink3}">${escapeHtml(step.text)}</p>` +
            `</td></tr>`,
        )
        .join("") +
      `</table></td></tr></table>`
    : "";
  const footer = copy.footer
    .map(
      (line) =>
        `<p class="t-ink3" style="margin:0 0 6px;font:400 13px/1.55 ${FONT};color:${l.ink3}">${escapeHtml(line)}</p>`,
    )
    .join("");
  return (
    `<div lang="${lang}">` +
    `<h1 class="t-h1 t-ink" style="margin:0 0 16px;font:700 34px/1.12 ${FONT};letter-spacing:-.02em;color:${l.ink}">${escapeHtml(copy.title)}</h1>` +
    body +
    details +
    button +
    steps +
    `<div style="margin:26px 0 0">${footer}</div>` +
    `</div>`
  );
}

function textBlock(copy: Copy, url: string, tagline: string): string[] {
  return [
    tagline,
    "",
    copy.title,
    "",
    ...copy.body,
    ...(copy.details && copy.details.length > 0
      ? ["", ...copy.details.map((row) => `${row.label}: ${row.value}`)]
      : []),
    "",
    `${copy.action}: ${url}`,
    ...(copy.steps
      ? [
          "",
          copy.stepsTitle ?? "",
          ...copy.steps.map(
            (step, index) => `${index + 1}. ${step.title}: ${step.text}`,
          ),
        ]
      : []),
    "",
    ...copy.footer,
  ];
}

/**
 * One message, in the language the caller knows.
 *
 * The waitlist form asks a person's language, so an invitation can go out in that one. Every other
 * message has no stored preference: guessing from an administrator's browser would send the wrong
 * one, so it carries a short Portuguese body followed by the same words in English. Either reader
 * finds their language, and neither is asked to configure one before they can recover an account.
 */
function bilingual(input: {
  pt: Copy;
  en: Copy;
  url: string;
  locale?: EmailLocale;
}): Pick<EmailMessage, "subject" | "text" | "html" | "attachments"> {
  const { pt, en, url, locale } = input;
  const withPt = locale !== "en";
  const withEn = locale !== "pt-BR";
  const l = C.light;

  const text = [
    ...(withPt ? textBlock(pt, url, EMAIL_TAGLINE.pt) : []),
    ...(withPt && withEn ? ["", "—", ""] : []),
    ...(withEn ? textBlock(en, url, EMAIL_TAGLINE.en) : []),
    "",
    `${SITE_URL} · ${SUPPORT}`,
  ].join("\n");

  const preheader = withPt ? pt.preheader : en.preheader;
  const band =
    `<tr><td align="center" class="t-pad" bgcolor="${BAND}" style="background:${BAND};background-image:linear-gradient(180deg,${BAND} 0%,${BAND_GLOW} 100%);padding:34px 40px 30px;border-radius:16px 16px 0 0">` +
    `<img src="cid:${TURNO_LOGO_CID}" width="${TURNO_LOGO_WIDTH}" height="${TURNO_LOGO_HEIGHT}" alt="${BRAND}" style="display:block;margin:0 auto 14px;border:0;outline:none;text-decoration:none;color:#f4f4f5;font:700 24px/1 ${FONT}" />` +
    (withPt
      ? `<p style="margin:0;font:500 15px/1.4 ${FONT};color:#d6e0ff">${EMAIL_TAGLINE.pt}</p>`
      : "") +
    (withEn
      ? `<p style="margin:${withPt ? "2px" : "0"} 0 0;font:${withPt ? "400 13px" : "500 15px"}/1.4 ${FONT};color:${withPt ? "#9a9aa6" : "#d6e0ff"}">${EMAIL_TAGLINE.en}</p>`
      : "") +
    `<img class="t-team" src="cid:${TURNO_TEAM_CID}" width="${TURNO_TEAM_WIDTH}" height="${TURNO_TEAM_HEIGHT}" alt="" style="display:block;width:${TURNO_TEAM_WIDTH}px;max-width:100%;height:auto;margin:18px auto 0;border:0;outline:none;text-decoration:none" />` +
    `</td></tr>`;

  const body =
    (withPt ? section(pt, url, "pt-BR") : "") +
    (withPt && withEn
      ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="t-line" style="margin:34px 0 30px;border-top:1px solid ${l.line}"><tr><td style="font-size:0;line-height:0;height:1px">&nbsp;</td></tr></table>`
      : "") +
    (withEn ? section(en, url, "en") : "");

  const footerLine = `<a class="t-link" href="${SITE_URL}" style="color:${l.accentInk};text-decoration:none">${SITE}</a> · <a class="t-link" href="mailto:${SUPPORT}" style="color:${l.accentInk};text-decoration:none">${SUPPORT}</a>`;

  const html =
    `<!doctype html><html lang="${withPt ? "pt-BR" : "en"}"><head>` +
    `<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta name="x-apple-disable-message-reformatting"><meta name="format-detection" content="telephone=no,address=no,email=no,date=no,url=no">` +
    `<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">` +
    `<title>${escapeHtml(withPt ? pt.subject : en.subject)}</title>` +
    `` +
    `<style>:root{color-scheme:light dark;supported-color-schemes:light dark}${DARK_CSS}</style></head>` +
    `<body class="t-page" bgcolor="${l.page}" style="margin:0;padding:0;background:${l.page};-webkit-text-size-adjust:100%">` +
    `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;mso-hide:all">${escapeHtml(preheader)}${"&#8199;&#847; ".repeat(40)}</div>` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="t-page" bgcolor="${l.page}" style="background:${l.page}"><tr><td align="center" style="padding:28px 12px">` +
    `<table role="presentation" class="t-wrap" width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px;max-width:600px">` +
    band +
    `<tr><td class="t-card t-pad" bgcolor="${l.card}" style="background:${l.card};padding:38px 40px 34px;border-radius:0 0 16px 16px">${body}</td></tr>` +
    `<tr><td align="center" style="padding:22px 20px 6px"><p class="t-ink3" style="margin:0 0 4px;font:600 13px/1.4 ${FONT};color:${l.ink3}">${BRAND}</p><p class="t-ink3" style="margin:0;font:400 13px/1.5 ${FONT};color:${l.ink3}">${footerLine}</p></td></tr>` +
    `</table></td></tr></table></body></html>`;

  return {
    subject:
      locale === "pt-BR"
        ? pt.subject
        : locale === "en"
          ? en.subject
          : `${pt.subject} · ${en.subject}`,
    text,
    html,
    attachments: [
      {
        filename: "turno-logo.png",
        content: TURNO_LOGO_BASE64,
        contentType: "image/png",
        contentId: TURNO_LOGO_CID,
      },
      {
        filename: "turno-equipe.png",
        content: TURNO_TEAM_BASE64,
        contentType: "image/png",
        contentId: TURNO_TEAM_CID,
      },
    ],
  };
}

export function resetPasswordEmail(input: {
  to: string;
  name?: string | null;
  url: string;
}): EmailMessage {
  const who = greeting(input.name ?? undefined);
  const message = bilingual({
    pt: {
      subject: "Redefinir sua senha",
      preheader: "O link vale por 1 hora e só pode ser usado uma vez.",
      title: "Redefinir sua senha",
      body: [
        `${who ? `${who}, ` : ""}recebemos um pedido para redefinir a senha da sua conta no ${BRAND}.`,
        "O link vale por 1 hora e só pode ser usado uma vez.",
      ],
      action: "Criar nova senha",
      footer: [
        "Se não foi você, ignore este e-mail; sua senha continua a mesma.",
      ],
    },
    en: {
      subject: "Reset your password",
      preheader: "The link is valid for 1 hour and can be used only once.",
      title: "Reset your password",
      body: [
        `${who ? `${who}, ` : ""}we received a request to reset the password for your ${BRAND} account.`,
        "The link is valid for 1 hour and can be used only once.",
      ],
      action: "Set a new password",
      footer: [
        "If this wasn't you, ignore this email; your password stays the same.",
      ],
    },
    url: input.url,
  });
  return { to: input.to, template: "reset-password", ...message };
}

export function verifyEmail(input: {
  to: string;
  name?: string | null;
  url: string;
}): EmailMessage {
  const who = greeting(input.name ?? undefined);
  const message = bilingual({
    pt: {
      subject: "Confirme seu e-mail",
      preheader: "O link vale por 24 horas e só pode ser usado uma vez.",
      title: "Confirme seu e-mail",
      body: [
        `${who ? `${who}, ` : ""}confirme este endereço para concluir a entrada no ${BRAND}.`,
        "O link vale por 24 horas e só pode ser usado uma vez.",
      ],
      action: "Confirmar e-mail",
      footer: ["Se você não pediu este convite, ignore este e-mail."],
    },
    en: {
      subject: "Confirm your email",
      preheader: "The link is valid for 24 hours and can be used only once.",
      title: "Confirm your email",
      body: [
        `${who ? `${who}, ` : ""}confirm this address to finish joining ${BRAND}.`,
        "The link is valid for 24 hours and can be used only once.",
      ],
      action: "Confirm email",
      footer: ["If you didn't ask for this invitation, ignore this email."],
    },
    url: input.url,
  });
  return { to: input.to, template: "verify-email", ...message };
}

/**
 * The six-digit proof a passwordless account confirms before a sensitive action.
 *
 * The code is in the body, not in a link: a link clicked from a mail app would prove the mailbox
 * but not that the person is the one acting. Ten minutes, one use, and the answer that issued it
 * never repeats it.
 */
export function securityCodeEmail(input: {
  to: string;
  name?: string | null;
  url: string;
  code: string;
  locale?: EmailLocale;
}): EmailMessage {
  const who = greeting(input.name ?? undefined);
  const message = bilingual({
    pt: {
      subject: `Seu código de segurança: ${input.code}`,
      preheader: "O código vale por 10 minutos e só pode ser usado uma vez.",
      title: "Confirme que é você",
      body: [
        `${who ? `${who}, ` : ""}use este código para confirmar a ação na sua conta ${BRAND}:`,
        input.code,
        "Ele vale por 10 minutos e só pode ser usado uma vez.",
      ],
      action: "Abrir o Turno",
      footer: [
        "Se não foi você, troque sua senha e avise o suporte; ninguém do Turno pede este código por telefone.",
      ],
    },
    en: {
      subject: `Your security code: ${input.code}`,
      preheader: "The code is valid for 10 minutes and can be used once.",
      title: "Confirm it's you",
      body: [
        `${who ? `${who}, ` : ""}use this code to confirm the action on your ${BRAND} account:`,
        input.code,
        "It is valid for 10 minutes and can be used once.",
      ],
      action: "Open Turno",
      footer: [
        "If this wasn't you, change your password and contact support; nobody at Turno asks for this code by phone.",
      ],
    },
    url: input.url,
    ...(input.locale ? { locale: input.locale } : {}),
  });
  return { to: input.to, template: "security-code", ...message };
}

/**
 * A note after the factor changes. It carries no secret and no action link; it exists so a change
 * the person did not make is noticed while there is still time to react.
 */
export function securityNoticeEmail(input: {
  to: string;
  name?: string | null;
  url: string;
  event: "enabled" | "disabled" | "recovery_regenerated" | "account_locked";
  locale?: EmailLocale;
}): EmailMessage {
  const who = greeting(input.name ?? undefined);
  const copy = {
    enabled: {
      pt: {
        subject: "Verificação em duas etapas ativada",
        preheader: "A partir de agora, ações sensíveis pedem um código.",
        title: "Duas etapas ativadas",
        body: [
          `${who ? `${who}, ` : ""}a verificação em duas etapas foi ativada na sua conta ${BRAND}.`,
          "Ações sensíveis passam a pedir um código do seu app autenticador.",
        ],
        action: "Abrir o Turno",
        footer: [
          "Se não foi você, desligue o acesso remoto e avise o suporte.",
        ],
      },
      en: {
        subject: "Two-step verification enabled",
        preheader: "Sensitive actions now ask for a code.",
        title: "Two-step verification is on",
        body: [
          `${who ? `${who}, ` : ""}two-step verification was enabled on your ${BRAND} account.`,
          "Sensitive actions now ask for a code from your authenticator app.",
        ],
        action: "Open Turno",
        footer: [
          "If this wasn't you, turn remote access off and contact support.",
        ],
      },
    },
    disabled: {
      pt: {
        subject: "Verificação em duas etapas desativada",
        preheader: "O acesso remoto foi desligado junto.",
        title: "Duas etapas desativadas",
        body: [
          `${who ? `${who}, ` : ""}a verificação em duas etapas foi desativada na sua conta ${BRAND}.`,
          "O acesso remoto exige duas etapas, então ele também foi desligado.",
        ],
        action: "Abrir o Turno",
        footer: ["Se não foi você, avise o suporte agora."],
      },
      en: {
        subject: "Two-step verification disabled",
        preheader: "Remote access was turned off with it.",
        title: "Two-step verification is off",
        body: [
          `${who ? `${who}, ` : ""}two-step verification was disabled on your ${BRAND} account.`,
          "Remote access requires two-step verification, so it was turned off too.",
        ],
        action: "Open Turno",
        footer: ["If this wasn't you, contact support now."],
      },
    },
    recovery_regenerated: {
      pt: {
        subject: "Novos códigos de recuperação",
        preheader: "Os códigos antigos deixaram de funcionar.",
        title: "Novos códigos de recuperação",
        body: [
          `${who ? `${who}, ` : ""}os códigos de recuperação da sua conta ${BRAND} foram trocados.`,
          "Os códigos antigos deixaram de funcionar; guarde os novos fora do computador.",
        ],
        action: "Abrir o Turno",
        footer: ["Se não foi você, avise o suporte agora."],
      },
      en: {
        subject: "New recovery codes",
        preheader: "The old codes no longer work.",
        title: "New recovery codes",
        body: [
          `${who ? `${who}, ` : ""}the recovery codes for your ${BRAND} account were replaced.`,
          "The old codes no longer work; keep the new ones off the computer.",
        ],
        action: "Open Turno",
        footer: ["If this wasn't you, contact support now."],
      },
    },
    account_locked: {
      pt: {
        subject: "Pausa temporária nas tentativas de segundo fator",
        preheader: "Várias tentativas incorretas de código foram detectadas.",
        title: "Segundo fator em pausa temporária",
        body: [
          `${who ? `${who}, ` : ""}detectamos várias tentativas seguidas de código de segundo fator na sua conta ${BRAND}.`,
          "Novas tentativas ficam em pausa temporária e liberam sozinhas após o intervalo de segurança.",
        ],
        action: "Abrir o Turno",
        footer: ["Se não foi você, troque sua senha imediatamente."],
      },
      en: {
        subject: "Temporary pause on two-factor verification attempts",
        preheader: "Repeated wrong verification codes were detected.",
        title: "Two-factor verification temporarily paused",
        body: [
          `${who ? `${who}, ` : ""}we detected repeated wrong two-factor codes on your ${BRAND} account.`,
          "New attempts are temporarily paused and will unlock automatically after the cooldown.",
        ],
        action: "Open Turno",
        footer: ["If this wasn't you, change your password right away."],
      },
    },
  }[input.event];
  const message = bilingual({
    pt: copy.pt,
    en: copy.en,
    url: input.url,
    ...(input.locale ? { locale: input.locale } : {}),
  });
  return { to: input.to, template: "security-notice", ...message };
}

/**
 * The invitation, in one of two voices.
 *
 * THE BETA ONE is for somebody who joined the waitlist and whose spot opened: "It's your turn", the
 * three first steps, the 7-day small print. It goes whenever nobody in particular is inviting, and
 * whenever the waitlist approval says so (`waitlist`): that approval is made by an administrator
 * and so carries their address as `invitedBy`, but to the person reading it nobody invited them,
 * their name came up.
 * THE TEAM ONE ("Ada invited you") is a colleague inviting a colleague, and keeps its meaning.
 */
export function invitationEmail(input: {
  to: string;
  name?: string | null;
  url: string;
  invitedBy?: string | null;
  waitlist?: boolean;
  locale?: EmailLocale;
}): EmailMessage {
  const who = greeting(input.name ?? undefined);
  const by = input.invitedBy?.trim();
  const message =
    by && !input.waitlist
      ? bilingual({
          pt: {
            subject: "Convite para o Turno",
            preheader: `${by} convidou você para trabalhar no ${BRAND}.`,
            title: "Você foi convidado para o Turno",
            body: [
              `${who ? `${who}, ` : ""}${by} convidou você para trabalhar no ${BRAND}.`,
              "Defina sua senha pelo link abaixo. Ele vale por 7 dias e só pode ser usado uma vez.",
            ],
            action: "Aceitar convite",
            footer: ["Se você não esperava este convite, ignore este e-mail."],
          },
          en: {
            subject: "Invitation to Turno",
            preheader: `${by} invited you to work in ${BRAND}.`,
            title: "You've been invited to Turno",
            body: [
              `${who ? `${who}, ` : ""}${by} invited you to work in ${BRAND}.`,
              "Set your password with the link below. It is valid for 7 days and can be used only once.",
            ],
            action: "Accept invitation",
            footer: [
              "If you weren't expecting this invitation, ignore this email.",
            ],
          },
          url: input.url,
          locale: input.locale,
        })
      : bilingual({
          pt: {
            subject: "Sua vaga no Turno abriu",
            preheader:
              "Crie a sua conta e monte a sua equipe de agentes, com a conta de IA que você já paga.",
            title: "Chegou a sua vez.",
            body: [
              `${who ? `${who}, v` : "V"}ocê estava na lista de espera da beta do Turno, e a sua vaga abriu. Crie a sua conta e monte a sua equipe de agentes, com a conta de IA que você já paga.`,
              "A beta começa no computador: abra este convite no seu Mac ou Windows, ou crie a conta no celular e leve o link para lá.",
            ],
            action: "Criar minha conta",
            stepsTitle: "Três passos",
            steps: [
              { title: "Crie a conta", text: "Com e-mail ou Google." },
              {
                title: "Conecte a sua conta de IA",
                text: "Claude, ChatGPT, Gemini ou uma chave.",
              },
              {
                title: "Dê a primeira tarefa ao seu agente",
                text: "Ele trabalha; o que importa passa por você.",
              },
            ],
            footer: [
              "O link vale por 7 dias, é de uso único e só funciona para este e-mail. Se você não esperava, ignore esta mensagem.",
            ],
          },
          en: {
            subject: "Your Turno spot is open",
            preheader:
              "Create your account and build your team of agents, with the AI plan you already pay for.",
            title: "It's your turn.",
            body: [
              `${who ? `${who}, y` : "Y"}ou were on the Turno beta waitlist, and your spot is open. Create your account and build your team of agents, with the AI plan you already pay for.`,
              "The beta starts on your computer: open this invitation on your Mac or Windows, or create your account on your phone and take the link there.",
            ],
            action: "Create my account",
            stepsTitle: "Three steps",
            steps: [
              { title: "Create your account", text: "With email or Google." },
              {
                title: "Connect your AI account",
                text: "Claude, ChatGPT, Gemini or a key.",
              },
              {
                title: "Give your agent its first task",
                text: "It does the work; what matters goes through you.",
              },
            ],
            footer: [
              "The link is valid for 7 days, works once, and only for this email. If you weren't expecting it, ignore this message.",
            ],
          },
          url: input.url,
          locale: input.locale,
        });
  return { to: input.to, template: "invitation", ...message };
}

export function waitlistReceivedEmail(input: {
  to: string;
  kind: "beta" | "trial";
  locale?: EmailLocale;
  name?: string | null;
  company?: string | null;
  routine?: string | null;
}): EmailMessage {
  const who = greeting(input.name ?? undefined);
  const locale = input.locale ?? "pt-BR";
  if (input.kind === "trial") {
    const details: DetailRow[] = [
      ...(input.company
        ? [
            {
              label: locale === "en" ? "Company" : "Empresa",
              value: input.company,
            },
          ]
        : []),
      ...(input.routine
        ? [
            {
              label: locale === "en" ? "Routine" : "Rotina escolhida",
              value: input.routine,
            },
          ]
        : []),
    ];
    const message = bilingual({
      pt: {
        subject: "Recebemos seu pedido da tarde de prova no Turno",
        preheader:
          "Respondemos em horário comercial com uma proposta de data para testar sua rotina.",
        title: "Pedido recebido.",
        body: [
          `${who ? `${who}, r` : "R"}ecebemos o seu pedido para a tarde de prova do ${BRAND}.`,
          "Vamos analisar a rotina que você escolheu e responder em horário comercial com opções de horário.",
        ],
        details,
        action: "Ver o Turno para empresas",
        footer: [
          "Se quiser acrescentar algum detalhe, basta responder a este e-mail ou escrever para suporte@turnoagents.com.",
        ],
      },
      en: {
        subject: "We received your Turno trial afternoon request",
        preheader:
          "We'll reply during business hours with proposed times to test your routine.",
        title: "Request received.",
        body: [
          `${who ? `${who}, w` : "W"}e received your request for a ${BRAND} trial afternoon.`,
          "We'll review the routine you picked and get back to you during business hours with a few time options.",
        ],
        details,
        action: "See Turno for business",
        footer: [
          "If you want to add any details, reply to this email or write to suporte@turnoagents.com.",
        ],
      },
      url:
        locale === "en"
          ? `${SITE_URL}/en/empresas.html`
          : `${SITE_URL}/empresas.html`,
      locale,
    });
    return { to: input.to, template: "waitlist-received", ...message };
  }

  const message = bilingual({
    pt: {
      subject: "Você está na lista da beta do Turno",
      preheader:
        "Estamos liberando convites em ondas. Quando a sua vaga abrir, o link chega aqui.",
      title: "Você está na lista.",
      body: [
        `Recebemos o seu cadastro para a beta fechada do ${BRAND}.`,
        "Estamos liberando os convites em ondas para acompanhar cada instalação de perto. Assim que a sua vaga abrir, o link de entrada chega neste mesmo e-mail.",
      ],
      action: "Conhecer o Turno",
      footer: [
        "Se você não fez este cadastro, pode ignorar esta mensagem com tranquilidade.",
      ],
    },
    en: {
      subject: "You're on the Turno beta waitlist",
      preheader:
        "We're opening spots in waves. When yours opens, your invite arrives right here.",
      title: "You're on the list.",
      body: [
        `We received your signup for the ${BRAND} private beta.`,
        "We're sending invites in waves so we can follow each setup closely. As soon as your spot opens, your invite link will arrive at this email.",
      ],
      action: "Explore Turno",
      footer: [
        "If you didn't sign up for this waitlist, you can safely ignore this message.",
      ],
    },
    url: locale === "en" ? `${SITE_URL}/en/` : SITE_URL,
    locale,
  });
  return { to: input.to, template: "waitlist-received", ...message };
}

export function waitlistAlertEmail(input: {
  to: string;
  origin: string;
  adminUrl: string;
  email?: string | null;
  company?: string | null;
  name?: string | null;
  contact?: string | null;
  size?: string | null;
  routine?: string | null;
  whereRuns?: string | null;
  locale?: string | null;
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  utmContent?: string | null;
}): EmailMessage {
  const isTrial = input.origin === "empresas-tarde-de-prova";
  const label = isTrial
    ? "Tarde de prova (Empresas)"
    : input.origin === "empresas-ia-inclusa"
      ? "Empresas — IA inclusa"
      : "Lista de espera da beta";

  const whoSummary = isTrial
    ? [input.company, input.name].filter(Boolean).join(" · ") ||
      input.contact ||
      "novo contato"
    : input.email || "novo e-mail";

  const utms = [
    input.utmSource ? `source=${input.utmSource}` : null,
    input.utmMedium ? `medium=${input.utmMedium}` : null,
    input.utmCampaign ? `campaign=${input.utmCampaign}` : null,
    input.utmContent ? `content=${input.utmContent}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const details: DetailRow[] = [
    { label: "Origem", value: `${label} (${input.origin})` },
    ...(input.company ? [{ label: "Empresa", value: input.company }] : []),
    ...(input.name ? [{ label: "Nome", value: input.name }] : []),
    ...(input.contact
      ? [{ label: "WhatsApp ou e-mail", value: input.contact }]
      : []),
    ...(input.email ? [{ label: "E-mail", value: input.email }] : []),
    ...(input.size ? [{ label: "Pessoas na empresa", value: input.size }] : []),
    ...(input.routine
      ? [{ label: "Rotina para testar", value: input.routine }]
      : []),
    ...(input.whereRuns
      ? [{ label: "Onde vai rodar", value: input.whereRuns }]
      : []),
    ...(input.locale ? [{ label: "Idioma", value: input.locale }] : []),
    ...(utms ? [{ label: "Campanha (UTM)", value: utms }] : []),
  ];

  const subject = isTrial
    ? `[Turno Empresas] Tarde de prova: ${whoSummary}`
    : `[Turno Beta] Novo cadastro: ${whoSummary}`;

  const message = bilingual({
    pt: {
      subject,
      preheader: `${label} — ${whoSummary}`,
      title: isTrial
        ? "Novo pedido de tarde de prova."
        : "Novo cadastro na beta.",
      body: [
        isTrial
          ? "Uma empresa preencheu o formulário de tarde de prova no site do Turno:"
          : "Alguém se inscreveu na lista de espera pelo site do Turno:",
      ],
      details,
      action: "Abrir lista no painel",
      footer: [
        "Aviso automático enviado pelo servidor do Turno assim que o cadastro foi salvo no banco.",
      ],
    },
    en: {
      subject,
      preheader: `${label} — ${whoSummary}`,
      title: isTrial ? "New trial afternoon request." : "New beta signup.",
      body: [
        isTrial
          ? "A company submitted the trial afternoon form on the Turno website:"
          : "Someone joined the waitlist on the Turno website:",
      ],
      details,
      action: "Open waitlist in admin",
      footer: [
        "Automatic alert sent by the Turno server right after the entry was saved.",
      ],
    },
    url: input.adminUrl,
    locale: "pt-BR",
  });
  return { to: input.to, template: "waitlist-alert", ...message };
}

export function renderEmail(
  template: EmailTemplate,
  input: {
    to: string;
    name?: string | null;
    url: string;
    invitedBy?: string | null;
    waitlist?: boolean;
    locale?: EmailLocale;
    code?: string;
    event?: "enabled" | "disabled" | "recovery_regenerated" | "account_locked";
  },
): EmailMessage {
  switch (template) {
    case "reset-password":
      return resetPasswordEmail(input);
    case "verify-email":
      return verifyEmail(input);
    case "invitation":
      return invitationEmail(input);
    case "security-code":
      return securityCodeEmail({
        ...input,
        code: input.code ?? "",
      });
    case "security-notice":
      return securityNoticeEmail({
        ...input,
        event: input.event ?? "enabled",
      });
    case "waitlist-received":
      return waitlistReceivedEmail({
        to: input.to,
        kind: "beta",
        ...(input.locale ? { locale: input.locale } : {}),
        ...(input.name ? { name: input.name } : {}),
      });
    case "waitlist-alert":
      return waitlistAlertEmail({
        to: input.to,
        origin: "site-beta",
        adminUrl: input.url,
        email: input.to,
      });
  }
}
