/**
 * The page where a person allows an app to use their account. It is the one page the authorization
 * server renders, so it carries its own two languages, its own styles and its own icons: the
 * response's CSP allows no script, no image and no font from anywhere, so everything here is inline
 * (SVG in the markup, a system font stack).
 *
 * The permissions are shown as a few plain groups. The raw scopes stay in a closed detail, for the
 * person who wants to read them.
 */

export type ConsentLocale = "pt-BR" | "en";

export type ConsentAccount = { name: string | null; email: string };

type GroupId =
  | "conversations"
  | "agents"
  | "computers"
  | "account"
  | "security"
  | "other";

const GROUP_ORDER: GroupId[] = [
  "conversations",
  "agents",
  "computers",
  "account",
  "security",
  "other",
];

/** Which group each resource belongs to, by the part of the scope before the colon. */
const RESOURCE_GROUP: Record<string, GroupId> = {
  conversations: "conversations",
  tasks: "conversations",
  reactions: "conversations",
  goals: "conversations",
  routines: "conversations",
  "check-ins": "conversations",
  memories: "conversations",
  learning: "conversations",
  bots: "agents",
  "team-bots": "agents",
  "bot-agents": "agents",
  "bot-grants": "agents",
  skills: "agents",
  components: "agents",
  capabilities: "agents",
  apps: "agents",
  "app-access-requests": "agents",
  connections: "agents",
  "model-catalogue": "agents",
  "model-choices": "agents",
  "model-usage": "agents",
  computers: "computers",
  "computer-actions": "computers",
  devices: "computers",
  "host-access": "computers",
  recorder: "computers",
  "shared-use": "computers",
  people: "account",
  organizations: "account",
  "identity-providers": "account",
  "linked-accounts": "account",
  settings: "account",
  "notification-settings": "account",
  destinations: "account",
  deliveries: "account",
  "setup-checklist": "account",
  offline_access: "account",
  approvals: "security",
  "approval-rules": "security",
  boundaries: "security",
  "network-policies": "security",
  credentials: "security",
  "saved-logins": "security",
  "sign-in-requests": "security",
  "audit-events": "security",
};

export function groupOf(scope: string): GroupId {
  return RESOURCE_GROUP[scope.split(":")[0] ?? ""] ?? "other";
}

/** Tabler-style line icons, 24×24, drawn with the text colour. */
const ICONS: Record<GroupId, string> = {
  conversations:
    '<path d="M8 9h8M8 13h6"/><path d="M18 4a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-5l-5 3v-3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3z"/>',
  agents:
    '<rect x="4" y="9" width="16" height="10" rx="2"/><path d="M12 9V5"/><circle cx="12" cy="4" r="1"/><path d="M9.5 14v.01M14.5 14v.01"/>',
  computers:
    '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M7 20h10M9 16v4M15 16v4"/>',
  account:
    '<circle cx="9" cy="8" r="3.5"/><path d="M3 20v-1a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v1"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M21 20v-1a5 5 0 0 0-3.5-4.8"/>',
  security:
    '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/>',
  other: '<circle cx="12" cy="12" r="9"/><path d="M12 8v4M12 16v.01"/>',
};

/** The app's own icon (the one in About): inline, because the page may load nothing. */
const APP_ICON =
  '<svg class="app" viewBox="0 0 1024 1024" fill="none" role="img" aria-label="Turno"><defs><linearGradient id="ground" x1="512" y1="0" x2="512" y2="1024" gradientUnits="userSpaceOnUse"><stop stop-color="#3a4150"/><stop offset="0.55" stop-color="#272c39"/><stop offset="1" stop-color="#1d212c"/></linearGradient></defs><rect width="1024" height="1024" rx="228" fill="url(#ground)"/><circle cx="512" cy="512" r="378.2" stroke="#f2f5fb" stroke-width="44.6"/><circle cx="350.8" cy="394.2" r="54.6" fill="#a99cff"/><circle cx="512" cy="394.2" r="54.6" fill="#a99cff"/><path d="M350.8 555.4 H536.8 M443.8 524.4 V648.4 C443.8 735.2 487.2 747.6 561.6 747.6 C611.2 750.1 642.2 716.6 660.8 673.2" stroke="#f2f5fb" stroke-width="59.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

type Copy = {
  title: (client: string) => string;
  lead: (client: string) => string;
  signedInAs: string;
  notYou: string;
  switchAccount: string;
  once: string;
  details: (count: number) => string;
  allow: string;
  deny: string;
  readOnly: string;
  readWrite: string;
  groups: Record<GroupId, { name: string; text: string }>;
};

