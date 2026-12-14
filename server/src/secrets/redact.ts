import type { BaseEvent, Message } from "@ag-ui/client";

/**
 * Keeping a saved secret out of the text this deployment shows and keeps.
 *
 * WHAT THIS IS FOR. `request_secret` hands a Bot a file path, never a value, and the sign-in form
 * types a password into the Bot's browser without the model seeing it. Neither stops a command from
 * printing what it read: `cat`, `env`, an SSH error, `set -x`, or a tool that echoes its input. That
 * text would otherwise be streamed, journaled, remembered and posted to a channel. This module
 * replaces every saved value it can recognise with {@link HIDDEN} on the way out.
 *
 * SCOPE IS THE BOUNDARY. A secret saved for one Bot is masked only in that Bot's text; a person-wide
 * secret (and a saved login, which has no Bot scope) is masked for every Bot of that person. The
 * caller resolves the values it may use, and this module never widens the scope by itself.
 *
 * WHOLE TOKENS. A short password is still a password, but replacing it inside `class` or `button`
 * would corrupt ordinary prose. A value with no whitespace and fewer than {@link LONG_SECRET_LENGTH}
 * characters is therefore matched only when the characters around it are not word characters. A
 * longer value has no realistic false positive (`sk-proj-…` pasted inside a word is still the key),
 * so it is matched even when letters touch it. A value with whitespace (a private key, a passphrase)
 * is matched as written, across lines.
 *
 * STREAMING. `TEXT_MESSAGE_CONTENT`, reasoning and tool arguments arrive as deltas, and a value can
 * be split between two of them. {@link StreamingRedactor} holds the tail that could still become a
 * value and emits the rest, so half a password never flashes on screen. Nothing is written to a log
 * here, and the values are never returned by a function except as the redacted text.
 */

/** What a held value becomes wherever it would have appeared. */
export const HIDDEN = "[hidden]";

/** Shortest value masked. Below this a value is more likely to be an ordinary word than a secret. */
export const MIN_SECRET_LENGTH = 3;

/**
 * From this length a value with no whitespace is masked even inside a larger word: a real key pasted
 * against letters is still the key, and no ordinary word that long is a false positive worth keeping.
 */
export const LONG_SECRET_LENGTH = 16;

/** A value, plus the variants a command or a JSON argument can turn it into. */
type Pattern = {
  value: string;
  /** No whitespace: match only as a whole token, never inside a larger word. */
  token: boolean;
};

type TrieNode = {
  next: Map<string, TrieNode>;
  fail: TrieNode | null;
  depth: number;
  /** Patterns that end here, longest first, including those inherited from the failure link. */
  outputs: Pattern[];
  /** Longest pattern accepted at this state, for the hot path. */
  best: Pattern | null;
};

const root = (): TrieNode => ({
  next: new Map(),
  fail: null,
  depth: 0,
  outputs: [],
  best: null,
});

const WORD = /[A-Za-z0-9_]/;

function isWord(character: string | undefined): boolean {
  return (
    character !== undefined && character.length > 0 && WORD.test(character)
  );
}

/**
 * The forms a value may take in text we did not write.
 *
 * A private key pasted on a Mac has `\n`; the same key copied through Windows may have `\r\n`. A
 * tool argument is a JSON string, so its newlines are the two characters `\` and `n`, and a quote
 * inside the value is escaped. All of them are the same secret and all must be masked.
 */
function variantsOf(value: string): string[] {
  const variants = new Set<string>([value]);
  const unix = value.replaceAll("\r\n", "\n");
  if (unix !== value) variants.add(unix);
  const windows = value.replaceAll("\r\n", "\n").replaceAll("\n", "\r\n");
  if (windows !== value) variants.add(windows);
  const json = JSON.stringify(value).slice(1, -1);
  if (json !== value) variants.add(json);
  const trimmed = unix.trimEnd();
  if (trimmed.length >= MIN_SECRET_LENGTH && trimmed !== value)
    variants.add(trimmed);
  return [...variants].filter((variant) => variant.length >= MIN_SECRET_LENGTH);
}

function patternsOf(values: readonly string[]): Pattern[] {
  const patterns = new Map<string, Pattern>();
  for (const raw of values) {
    if (typeof raw !== "string" || raw.length < MIN_SECRET_LENGTH) continue;
    for (const value of variantsOf(raw)) {
      if (patterns.has(value)) continue;
      patterns.set(value, {
        value,
        token: !/\s/.test(value) && value.length < LONG_SECRET_LENGTH,
      });
    }
  }
  return [...patterns.values()];
}

