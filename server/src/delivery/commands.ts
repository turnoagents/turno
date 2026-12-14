import type { DeliveryBinding } from "./types";

/** One window of a plan's usage, as the Usage screen reads it from the provider. */
export type PlanQuotaWindow = {
  key: "session" | "week" | "week_model" | "month" | "other";
  /** How much is used, or null when the provider said nothing about this window. */
  usedPercent: number | null;
  resetAt: string | null;
  scope?: "account" | "model" | null;
};

/** One account's plan usage, as the Usage screen's rings read it. */
export type PlanQuotaEntry = {
  /** The account's own name, when the server gives one; the provider's otherwise. */
  label?: string;
  /** The product the account belongs to ("ChatGPT"), when the server names it. */
  vendor?: string;
  provider?: string;
  plan?: string | null;
  windows: PlanQuotaWindow[];
  unavailableReason?: string | null;
  /** The row this quota belongs to; carried by the usage route, unread by a command. */
  accountId?: string;
  fetchedAt?: string | null;
};

/**
 * A short command written in the person's own chat, answered by the server instead of the Bot.
 *
 * WHY THIS IS NOT A TURN. "/ajuda" is not a request for the Bot to think: it asks what this chat
 * can do. Sending it to a model costs a run, makes the answer differ each time, and — worse — lets
 * the model answer a command it cannot actually run. The server therefore reads the first word,
 * answers it, and never queues the text (`#125`).
 *
 * THE TABLE IS THE ONLY PLACE A COMMAND EXISTS. One row per command, and `/ajuda` is built from
 * those rows rather than from a second hand-written list, so a command cannot be available and
 * unlisted. Adding one is adding a row.
 *
 * WHO MAY COMMAND. Only the owner of the conversation. A customer of a company account
 * (`audience: "external"`) has their own chat with the Bot and must never be able to run a command
 * against the owner's account — `/aprovar` from a customer's number would be the worst of them. The
 * rule is applied before the table is even consulted, and again by the approval command itself.
 */

/** The languages a command's answer is written in: the deployment's, and English. */
export type CommandLocale = "pt-BR" | "en";

/**
 * Every sentence a command can say, in both languages.
 *
 * A command never builds a sentence in code: it names a key and passes values, so a missing
 * translation is a test failure rather than an English sentence in a Portuguese chat. The
 * placeholders are `{{name}}`-style and are filled by `say`.
 */