const COPY: Record<ConsentLocale, Copy> = {
  "pt-BR": {
    title: (client) => `Conectar o ${client} à sua conta`,
    lead: (client) => `O ${client} vai poder, em seu nome:`,
    signedInAs: "Você entrou como",
    notYou: "Não é você?",
    switchAccount: "Trocar de conta",
    once: "Você autoriza uma vez; depois disso, o app não pergunta de novo.",
    details: (count) =>
      count === 1
        ? "Ver a permissão técnica"
        : `Ver as ${count} permissões técnicas`,
    allow: "Permitir",
    deny: "Agora não",
    readOnly: "Só ver",
    readWrite: "Ver e alterar",
    groups: {
      conversations: {
        name: "Conversas e tarefas",
        text: "Ler e criar conversas, tarefas, rotinas e metas.",
      },
      agents: {
        name: "Agentes e habilidades",
        text: "Ver e configurar agentes, habilidades, apps e modelos.",
      },
      computers: {
        name: "Computadores",
        text: "Ver e controlar os computadores conectados à sua equipe.",
      },
      account: {
        name: "Pessoas e conta",
        text: "Ver e atualizar pessoas, organização, ajustes e avisos.",
      },
      security: {
        name: "Aprovações e segurança",
        text: "Ver e responder aprovações, regras, limites e credenciais.",
      },
      other: { name: "Outros recursos", text: "Outras partes da sua conta." },
    },
  },
  en: {
    title: (client) => `Connect ${client} to your account`,
    lead: (client) => `${client} will be able to, on your behalf:`,
    signedInAs: "Signed in as",
    notYou: "Not you?",
    switchAccount: "Switch account",
    once: "You allow it once; after that, the app does not ask again.",
    details: (count) =>
      `See the ${count} technical permission${count === 1 ? "" : "s"}`,
    allow: "Allow",
    deny: "Not now",
    readOnly: "View only",
    readWrite: "View and change",
    groups: {
      conversations: {
        name: "Conversations and tasks",
        text: "Read and create conversations, tasks, routines and goals.",
      },
      agents: {
        name: "Agents and skills",
        text: "View and set up agents, skills, apps and models.",
      },
      computers: {
        name: "Computers",
        text: "View and control the computers connected to your team.",
      },
      account: {
        name: "People and account",
        text: "View and update people, organization, settings and alerts.",
      },
      security: {
        name: "Approvals and security",
        text: "View and answer approvals, rules, limits and credentials.",
      },
      other: { name: "Other features", text: "Other parts of your account." },
    },
  },
};

export function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[character] ?? character,
  );
}

const STYLES = `
:root { color-scheme: light dark; --bg: #f6f5fb; --card: #fff; --line: #e6e3f0; --text: #17151f; --muted: #6a667a; --soft: #f1effa; --brand: #6d5ae6; --brand-text: #fff; --brand-hover: #5e4bd6; --chip: #ece9fb; --ring: rgba(109,90,230,.35); }
@media (prefers-color-scheme: dark) { :root { --bg: #100f17; --card: #1a1825; --line: #2b2839; --text: #f1f0f7; --muted: #a29fb5; --soft: #232033; --brand: #8b7cf6; --brand-text: #14121d; --brand-hover: #9d90f8; --chip: #2a2542; --ring: rgba(139,124,246,.45); } }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; background: var(--bg); color: var(--text); font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif; display: flex; flex-direction: column; align-items: center; padding: 40px 16px; }
.brand { font-size: 24px; font-weight: 600; letter-spacing: -0.04em; margin-bottom: 24px; }
.brand i { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--brand); margin-left: 2px; }
main { width: 100%; max-width: 520px; background: var(--card); border: 1px solid var(--line); border-radius: 20px; padding: 32px; box-shadow: 0 12px 40px rgba(24, 16, 64, .08); }
.app { width: 56px; height: 56px; display: block; border-radius: 14px; box-shadow: 0 4px 14px rgba(24, 16, 64, .2); }
h1 { margin: 20px 0 12px; font-size: 24px; line-height: 1.25; letter-spacing: -0.02em; }
.account { display: flex; align-items: center; gap: 12px; padding: 12px 14px; border-radius: 12px; background: var(--soft); }
.avatar { flex: none; width: 36px; height: 36px; border-radius: 50%; background: var(--chip); color: var(--brand); display: grid; place-items: center; font-weight: 600; }
.who { min-width: 0; flex: 1; line-height: 1.3; }
.who small { display: block; color: var(--muted); font-size: 12px; }
.who strong, .who span { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.who span { color: var(--muted); font-size: 13px; }
.switch { margin: 8px 0 0 4px; }
.link { all: unset; cursor: pointer; color: var(--brand); font-size: 13px; text-decoration: underline; text-underline-offset: 2px; }
.link:focus-visible, button:focus-visible, summary:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }
.lead { margin: 24px 0 8px; font-weight: 600; }
ul.groups { list-style: none; margin: 0; padding: 0; }
.groups li { display: flex; gap: 14px; padding: 12px 0; border-top: 1px solid var(--line); }
.groups li:first-child { border-top: 0; }
.icon { flex: none; width: 36px; height: 36px; border-radius: 10px; background: var(--chip); color: var(--brand); display: grid; place-items: center; }
.icon svg { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.groups b { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-weight: 600; }
.tag { font-size: 11px; font-weight: 500; color: var(--muted); border: 1px solid var(--line); border-radius: 999px; padding: 0 8px; }
.groups p { margin: 2px 0 0; color: var(--muted); font-size: 14px; }
.once { margin: 12px 0 0; color: var(--muted); font-size: 13px; }
details { margin-top: 16px; }
summary { cursor: pointer; color: var(--muted); font-size: 13px; }
details ul { margin: 10px 0 0; padding: 12px; max-height: 160px; overflow: auto; list-style: none; background: var(--soft); border-radius: 10px; display: flex; flex-wrap: wrap; gap: 6px; }
code { font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--muted); }
form.decide { display: flex; gap: 10px; margin-top: 24px; }
button.action { flex: 1; padding: 12px 16px; border-radius: 10px; border: 1px solid var(--line); background: transparent; color: var(--text); font: inherit; font-weight: 500; cursor: pointer; }
button.action[value="allow"] { flex: 1.4; background: var(--brand); border-color: var(--brand); color: var(--brand-text); }
button.action[value="allow"]:hover { background: var(--brand-hover); }
@media (max-width: 520px) { body { padding: 24px 12px; } main { padding: 24px 20px; border-radius: 16px; } form.decide { flex-direction: column-reverse; } }
`;