/** The automaton that makes one pass over a stream enough, however many values are held. */
class Matcher {
  readonly root: TrieNode;

  constructor(patterns: readonly Pattern[]) {
    this.root = root();
    for (const pattern of patterns) {
      let node = this.root;
      for (const character of pattern.value) {
        let next = node.next.get(character);
        if (!next) {
          next = root();
          next.depth = node.depth + 1;
          node.next.set(character, next);
        }
        node = next;
      }
      node.outputs.push(pattern);
    }
    this.#link();
  }

  /** Failure links and inherited outputs, breadth first, so every state is ready when it is used. */
  #link(): void {
    const queue: TrieNode[] = [];
    for (const child of this.root.next.values()) {
      child.fail = this.root;
      queue.push(child);
    }
    while (queue.length > 0) {
      const node = queue.shift() as TrieNode;
      node.outputs = [...node.outputs, ...(node.fail?.outputs ?? [])].sort(
        (left, right) => right.value.length - left.value.length,
      );
      node.best = node.outputs[0] ?? null;
      for (const [character, child] of node.next) {
        let fail = node.fail;
        while (fail && !fail.next.has(character)) fail = fail.fail;
        child.fail = fail?.next.get(character) ?? this.root;
        if (child.fail === child) child.fail = this.root;
        queue.push(child);
      }
    }
  }

  step(node: TrieNode, character: string): TrieNode {
    let current = node;
    while (current !== this.root && !current.next.has(character))
      current = current.fail ?? this.root;
    return current.next.get(character) ?? this.root;
  }
}

/** The same contract for text that is already complete. */
export type Redactor = {
  redact(text: string): string;
  stream(): StreamingRedactor;
};

export type StreamingRedactor = {
  /** Returns the part that is safe to show now; the tail may be held until the next call. */
  write(delta: string): string;
  /** Returns everything still held. Call once, at the end of the message. */
  end(): string;
};

/** A redactor that holds `values`, with the streaming algorithm behind `redact`. */
export function buildRedactor(values: readonly string[]): Redactor {
  const patterns = patternsOf(values);
  if (patterns.length === 0) {
    return {
      redact: (text) => text,
      stream: () => ({
        write: (delta) => delta,
        end: () => "",
      }),
    };
  }
  const matcher = new Matcher(patterns);
  return {
    redact(text) {
      const stream = new StreamingRedactorImpl(matcher);
      return stream.write(text) + stream.end();
    },
    stream: () => new StreamingRedactorImpl(matcher),
  };
}

class StreamingRedactorImpl implements StreamingRedactor {
  readonly #matcher: Matcher;
  #pending = "";
  #state: TrieNode;
  #emitted = "";
  #candidate: { start: number; pattern: Pattern } | null = null;
  #out: string[] = [];
  #done = false;

  constructor(matcher: Matcher) {
    this.#matcher = matcher;
    this.#state = matcher.root;
  }

  write(delta: string): string {
    if (this.#done || !delta) return "";
    this.#consume(delta);
    return this.#take();
  }

  /**
   * Characters in order, with text a decision hands back placed BEFORE the rest of the current
   * delta. A stack of reversed arrays keeps that order without spreading a long tool result into
   * one call: a hundred-kilobyte output is ordinary here.
   */
  #consume(text: string): void {
    const stack: string[][] = [Array.from(text).reverse()];
    while (stack.length > 0) {
      const top = stack[stack.length - 1] as string[];
      const character = top.pop();
      if (character === undefined) {
        stack.pop();
        continue;
      }
      const tail = this.#step(character);
      if (tail) stack.push(Array.from(tail).reverse());
    }
  }

  end(): string {
    if (!this.#done) {
      /*
       * At the end there is no next character to decide a token boundary. Replay until no candidate
       * is left: a decision can expose another value in the text after the first.
       */
      let guard = 0;
      while (this.#candidate && guard < 100_000) {
        const tail = this.#decide(true);
        if (tail) this.#consume(tail);
        guard += 1;
      }
      this.#out.push(this.#pending);
      this.#pending = "";
      this.#done = true;
    }
    return this.#take();
  }