export const COMMAND_TEXT = {
  "help.title": {
    "pt-BR": "Comandos que eu entendo:",
    en: "Commands I understand:",
  },
  "help.hint": {
    "pt-BR": "Mande o comando sozinho, sem outra pergunta junto.",
    en: "Send the command on its own, with no other question along with it.",
  },
  "help.summary": {
    "pt-BR": "mostra esta lista.",
    en: "shows this list.",
  },
  "uso.summary": {
    "pt-BR": "mostra quanto resta dos seus planos.",
    en: "shows how much of your plans is left.",
  },
  unknown: {
    "pt-BR":
      "Não conheço o comando “{{name}}”. Mande /ajuda para ver os comandos.",
    en: "I don't know the command “{{name}}”. Send /ajuda to see the commands.",
  },
  "help.line": {
    "pt-BR": "/{{name}} — {{summary}}",
    en: "/{{name}} — {{summary}}",
  },
  failure: {
    "pt-BR": "Não consegui responder esse comando agora. Tente de novo.",
    en: "I couldn't answer that command now. Try again.",
  },
  "uso.line": {
    "pt-BR": "{{label}}: {{percent}}% livre",
    en: "{{label}}: {{percent}}% left",
  },
  "uso.line.reset": {
    "pt-BR": "{{label}}: {{percent}}% livre, volta em {{when}}",
    en: "{{label}}: {{percent}}% left, resets in {{when}}",
  },
  "uso.unavailable": {
    "pt-BR": "Não tenho os dados de uso agora. Veja em Uso no Turno.",
    en: "I don't have the usage data right now. See it under Usage in Turno.",
  },
  "uso.noWindows": {
    "pt-BR": "O provedor não informou os limites agora. Veja em Uso no Turno.",
    en: "The provider didn't report the limits now. See them under Usage in Turno.",
  },
  "uso.title": {
    "pt-BR": "Uso dos seus planos:",
    en: "Your plans' usage:",
  },
  "uso.window.session": { "pt-BR": "Sessão de 5 h", en: "5-hour session" },
  "uso.window.week": { "pt-BR": "Semana", en: "Week" },
  "uso.window.week_model": {
    "pt-BR": "Semana deste modelo",
    en: "This model's week",
  },
  "uso.window.month": { "pt-BR": "Mês", en: "Month" },
  "uso.window.other": { "pt-BR": "Outro", en: "Other" },
  "aprovar.summary": {
    "pt-BR": "aprova um pedido que está esperando você.",
    en: "approves a request waiting for you.",
  },
  "recusar.summary": {
    "pt-BR": "recusa um pedido que está esperando você.",
    en: "denies a request waiting for you.",
  },
  "aprovar.none": {
    "pt-BR": "Não há nenhum pedido esperando você nesta conversa.",
    en: "There is no request waiting for you in this conversation.",
  },
  "aprovar.list.title": {
    "pt-BR": "Há {{count}} pedidos esperando. Responda com o número:",
    en: "{{count}} requests are waiting. Answer with the number:",
  },
  "aprovar.list.one": {
    "pt-BR": "Há um pedido esperando. Responda /aprovar ou /recusar.",
    en: "One request is waiting. Answer /aprovar or /recusar.",
  },
  "aprovar.list.line": {
    "pt-BR": "{{number}}. {{summary}}",
    en: "{{number}}. {{summary}}",
  },
  "aprovar.list.hint": {
    "pt-BR": "Para decidir um deles: /aprovar 2 ou /recusar 2.",
    en: "To decide one of them: /aprovar 2 or /recusar 2.",
  },
  "aprovar.notNumber": {
    "pt-BR": "Esse número não está na lista. Responda de 1 a {{count}}.",
    en: "That number is not on the list. Answer from 1 to {{count}}.",
  },
  "aprovar.done": {
    "pt-BR": "{{name}}: {{summary}}. Aprovado uma vez.",
    en: "{{name}}: {{summary}}. Allowed once.",
  },
  "aprovar.denied": {
    "pt-BR": "{{name}}: {{summary}}. Recusado.",
    en: "{{name}}: {{summary}}. Denied.",
  },
  "aprovar.tooLate": {
    "pt-BR": "Esse pedido venceu. O Bot vai perguntar de novo quando precisar.",
    en: "That request ran out of time. Your Bot will ask again when it needs to.",
  },
  "aprovar.alreadyDecided": {
    "pt-BR": "Esse pedido já foi decidido. Veja o resultado no Turno.",
    en: "That request was already decided. Check its result in Turno.",
  },
  "aprovar.handOff": {
    "pt-BR":
      "Esse pedido é para você fazer, não para o Bot. Marque como feito no cartão do Turno.",
    en: "That request is yours to do, not the Bot's. Mark it done on the card in Turno.",
  },
  "aprovar.self": {
    "pt-BR":
      "Você pediu essa ação, então outra pessoa precisa aprovar. Peça a um admin no Turno.",
    en: "You asked for this action, so somebody else has to approve it. Ask an admin in Turno.",
  },
  "novo.summary": {
    "pt-BR": "começa uma conversa nova com este Bot.",
    en: "starts a new conversation with this Bot.",
  },
  "novo.done": {
    "pt-BR":
      "Conversa nova aberta. A anterior continua no Turno, em Conversas.",
    en: "New conversation opened. The previous one is still in Turno, under Conversations.",
  },
  "novo.unavailable": {
    "pt-BR": "Não consegui abrir uma conversa nova agora. Tente de novo.",
    en: "I couldn't open a new conversation now. Try again.",
  },
  "modelo.summary": {
    "pt-BR": "mostra os modelos e troca com /modelo 2.",
    en: "shows the models and switches with /modelo 2.",
  },
  "modelo.current": {
    "pt-BR": "Modelo desta conversa: {{model}}.",
    en: "This conversation's model: {{model}}.",
  },
  "modelo.default": {
    "pt-BR": "o padrão",
    en: "the default",
  },
  "modelo.list.title": {
    "pt-BR": "Modelos disponíveis. Para trocar: /modelo 2",
    en: "Available models. To switch: /modelo 2",
  },
  "modelo.list.line": {
    "pt-BR": "{{number}}. {{label}}{{current}}",
    en: "{{number}}. {{label}}{{current}}",
  },
  "modelo.list.current": {
    "pt-BR": " (em uso)",
    en: " (in use)",
  },
  "modelo.none": {
    "pt-BR": "Não há outros modelos para escolher. Fale com o admin.",
    en: "There are no other models to choose. Ask your admin.",
  },
  "modelo.notNumber": {
    "pt-BR": "Esse número não está na lista. Responda de 1 a {{count}}.",
    en: "That number is not on the list. Answer from 1 to {{count}}.",
  },
  "modelo.changed": {
    "pt-BR": "Pronto. Esta conversa agora usa {{model}}.",
    en: "Done. This conversation now uses {{model}}.",
  },
  "modelo.unavailable": {
    "pt-BR": "Não consegui ler os modelos agora. Tente de novo.",
    en: "I couldn't read the models now. Try again.",
  },
  "modelo.default.line": {
    "pt-BR": "1. {{model}} (o padrão)",
    en: "1. {{model}} (the default)",
  },
} as const satisfies Record<string, Record<CommandLocale, string>>;

