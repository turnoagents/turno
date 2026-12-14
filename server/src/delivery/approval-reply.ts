import { offersStandingRule } from "@openbot/shared/standing-rule";
import { approvalPhrase } from "@openbot/shared/tool-name";
import type { ApprovalDecision } from "../approvals/types";
import type { DeliveryBinding } from "./types";

/**
 * An approval decided by a message in the chat it was sent to.
 *
 * WHAT THIS IS FOR. An approval reached the person's own WhatsApp or Telegram as an English
 * sentence ending "Open the Bot's page in Turno to review it": the notice said nothing about what
 * would be done, and the only way to answer was to leave the chat. The Slack card could already
 * decide; this gives the same three answers to the two transports a person carries, in their own
 * language, and keeps the rules the card already follows (#123).
 *
 * THE RULES ARE THE SERVER'S. Only the owner of the binding the message arrived on decides: the
 * router finds that binding from the sender, and a customer's binding (`audience: "external"`) is
 * refused before anything is read, because the owner's approvals must never be answerable from a
 * customer's chat. A request already decided, or past its deadline, says so and decides nothing.
 */

/** What the notice says and what the person may answer. */
export type ApprovalReplyOptions = { always: boolean };

/** The languages a notice is written in: the deployment's own, and English. */
export type ApprovalReplyLocale = "pt-BR" | "en";

/** The parts of the approval store this path reads and writes. */
export type ChatApprovalDeps = {
  store: {
    /**
     * The requests open in this conversation, oldest first.
     *
     * The notice names no id — a person reads "1" and sends it — so the answer is matched to the one
     * request this conversation is waiting on. Absent when the delivery store cannot answer it, and
     * then no reply decides anything.
     */
    openApprovals?: (scope: {
      ownerUserId: string;
      threadId: string;
      botId: string;
    }) => Promise<string[]>;
  };
  approvals: {
    store: {
      get: (ownerUserId: string, id: string) => Promise<ApprovalRecord>;
    };
    /**
     * Applies a decision (#123, #125).
     *
     * `decider` is who is answering, and the service refuses a person approving their own request
     * with it — four eyes, on every channel. Absent only where the caller has no authenticated
     * person at all.
     */
    decide: (
      ownerUserId: string,
      approvalId: string,
      decision: ApprovalDecision,
      decider?: { id: string; role: "admin" | "user" },
    ) => Promise<unknown>;
  };
  /** The Bot's name, as the person knows it: read for its owner, never for anybody else. */
  botName: (ownerUserId: string, botId: string) => Promise<string | null>;
  /**
   * Who is writing in this chat, with their role: the binding's owner, read from the deployment.
   *
   * A reply is the owner speaking in their own chat, so the requester's own request is refused
   * unless they administer the deployment — the same rule the app's card follows.
   */
  decider?: (ownerUserId: string) => Promise<{
    id: string;
    role: "admin" | "user";
  }>;
  /** One short answer, back into the same conversation. */
  offerReply: (input: {
    binding: DeliveryBinding;
    text: string;
    dedupeKey: string;
  }) => Promise<unknown>;
  now?: () => number;
  /** The deployment's language: the person's own is stored in their browser, not here. */
  locale?: ApprovalReplyLocale;
};

/** The record, as much of it as this path needs. */
export type ApprovalRecord = {
  id: string;
  status: string;
  /**
   * When the request stops being answerable, when the store keeps one.
   *
   * The approval table has no deadline column: a request waits until it is decided or the run it
   * belongs to is gone. A deployment that does keep one (a task's own window, say) passes it here,
   * and the answer then refuses a request past it. Absent reads as no deadline.
   */
  expiresAt?: string | null;
  action: {
    botId: string;
    threadId: string;
    toolRef: string;
    scope: string;
    target?: unknown;
    account?: string;
    args?: unknown;
    createdAt?: string;
  };
};

/** Which decision an answer names, or none when the text is not an answer. */
function decisionOf(text: string, options: ApprovalReplyOptions) {
  /*
   * The three answers, read the ways a phone types them: "1", "/1" (the notice speaks in commands)
   * and "1." (the full stop a numeric keyboard offers). Anything else is an ordinary message.
   */
  const answer = text
    .trim()
    .replace(/^\/+/, "")
    .replace(/[.)]+$/, "");
  if (answer === "1") return "allow_once" as const;
  if (answer === "2") return "deny" as const;
  if (answer === "3" && options.always) return "allow_always" as const;
  return null;
}

/** "Enviar e-mail on Gmail" and the like, as the approval card words it. */
function actionLine(
  action: ApprovalRecord["action"],
  locale: ApprovalReplyLocale,
) {
  const phrase = approvalPhrase(action);
  if (locale !== "pt-BR") return phrase;
  return translatePhrase(phrase);
}