  #take(): string {
    const text = this.#out.join("");
    this.#out = [];
    return text;
  }

  /** One character through the automaton, answering text that must be replayed after a decision. */
  #step(character: string): string | null {
    if (this.#candidate) {
      this.#feed(character);
      const candidate = this.#candidate;
      if (!candidate) return null;
      const longest = this.#state.best;
      if (longest && longest.value.length > candidate.pattern.value.length) {
        this.#candidate = {
          start: this.#pending.length - longest.value.length,
          pattern: longest,
        };
        return null;
      }
      // A longer value is still being spelled: do not decide a shorter prefix of it.
      if (this.#state.depth > candidate.pattern.value.length) return null;
      return this.#decide(false);
    }

    this.#feed(character);
    const longest = this.#state.best;
    if (longest) {
      const start = this.#pending.length - longest.value.length;
      const before = start > 0 ? this.#pending[start - 1] : this.#emitted;
      if (!longest.token || !isWord(before)) {
        this.#candidate = { start, pattern: longest };
        return null;
      }
    }
    this.#emitSafe();
    return null;
  }

  #feed(character: string): void {
    this.#pending += character;
    this.#state = this.#matcher.step(this.#state, character);
  }

  /** Emit the prefix no future value can start in; the state's depth says how much to keep. */
  #emitSafe(): void {
    const keep = this.#state.depth;
    if (keep >= this.#pending.length) return;
    const cut = this.#pending.length - keep;
    this.#out.push(this.#pending.slice(0, cut));
    this.#emitted = this.#pending[cut - 1] ?? this.#emitted;
    this.#pending = this.#pending.slice(cut);
  }

  /**
   * Resolve a candidate. `atEnd` means there is no following character, which is a valid end of a
   * token. Returns the text that still has to go through the automaton.
   */
  #decide(atEnd: boolean): string | null {
    const candidate = this.#candidate;
    if (!candidate) return null;
    const end = candidate.start + candidate.pattern.value.length;
    const after = this.#pending.slice(end);
    const before =
      candidate.start > 0 ? this.#pending[candidate.start - 1] : this.#emitted;
    const boundary =
      !candidate.pattern.token ||
      (!isWord(before) && (atEnd || !isWord(after[0])));
    if (boundary) {
      this.#out.push(this.#pending.slice(0, candidate.start), HIDDEN);
      this.#emitted = HIDDEN[HIDDEN.length - 1] as string;
    } else {
      /*
       * The match was inside a larger word (`class` holding `ass`), so it is ordinary text. Emit
       * its first character and replay the rest, which can still begin another value.
       */
      const cut = candidate.start + 1;
      this.#out.push(this.#pending.slice(0, cut));
      this.#emitted = this.#pending[cut - 1] ?? this.#emitted;
    }
    const consumed = boundary ? end : candidate.start + 1;
    const tail = this.#pending.slice(consumed);
    this.#pending = "";
    this.#state = this.#matcher.root;
    this.#candidate = null;
    return tail;
  }
}

/* -------------------------------------------------------------------------------------------------
 * Events and messages
 * ----------------------------------------------------------------------------------------------- */

/** Fields that a person reads in an activity or an A2UI component, as opposed to its shape. */
const VISIBLE_FIELDS = new Set([
  "alt",
  "caption",
  "content",
  "description",
  "detail",
  "details",
  "label",
  "markdown",
  "message",
  "placeholder",
  "prompt",
  "reason",
  "result",
  "summary",
  "text",
  "title",
  "value",
]);

function redactVisible(
  value: unknown,
  redactor: Redactor,
  visible = false,
  depth = 0,
): unknown {
  if (depth > 8) return value;
  if (typeof value === "string")
    return visible ? redactor.redact(value) : value;
  if (Array.isArray(value))
    return value.map((item) =>
      redactVisible(item, redactor, visible, depth + 1),
    );
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, nested]) => [
      key,
      redactVisible(nested, redactor, VISIBLE_FIELDS.has(key), depth + 1),
    ]),
  );
}

/**
 * One message as it is shown or stored. `content` covers a text message and a tool result; a text
 * part covers a multimodal message; tool arguments are a JSON string and are redacted as one. An
 * activity or A2UI component keeps its shape and only its readable fields are masked.
 */