export type CommandTextKey = keyof typeof COMMAND_TEXT;

/** Fills a key's placeholders, and leaves the rest of the sentence exactly as written. */
export function say(
  key: CommandTextKey,
  locale: CommandLocale,
  values: Record<string, string> = {},
): string {
  const template = COMMAND_TEXT[key][locale];
  return template.replace(/\{\{(\w+)\}\}/g, (whole, name: string) => {
    const value = values[name];
    return value ?? whole;
  });
}

/** What a command is told about the message it answers. */
export type CommandContext = {
  /** The conversation the message arrived in: who owns it, which Bot, which thread. */
  binding: DeliveryBinding;
  /** The words after the command's own name, split on whitespace: `["2"]` for `/aprovar 2`. */
  args: string[];
  /** The message as written, for a command that reads free text after its name. */
  text: string;
  /** The transport's own id for this message, for a reply that is never sent twice. */
  externalId: string;
  locale: CommandLocale;
};

/** One row of the table. */
export type CommandDefinition = {
  /** Without the slash, lower case: the word the person types. */
  name: string;
  /** One line for `/ajuda`, from the same catalogue as every other sentence. */
  summary: CommandTextKey;
  /** Answers the command. Any failure is caught by the router and named as such, never guessed. */
  run: (context: CommandContext) => Promise<string>;
};

/**
 * The dependencies a command may use.
 *
 * Everything is a function the server already owns: a command formats an answer, it does not
 * invent a second way to read approvals, quota or conversations. Each slice of `#125` adds the one
 * it needs.
 */