/**
 * The action's own phrase, in Portuguese where the catalogue knows the words.
 *
 * `approvalPhrase` is shared with the app's cards and the activity trail, and its words are English.
 * This maps the ones a chat notice shows — the verb and the connector — and leaves anything it does
 * not know exactly as it came, which is better than a half-sentence in the wrong language.
 */
export function translatePhrase(phrase: string): string {
  const VERBS: Record<string, string> = {
    "send email": "Enviar e-mail",
    "send an email": "Enviar e-mail",
    "read email": "Ler e-mail",
    "create event": "Criar evento",
    "update event": "Atualizar evento",
    "delete event": "Apagar evento",
    "create document": "Criar documento",
    "update document": "Atualizar documento",
    "create row": "Criar linha",
    "update row": "Atualizar linha",
    "write file": "Escrever arquivo",
    "read file": "Ler arquivo",
    "list files": "Listar arquivos",
    "run command": "Rodar comando",
    click: "Clicar",
    type: "Digitar",
    "fill in": "Preencher",
    "run a routine": "Rodar uma rotina",
    "create routine": "Criar rotina",
  };
  const CONNECTORS: Record<string, string> = {
    gmail: "Gmail",
    "google-drive": "Google Drive",
    "google-calendar": "Google Agenda",
    slack: "Slack",
    notion: "Notion",
    github: "GitHub",
    linear: "Linear",
    sheets: "Planilhas",
  };
  const [head, ...rest] = phrase.split(" on ");
  const verb = head ? (VERBS[head.toLowerCase()] ?? head) : phrase;
  if (rest.length === 0) return verb;
  const named = rest.join(" on ");
  // The catalogue knows the app in its own casing ("Gmail"); the map is keyed in lower case.
  const place =
    CONNECTORS[named.toLowerCase()] ??
    CONNECTORS[named] ??
    named.charAt(0).toUpperCase() + named.slice(1);
  return `${verb} no ${place}`;
}

/** A sentence's first letter lowered, and nothing else: "Enviar e-mail no Gmail" → "enviar…". */
function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

/**
 * The notice a person receives when their Bot needs an approval.
 *
 * The card's lines, not a bare sentence: what will be done, who is asking, and when it arrived —
 * and then the answers, numbered, in the same message, so the reply needs no other screen.
 */
export function approvalReply(input: {
  botName: string;
  action: ApprovalRecord["action"];
  locale: ApprovalReplyLocale;
  options: ApprovalReplyOptions;
}): string {
  const { botName, action, locale, options } = input;
  const at = action.createdAt ? new Date(action.createdAt) : null;
  const when =
    at && !Number.isNaN(at.getTime())
      ? at.toLocaleString(locale === "pt-BR" ? "pt-BR" : "en", {
          dateStyle: "short",
          timeStyle: "short",
        })
      : null;

  if (locale !== "pt-BR") {
    const trimmedBot = botName.trim();
    const lines = [
      `${botName} wants to ${actionLine(action, locale)}.`,
      `When: ${when ?? "just now"}`,
      "",
      "Answer here:",
      '"1" Allow once',
      '"2" Deny',
    ];
    if (options.always)
      lines.push(
        trimmedBot
          ? `"3" Always allow for ${trimmedBot}, in any conversation`
          : '"3" Always allow for this agent, in any conversation',
      );
    return lines.join("\n");
  }

  const trimmedBot = botName.trim();
  const lines = [
    // Only the verb loses its capital: lower-casing the whole line also flattened "Gmail".
    `${botName} quer ${lowerFirst(actionLine(action, locale))}.`,
    `Responsável: ${botName}`,
    `Quando: ${when ?? "agora"}`,
    "",
    "Responda por aqui:",
    '"1" Permitir uma vez',
    '"2" Negar',
  ];
  if (options.always)
    lines.push(
      trimmedBot
        ? `"3" Sempre permitir para ${trimmedBot}, em qualquer conversa`
        : '"3" Sempre permitir para este agente, em qualquer conversa',
    );
  return lines.join("\n");
}

/**
 * The answer, applied.
 *
 * `handled: false` means the text was not an answer — an ordinary message, in which case the router
 * carries on and the Bot sees it as it always would. A message that IS an answer but cannot decide
 * (already decided, past its deadline, the wrong owner) is `handled: true` with a short sentence:
 * the person gets told, and the Bot is not asked about a decision that was never made.
 */