export function redactMessage(message: Message, redactor: Redactor): Message {
  const out = { ...message } as Message & {
    content?: unknown;
    toolCalls?: Array<{
      function?: { arguments?: unknown; name?: unknown };
    }>;
  };
  if (typeof out.content === "string")
    out.content = redactor.redact(out.content);
  else if (Array.isArray(out.content)) {
    out.content = out.content.map((part) => {
      if (!part || typeof part !== "object") return part;
      const row = part as { type?: unknown; text?: unknown };
      return row.type === "text" && typeof row.text === "string"
        ? { ...part, text: redactor.redact(row.text) }
        : part;
    });
  } else if (out.content && typeof out.content === "object") {
    out.content = redactVisible(out.content, redactor) as Record<
      string,
      unknown
    >;
  }
  if (Array.isArray(out.toolCalls)) {
    out.toolCalls = out.toolCalls.map((call) => {
      const fn = call?.function;
      return fn && typeof fn.arguments === "string"
        ? {
            ...call,
            function: { ...fn, arguments: redactor.redact(fn.arguments) },
          }
        : call;
    });
  }
  return out;
}

export function redactMessages(
  messages: readonly Message[],
  redactor: Redactor,
): Message[] {
  if (redactor === NO_REDACTION) return messages as Message[];
  return messages.map((message) => redactMessage(message, redactor));
}

/** What the runner needs: one redactor per (person, Bot), and a stream for each message field. */
export type EventRedactor = {
  /** Zero or more events: a held tail is flushed as an extra content event before an END. */
  redact(event: BaseEvent): BaseEvent[];
};

type Field = {
  stream: StreamingRedactor;
  event: BaseEvent;
};

/**
 * Redact a run's events in order.
 *
 * The map is keyed by what the event names: a text message, a reasoning message, or a tool call's
 * arguments. A value split over two deltas is caught because the stream for each key survives
 * between events. `MESSAGES_SNAPSHOT`, `RUN_STARTED` and tool results are complete strings and are
 * redacted in one pass.
 */
export function createEventRedactor(redactor: Redactor): EventRedactor {
  const streams = new Map<string, Field>();

  const content = (key: string, event: BaseEvent): StreamingRedactor => {
    const existing = streams.get(key);
    if (existing) return existing.stream;
    const stream = redactor.stream();
    streams.set(key, { stream, event });
    return stream;
  };

  const flush = (key: string): BaseEvent[] => {
    const field = streams.get(key);
    if (!field) return [];
    streams.delete(key);
    const tail = field.stream.end();
    if (!tail) return [];
    return [{ ...field.event, delta: tail } as BaseEvent];
  };

  const flushAll = (): BaseEvent[] => {
    const flushed: BaseEvent[] = [];
    for (const key of [...streams.keys()]) flushed.push(...flush(key));
    return flushed;
  };

  const streamDelta = (event: BaseEvent, key: string | null): BaseEvent[] => {
    if (!key) return [event];
    const delta = (event as { delta?: unknown }).delta;
    if (typeof delta !== "string") return [event];
    const stream = content(key, event);
    const safe = stream.write(delta);
    return safe ? [{ ...event, delta: safe } as BaseEvent] : [];
  };

  return {
    redact(event) {
      const type = event.type;
      const row = event as BaseEvent & {
        messageId?: unknown;
        toolCallId?: unknown;
        delta?: unknown;
        content?: unknown;
        message?: unknown;
        messages?: unknown;
        input?: { messages?: unknown };
        value?: unknown;
        snapshot?: unknown;
      };
      const messageId =
        typeof row.messageId === "string" ? row.messageId : null;
      const toolCallId =
        typeof row.toolCallId === "string" ? row.toolCallId : null;

      switch (type) {
        case "TEXT_MESSAGE_CONTENT":
        case "TEXT_MESSAGE_CHUNK":
          return streamDelta(event, messageId);
        case "REASONING_MESSAGE_CONTENT":
        case "REASONING_MESSAGE_CHUNK":
          return streamDelta(event, messageId);
        case "TOOL_CALL_ARGS":
        case "TOOL_CALL_CHUNK":
          return streamDelta(event, toolCallId);
        case "TEXT_MESSAGE_END":
          return [...(messageId ? flush(`text:${messageId}`) : []), event];
        case "REASONING_MESSAGE_END":
          return [...(messageId ? flush(`reasoning:${messageId}`) : []), event];
        case "TOOL_CALL_END":
          return [...(toolCallId ? flush(`args:${toolCallId}`) : []), event];
        case "TOOL_CALL_RESULT":
        case "ACTIVITY_SNAPSHOT": {
          if (typeof row.content === "string")
            return [
              { ...event, content: redactor.redact(row.content) } as BaseEvent,
            ];
          if (row.content && typeof row.content === "object")
            return [
              {
                ...event,
                content: redactVisible(row.content, redactor),
              } as BaseEvent,
            ];
          return [event];
        }
        case "MESSAGES_SNAPSHOT": {
          if (!Array.isArray(row.messages)) return [event];
          return [
            {
              ...event,
              messages: redactMessages(row.messages as Message[], redactor),
            } as BaseEvent,
          ];
        }
        case "RUN_STARTED": {
          const input = row.input;
          if (!input || !Array.isArray(input.messages)) return [event];
          return [
            {
              ...event,
              input: {
                ...input,
                messages: redactMessages(input.messages as Message[], redactor),
              },
            } as BaseEvent,
          ];
        }
        case "RUN_FINISHED":
          return [...flushAll(), event];
        case "RUN_ERROR": {
          const flushed = flushAll();
          if (typeof row.message !== "string") return [...flushed, event];
          return [
            ...flushed,
            { ...event, message: redactor.redact(row.message) } as BaseEvent,
          ];
        }
        case "STATE_SNAPSHOT": {
          if (!row.snapshot || typeof row.snapshot !== "object") return [event];
          return [
            {
              ...event,
              snapshot: redactVisible(row.snapshot, redactor),
            } as BaseEvent,
          ];
        }
        case "CUSTOM": {
          if (!row.value || typeof row.value !== "object") return [event];
          return [
            {
              ...event,
              value: redactVisible(row.value, redactor),
            } as BaseEvent,
          ];
        }
        default:
          return [event];
      }
    },
  };
}