export function consentHtml(input: {
  requestId: string;
  client: string;
  scopes: string[];
  locale: ConsentLocale;
  account: ConsentAccount | null;
  /** Whether "Switch account" can be offered: the server can end the session. */
  canSwitch: boolean;
}): string {
  const copy = COPY[input.locale];
  const groups = GROUP_ORDER.map((id) => {
    const scopes = input.scopes.filter((scope) => groupOf(scope) === id);
    return { id, scopes };
  }).filter((group) => group.scopes.length > 0);
  const rows = groups
    .map(({ id, scopes }) => {
      const writes = scopes.some((scope) => scope.endsWith(":write"));
      const text = copy.groups[id];
      return `<li><span class="icon" aria-hidden="true"><svg viewBox="0 0 24 24">${ICONS[id]}</svg></span><div><b>${escapeHtml(text.name)}<span class="tag">${escapeHtml(writes ? copy.readWrite : copy.readOnly)}</span></b><p>${escapeHtml(text.text)}</p></div></li>`;
    })
    .join("");
  const raw = input.scopes
    .map((scope) => `<li><code>${escapeHtml(scope)}</code></li>`)
    .join("");
  const shown = input.account?.name?.trim() || input.account?.email || "";
  const initial = shown.slice(0, 1).toUpperCase();
  const switcher =
    input.account && input.canSwitch
      ? `<form class="switch" method="post" action="/api/auth/oauth2/switch"><input type="hidden" name="request" value="${escapeHtml(input.requestId)}"><button class="link" type="submit">${escapeHtml(copy.notYou)} ${escapeHtml(copy.switchAccount)}</button></form>`
      : "";
  const account = input.account
    ? `<div class="account"><span class="avatar" aria-hidden="true">${escapeHtml(initial)}</span><div class="who"><small>${escapeHtml(copy.signedInAs)}</small>${input.account.name?.trim() ? `<strong>${escapeHtml(input.account.name.trim())}</strong>` : ""}<span>${escapeHtml(input.account.email)}</span></div></div>${switcher}`
    : "";
  return `<!doctype html><html lang="${input.locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><title>${escapeHtml(copy.title(input.client))}</title><style>${STYLES}</style></head><body>
<div class="brand">turno<i></i></div>
<main>
${APP_ICON}
<h1>${escapeHtml(copy.title(input.client))}</h1>
${account}
<p class="lead">${escapeHtml(copy.lead(input.client))}</p>
<ul class="groups">${rows}</ul>
<p class="once">${escapeHtml(copy.once)}</p>
<details><summary>${escapeHtml(copy.details(input.scopes.length))}</summary><ul>${raw}</ul></details>
<form class="decide" method="post" action="/api/auth/oauth2/consent">
<input type="hidden" name="request" value="${escapeHtml(input.requestId)}">
<button class="action" type="submit" name="decision" value="deny">${escapeHtml(copy.deny)}</button>
<button class="action" type="submit" name="decision" value="allow">${escapeHtml(copy.allow)}</button>
</form>
</main></body></html>`;
}