export type CommandDeps = {
  /** One short answer, back into the same conversation. */
  reply: (input: {
    binding: DeliveryBinding;
    text: string;
    dedupeKey: string;
  }) => Promise<unknown>;
  /**
   * Claims this message for the command, or says it was already handled (#125).
   *
   * A provider retries a webhook it did not hear back from, and a retried `/novo` would open a
   * second conversation: the reply is deduplicated, the side effect is not. This is the inbox's own
   * per-message dedupe (`source`, `realm`, `externalId`), recorded before the command runs. `null`
   * means another delivery of this same message already answered it, and this one must do nothing.
   *
   * Absent on a deployment that does not record delivery: the command then runs as it did before.
   */
  claim?: (input: {
    binding: DeliveryBinding;
    externalId: string;
    text: string;
    source: string;
  }) => Promise<string | null>;
  /**
   * Closes the claim's row once the command answered, so the conversation does not show a command
   * still running. `failed` is for a command that could not answer: the row says so rather than
   * claiming it was sent.
   */
  settle?: (id: string, state: "sent" | "failed") => Promise<unknown>;
  /** The deployment's language: the person's own is stored in their browser, not here. */
  locale?: CommandLocale;
  /**
   * The plan usage of the person's own accounts, as the Usage screen's rings read it (#125 slice 5).
   *
   * The same call the screen makes, so the chat answer and the ring cannot disagree. A deployment
   * with no accounts answers with an empty list, which `/uso` says plainly instead of showing 0%.
   */
  planQuota?: (ownerUserId: string) => Promise<PlanQuotaEntry[]>;
  /** How long until a window comes back, as the ring words it: "5 h 12 min". */
  untilReset?: (resetAtIso: string, nowMs: number) => string | null;
  now?: () => number;
  /**
   * The approval requests this conversation is waiting on, oldest first (#125 slice 2).
   *
   * The same list the Bot page's cards show, read from the same store: a request answered in chat
   * and one answered on a card must be the same row, decided the same way. Absent on a deployment
   * with no approval store, and then `/aprovar` says so rather than deciding nothing quietly.
   */
  approvals?: {
    /** Open requests in one conversation: the ids, oldest first. */
    open: (scope: {
      ownerUserId: string;
      threadId: string;
    }) => Promise<string[]>;
    /** One request, for its wording and its state before deciding. */
    get: (ownerUserId: string, id: string) => Promise<CommandApproval>;
    /** Applies a decision, with the same rules the card's route follows. */
    decide: (
      ownerUserId: string,
      id: string,
      decision: "allow_once" | "deny",
      decider?: { id: string; role: "admin" | "user" },
    ) => Promise<unknown>;
    /** The Bot's name, as the person knows it. */
    botName: (ownerUserId: string, botId: string) => Promise<string | null>;
    /** The action in the person's own words: "Enviar e-mail no Gmail". */
    actionLine: (approval: CommandApproval, locale: CommandLocale) => string;
    /** Whether this action may be allowed always; the same question the card asks. */
    offersAlways: (approval: CommandApproval) => boolean;
    /** Who is writing in this chat, with their role, for the four-eyes check. */
    decider?: (ownerUserId: string) => Promise<{
      id: string;
      role: "admin" | "user";
    }>;
  };
  /**
   * A fresh conversation with the same Bot (#125 slice 4).
   *
   * The same store the app's own button uses, so the new conversation appears in the list, holds a
   * thread of its own, and the old one stays readable. The binding is moved to it: the next message
   * in this chat lands there, which is what "nova" means to the person who asked.
   */
  conversations?: {
    /** Makes one for this person and Bot alone, and returns it. */
    create: (scope: { ownerUserId: string; agentId: string }) => Promise<{
      channelId: string;
      threadId: string;
    }>;
    /** Moves this chat's binding to the new conversation. */
    move: (
      binding: DeliveryBinding,
      to: { channelId: string; threadId: string },
    ) => Promise<unknown>;
  };
  /**
   * The models this conversation may run on (#125 slice 3).
   *
   * Read from the catalogue the composer's picker reads, and saved through the same route's store:
   * a model picked in chat and one picked in the app are the same row, so the app shows the chat's
   * choice afterwards. A model the catalogue no longer offers is refused by the store, and the
   * answer says why rather than pretending it changed.
   */
  models?: {
    /** What this conversation runs on now, and which model the deployment defaults to. */
    read: (scope: { ownerUserId: string; channelId: string }) => Promise<{
      model: string | null;
      defaultModel: string;
      /** What may be picked: id and the label the app shows. */
      offered: Array<{ id: string; label: string }>;
      choosable: boolean;
    }>;
    /** Saves the pick for this conversation; null means the default. */
    save: (
      scope: { ownerUserId: string; channelId: string },
      model: string | null,
    ) => Promise<{ model: string | null }>;
  };
};

/** The parts of an approval a command reads, as `approval-reply.ts` reads them for #123. */
export type CommandApproval = {
  id: string;
  status: string;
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
    policy?: { behaviour?: string; closed?: boolean; source?: string };
    requiresApproval?: true;
    alwaysAsks?: boolean;
  };
};

/**
 * A message as a command: the name and the rest, or null when the text is not one.
 *
 * A command is a first word that starts with a slash and has a letter in it. Everything after the
 * first space is arguments — `/aprovar 2` names the second request, `/ajuda` has none. The
 * `@botname` suffix Telegram adds in groups is dropped, so the same table works there.
 */
export function parseCommand(
  text: string,
): { name: string; args: string[]; text: string } | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) return null;
  const [head, ...rest] = trimmed.split(/\s+/);
  if (!head) return null;
  const bare = head.slice(1).split("@")[0] ?? "";
  if (!/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(bare)) return null;
  return { name: bare.toLowerCase(), args: rest, text: trimmed };
}

/** "5 h 12 min", in the same words the Usage screen's ring uses, so both read alike. */
export function untilResetText(
  resetAtIso: string,
  nowMs: number,
): string | null {
  const at = Date.parse(resetAtIso);
  if (!Number.isFinite(at)) return null;
  const minutes = Math.max(0, Math.round((at - nowMs) / 60_000));
  if (minutes < 1) return "< 1 min";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 24) return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return restHours === 0 ? `${days} d` : `${days} d ${restHours} h`;
}