/**
 * A redactor whose values come from the two stores that save credentials, scoped per Bot.
 *
 * The cache is per (person, Bot). It is invalidated when the person saves or removes a value; the
 * TTL is a second line for a write made by another replica, which this process cannot hear.
 */
export type SecretRedaction = {
  for(ownerUserId: string, agentId: string | null): Promise<Redactor>;
  redactText(input: {
    ownerUserId: string;
    agentId: string | null;
    text: string;
  }): Promise<string>;
  /**
   * Masks every value this process has loaded, across scopes.
   *
   * For a sink that has no person or Bot to scope by, such as an audit payload: over-masking another
   * Bot's value there is safer than writing it down.
   */
  redactAllCached(text: string): string;
  invalidate(ownerUserId: string): void;
};

export function createSecretRedaction(options: {
  readValues: (
    ownerUserId: string,
    agentId: string | null,
  ) => Promise<readonly string[]>;
  /** How long a value list is trusted when another process wrote it. */
  ttlMs?: number;
  now?: () => number;
}): SecretRedaction {
  const ttlMs = options.ttlMs ?? 30_000;
  const now = options.now ?? Date.now;
  const cache = new Map<string, { redactor: Redactor; expiresAt: number }>();
  const loading = new Map<string, Promise<Redactor>>();
  const keyOf = (owner: string, agent: string | null) =>
    `${owner}\u0000${agent ?? ""}`;

  const load = (owner: string, agent: string | null): Promise<Redactor> => {
    const key = keyOf(owner, agent);
    const running = loading.get(key);
    if (running) return running;
    const promise = (async () => {
      const values = await options.readValues(owner, agent);
      const redactor = buildRedactor(values);
      cache.set(key, { redactor, expiresAt: now() + ttlMs });
      return redactor;
    })().finally(() => {
      loading.delete(key);
    });
    loading.set(key, promise);
    return promise;
  };

  return {
    async for(owner, agent) {
      const key = keyOf(owner, agent);
      const cached = cache.get(key);
      if (cached && cached.expiresAt > now()) return cached.redactor;
      if (cached) cache.delete(key);
      return load(owner, agent);
    },
    async redactText(input) {
      const redactor = await this.for(input.ownerUserId, input.agentId);
      return redactor.redact(input.text);
    },
    redactAllCached(text) {
      let out = text;
      const at = now();
      for (const [key, entry] of cache) {
        if (entry.expiresAt <= at) {
          cache.delete(key);
          continue;
        }
        out = entry.redactor.redact(out);
      }
      return out;
    },
    invalidate(owner) {
      const prefix = `${owner}\u0000`;
      for (const key of cache.keys())
        if (key.startsWith(prefix)) cache.delete(key);
    },
  };
}

/** A pass-through redactor for deployments with no vault and for tests that do not need one. */
export const NO_REDACTION: Redactor = {
  redact: (text) => text,
  stream: () => ({ write: (delta) => delta, end: () => "" }),
};