export async function decideByReply(
  deps: ChatApprovalDeps,
  input: { binding: DeliveryBinding; text: string; externalId: string },
): Promise<{ handled: boolean }> {
  const locale = deps.locale ?? "pt-BR";
  const now = deps.now ?? Date.now;
  const { binding } = input;

  /*
   * A CUSTOMER'S CHAT NEVER CARRIES THE OWNER'S APPROVALS. The router only offers "owner" bindings
   * these notices, and this refuses the other kind again on the way back: a customer who typed "1"
   * is answering their own Bot, not deciding what the owner's Bot may do with the owner's accounts.
   */
  if ((binding.audience ?? "owner") !== "owner") return { handled: false };

  /*
   * ONLY AN ANSWER IS AN ANSWER (Atlas review, #123). Anything that is not one of the notice's own
   * answers goes on to the Bot untouched, decided before the open requests are even looked up:
   * otherwise, with two requests open, every message the owner sent ("bom dia" included) was
   * swallowed by the "more than one" notice.
   */
  if (!decisionOf(input.text, { always: true })) return { handled: false };

  /*
   * WHICH APPROVAL IS BEING ANSWERED. The notice names none of it in the text — a person reads "1"
   * and presses send — so the request is the one open in this conversation, read from the Bot page's
   * own list. More than one open is ambiguous, and the answer says so instead of guessing.
   */
  const open = await deps.store.openApprovals?.({
    ownerUserId: binding.ownerUserId,
    threadId: binding.threadId,
    botId: binding.agentId,
  });
  if (!open) return { handled: false };
  if (open.length === 0) return { handled: false };
  if (open.length > 1) {
    await deps.offerReply({
      binding,
      text:
        locale === "pt-BR"
          ? "Há mais de um pedido aberto nesta conversa. Decida pelo cartão no Turno."
          : "There is more than one request open in this conversation. Decide on the card in Turno.",
      dedupeKey: `approval-reply:many:${input.externalId}`,
    });
    return { handled: true };
  }

  const approvalId = open[0] as string;
  let record: ApprovalRecord;
  try {
    record = await deps.approvals.store.get(binding.ownerUserId, approvalId);
  } catch {
    return { handled: false };
  }
  if (record.action.threadId !== binding.threadId) return { handled: false };

  /*
   * Whether a standing answer is offered is the same question the app's card asks, read from the
   * same declaration: what the notice may offer is what the server would accept.
   */
  const options = {
    always: offersStandingRule(
      record.action as unknown as Parameters<typeof offersStandingRule>[0],
    ),
  };
  const decision = decisionOf(input.text, options);
  if (!decision) return { handled: false };

  const say = async (text: string, key: string) => {
    await deps.offerReply({
      binding,
      text,
      dedupeKey: `approval-reply:${approvalId}:${key}`,
    });
    return { handled: true };
  };

  if (record.status !== "pending")
    return say(
      locale === "pt-BR"
        ? "Esse pedido já foi decidido. Veja o resultado no Turno."
        : "That request was already decided. Check its result in Turno.",
      "decided",
    );

  const expiresAt = record.expiresAt ? Date.parse(record.expiresAt) : null;
  if (expiresAt !== null && !Number.isNaN(expiresAt) && expiresAt <= now())
    return say(
      locale === "pt-BR"
        ? "Esse pedido venceu. O Bot vai perguntar de novo quando precisar."
        : "That request ran out of time. Your Bot will ask again when it needs to.",
      "expired",
    );

  const decider = await deps.decider?.(binding.ownerUserId).catch(() => null);
  try {
    await deps.approvals.decide(
      binding.ownerUserId,
      approvalId,
      decision,
      decider ?? undefined,
    );
  } catch (error) {
    /*
     * FOUR EYES, SAID IN THE CHAT. The service refuses a person's own request; the notice says so
     * in the person's language rather than "the command failed", which would read like an outage.
     */
    if (
      error instanceof Error &&
      /somebody else has to approve|outra pessoa/i.test(error.message)
    )
      return say(
        locale === "pt-BR"
          ? "Você pediu essa ação, então outra pessoa precisa aprovar. Peça a um admin no Turno."
          : "You asked for this action, so somebody else has to approve it. Ask an admin in Turno.",
        "self",
      );
    throw error;
  }
  const resolvedName = (
    await deps.botName(binding.ownerUserId, record.action.botId)
  )?.trim();
  const name = resolvedName || (locale === "pt-BR" ? "O Bot" : "Your Bot");
  if (decision === "deny")
    return say(
      locale === "pt-BR"
        ? `Negado. ${name} não vai ${lowerFirst(actionLine(record.action, locale))}.`
        : `Denied. ${name} won't ${approvalPhrase(record.action)}.`,
      "deny",
    );
  return say(
    decision === "allow_always"
      ? locale === "pt-BR"
        ? `${resolvedName ? `Sempre permitido para ${resolvedName}, em qualquer conversa` : "Sempre permitido para este agente, em qualquer conversa"}. ${name} continua e manda o resultado aqui.`
        : `${resolvedName ? `Always allowed for ${resolvedName}, in any conversation` : "Always allowed for this agent, in any conversation"}. ${name} is continuing and will send its result here.`
      : locale === "pt-BR"
        ? `Permitido uma vez. ${name} continua e manda o resultado aqui.`
        : `Allowed once. ${name} is continuing and will send its result here.`,
    decision,
  );
}