/**
 * `/aprovar` and `/recusar`: decide the request this conversation is waiting on (#125 slice 2).
 *
 * THE RULES, in the order they matter:
 *
 * 1. Only the owner of the conversation. A customer of a company account never decides what the
 *    owner's Bot may do — checked in the router, and again here, so this command is never the way
 *    around it.
 * 2. One open request is decided by the bare command. More than one is ambiguous: the answer lists
 *    them numbered and asks for `/aprovar 2`. Choosing "the first" for the person is exactly the
 *    mistake an approval exists to prevent.
 * 3. A request already decided, or past its deadline, says so and decides nothing.
 * 4. A request the person must do themselves is not approved here: the store refuses it, and the
 *    answer says to mark it done on the card.
 */
function approvalCommands(deps: CommandDeps): CommandDefinition[] {
  const reply = async (
    context: CommandContext,
    decision: "allow_once" | "deny",
  ): Promise<string> => {
    const { locale } = context;
    const approvals = deps.approvals;
    if (!approvals) return say("aprovar.none", locale);

    const open = await approvals.open({
      ownerUserId: context.binding.ownerUserId,
      threadId: context.binding.threadId,
    });
    if (open.length === 0) return say("aprovar.none", locale);

    // A number the person wrote names one of the list; nothing names the only one there is.
    const asked = askedNumber(context.args);
    let chosen: string;
    if (open.length === 1 && asked === null) {
      chosen = open[0] as string;
    } else {
      const number = asked;
      /*
       * A bare command with ONE open request decides it. Anything else must name a number on the
       * list: with two open, choosing the first for the person is the mistake approvals exist to
       * prevent.
       */
      if (number === null || number < 1) {
        if (open.length === 1) return say("aprovar.list.one", locale);
        const records = await Promise.all(
          open.map((id) => approvals.get(context.binding.ownerUserId, id)),
        );
        return [
          say("aprovar.list.title", locale, { count: String(open.length) }),
          "",
          ...records.map((record, index) =>
            say("aprovar.list.line", locale, {
              number: String(index + 1),
              summary: approvals.actionLine(record, locale),
            }),
          ),
          "",
          say("aprovar.list.hint", locale),
        ].join("\n");
      }
      if (number > open.length) {
        const records = await Promise.all(
          open.map((id) => approvals.get(context.binding.ownerUserId, id)),
        );
        return [
          say("aprovar.notNumber", locale, { count: String(open.length) }),
          "",
          ...records.map((record, index) =>
            say("aprovar.list.line", locale, {
              number: String(index + 1),
              summary: approvals.actionLine(record, locale),
            }),
          ),
        ].join("\n");
      }
      chosen = open[number - 1] as string;
    }

    const record = await approvals.get(context.binding.ownerUserId, chosen);
    /*
     * The wording of the answer is the action's, so the person reads what was decided, not an id.
     * The Bot's own name is read last: an approval already decided needs no name at all.
     */
    const summary = approvals.actionLine(record, locale);
    const name =
      (await approvals
        .botName(context.binding.ownerUserId, record.action.botId)
        .catch(() => null)) ?? (locale === "pt-BR" ? "O Bot" : "The Bot");

    if (record.status !== "pending")
      return say("aprovar.alreadyDecided", locale);
    const expiresAt = record.expiresAt ? Date.parse(record.expiresAt) : null;
    if (
      expiresAt !== null &&
      !Number.isNaN(expiresAt) &&
      expiresAt <= (deps.now ?? Date.now)()
    )
      return say("aprovar.tooLate", locale);
    if (record.action.policy?.behaviour === "hand_off")
      return say("aprovar.handOff", locale);

    try {
      const decider = await approvals
        .decider?.(context.binding.ownerUserId)
        .catch(() => null);
      await approvals.decide(
        context.binding.ownerUserId,
        chosen,
        decision,
        decider ?? undefined,
      );
    } catch (error) {
      /*
       * The store is the authority: a rule it refuses (an action that always asks, a task started
       * from a check-in, the person's own request) is answered by name, never swallowed. Anything
       * else is the router's generic failure, which says the command could not answer.
       */
      const message = error instanceof Error ? error.message : "";
      if (/already decided/i.test(message))
        return say("aprovar.alreadyDecided", locale);
      if (/somebody else has to approve|outra pessoa/i.test(message))
        return say("aprovar.self", locale);
      throw error;
    }
    return say(
      decision === "deny" ? "aprovar.denied" : "aprovar.done",
      locale,
      {
        name,
        summary,
      },
    );
  };

  return [
    {
      name: "aprovar",
      summary: "aprovar.summary",
      run: (context) => reply(context, "allow_once"),
    },
    {
      name: "recusar",
      summary: "recusar.summary",
      run: (context) => reply(context, "deny"),
    },
  ];
}

/**
 * `/novo`: a fresh conversation with the same Bot (#125 slice 4).
 *
 * The old conversation is not deleted or emptied: it stays in the app's list, which is what the
 * answer promises. The chat's binding moves to the new one, so the next message lands there — the
 * command changes where the conversation happens, not just what the Bot says.
 */
function newConversationCommand(deps: CommandDeps): CommandDefinition {
  return {
    name: "novo",
    summary: "novo.summary",
    run: async ({ binding, locale }) => {
      const conversations = deps.conversations;
      if (!conversations) return say("novo.unavailable", locale);
      const created = await conversations.create({
        ownerUserId: binding.ownerUserId,
        agentId: binding.agentId,
      });
      await conversations.move(binding, created);
      return say("novo.done", locale);
    },
  };
}

/**
 * `/modelo`: see and change the model this conversation runs on (#125 slice 3).
 *
 * The list is the catalogue's, numbered, with the current pick marked; `/modelo 2` saves through the
 * same store as the app's picker, so the app shows the chat's choice on its next read. The default
 * is always first and is picked as "the default", which is how the picker words it too.
 */
function modelCommand(deps: CommandDeps): CommandDefinition {
  return {
    name: "modelo",
    summary: "modelo.summary",
    run: async ({ binding, args, locale }) => {
      const models = deps.models;
      if (!models) return say("modelo.unavailable", locale);
      const scope = {
        ownerUserId: binding.ownerUserId,
        channelId: binding.channelId,
      };
      const current = await models.read(scope);
      if (!current.choosable || current.offered.length === 0)
        return say("modelo.none", locale);

      const asked = askedNumber(args);
      if (asked !== null) {
        const number = asked;
        if (number < 1 || number > current.offered.length)
          return say("modelo.notNumber", locale, {
            count: String(current.offered.length),
          });
        const picked = current.offered[number - 1];
        if (!picked) return say("modelo.unavailable", locale);
        const saved = await models.save(scope, picked.id);
        const shown =
          saved.model === null
            ? `${current.defaultModel} (${say("modelo.default", locale)})`
            : picked.label;
        return say("modelo.changed", locale, { model: shown });
      }

      const inUse = current.model ?? current.defaultModel;
      const lines = [
        say("modelo.current", locale, { model: inUse }),
        "",
        say("modelo.list.title", locale),
        "",
        ...current.offered.map((model, index) =>
          say("modelo.list.line", locale, {
            number: String(index + 1),
            label: model.label,
            current:
              model.id === inUse ? say("modelo.list.current", locale) : "",
          }),
        ),
      ];
      return lines.join("\n");
    },
  };
}

/**
 * The number a reply names, read the ways people actually type it on a phone (#125).
 *
 * "2", "/2" and "2." are the same answer: the slash is easy to include because the notice speaks in
 * commands, and the full stop is what a phone's keyboard offers after a digit. A word is not a
 * number, and neither is a number with anything else in the argument.
 */
export function askedNumber(args: string[]): number | null {
  const raw = args[0];
  if (!raw) return null;
  const cleaned = raw.replace(/^\/+/, "").replace(/[.)]+$/, "");
  if (!/^\d{1,3}$/.test(cleaned)) return null;
  return Number(cleaned);
}

/** The commands this deployment offers, in the order `/ajuda` lists them. */
export function commandTable(deps: CommandDeps): CommandDefinition[] {
  return [
    {
      name: "ajuda",
      summary: "help.summary",
      // The list is made from this table, so it can never disagree with what actually runs.
      run: async ({ locale }) =>
        [
          say("help.title", locale),
          "",
          ...commandTable(deps).map((command) =>
            say("help.line", locale, {
              name: command.name,
              summary: say(command.summary, locale),
            }),
          ),
          "",
          say("help.hint", locale),
        ].join("\n"),
    },
    {
      name: "uso",
      summary: "uso.summary",
      /*
       * THE SAME NUMBER THE RING SHOWS. The counts come from the account's own stored answer, read
       * through the call the Usage screen makes, so the chat cannot report a different figure from
       * the ring beside it. A provider that said nothing is "no data", never 0% left.
       */
      run: async ({ binding, locale }) => {
        if (!deps.planQuota) return say("uso.unavailable", locale);
        const accounts = await deps.planQuota(binding.ownerUserId);
        const lines: string[] = [];
        for (const account of accounts) {
          const reported = account.windows.filter(
            (window) => window.usedPercent !== null,
          );
          if (reported.length === 0) continue;
          const name = account.label
            ? account.plan
              ? `${account.label} (${account.plan})`
              : account.label
            : (account.vendor ?? account.provider ?? "");
          for (const window of reported) {
            const used = Math.max(0, Math.min(100, window.usedPercent ?? 0));
            const left = Math.round(100 - used);
            const reset = window.resetAt
              ? (deps.untilReset ?? untilResetText)(
                  window.resetAt,
                  (deps.now ?? Date.now)(),
                )
              : null;
            lines.push(
              say(reset ? "uso.line.reset" : "uso.line", locale, {
                label: `${name} · ${say(`uso.window.${window.key}`, locale)}`,
                percent: String(left),
                when: reset ?? "",
              }),
            );
          }
        }
        if (lines.length === 0) return say("uso.noWindows", locale);
        return [say("uso.title", locale), "", ...lines].join("\n");
      },
    },
    ...approvalCommands(deps),
    newConversationCommand(deps),
    modelCommand(deps),
  ];
}

/**
 * The router the inbound path calls before the Bot sees the text.
 *
 * `handled: true` means the command answered and the message must start no turn. `handled: false`
 * means it was not a command — an ordinary message, or a slash word sent by a customer, who has no
 * commands — and the text goes on exactly as it always did.
 */
export function createCommandRouter(deps: CommandDeps) {
  const locale = deps.locale ?? "pt-BR";
  return async function chatCommands(input: {
    binding: DeliveryBinding;
    text: string;
    externalId: string;
    source: string;
  }): Promise<{ handled: boolean }> {
    const parsed = parseCommand(input.text);
    if (!parsed) return { handled: false };
    /*
     * A CUSTOMER NEVER COMMANDS. Checked before the table, so an unknown word from a customer is
     * not refused on the owner's behalf either: it is simply their message, as it is today.
     */
    if ((input.binding.audience ?? "owner") !== "owner")
      return { handled: false };

    const command = commandTable(deps).find(
      (entry) => entry.name === parsed.name,
    );
    /*
     * ONE ANSWER PER MESSAGE, and one side effect per message. The text is built first — it is a
     * pure read of the table and the deps — and only then claimed and sent, so a command that
     * cannot even be worded never claims a message it would not answer.
     */
    const build = async () => {
      if (!command) return say("unknown", locale, { name: `/${parsed.name}` });
      try {
        return await command.run({
          binding: input.binding,
          args: parsed.args,
          text: input.text,
          externalId: input.externalId,
          locale,
        });
      } catch {
        // A command that could not answer says so; it never falls through to the model.
        return say("failure", locale);
      }
    };
    /*
     * ONE DELIVERY OF ONE MESSAGE. A provider retry must not run a command twice — `/novo` would
     * leave a second conversation nobody asked for. The claim is the inbox's own dedupe on
     * (source, realm, externalId), taken before the command runs; a duplicate sends nothing, because
     * the first delivery already answered.
     */
    let claimId: string | null = null;
    if (deps.claim) {
      claimId = await deps.claim({
        binding: input.binding,
        externalId: input.externalId,
        text: input.text,
        source: input.source,
      });
      if (!claimId) return { handled: true };
    }
    /*
     * The text is built before it is sent, and `build` never throws: a command's own failure is a
     * sentence, not an exception. So the claim can always be closed as sent once the reply is
     * filed — except when filing it fails, which is the only case that leaves a row failed.
     */
    const answer = await build();
    try {
      await deps.reply({
        binding: input.binding,
        text: answer,
        // One reply per message: a provider retry of the same message must not answer twice.
        dedupeKey: `command:${parsed.name}:${input.externalId}`,
      });
    } catch (error) {
      if (claimId)
        await deps.settle?.(claimId, "failed").catch(() => undefined);
      throw error;
    }
    if (claimId) await deps.settle?.(claimId, "sent").catch(() => undefined);
    return { handled: true };
  };
}

export type CommandRouter = ReturnType<typeof createCommandRouter>;
