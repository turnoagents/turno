/**
 * #725: a saved secret must not come back in text the app shows or keeps.
 *
 * The values here stand in for a Vault password and a Bot-scoped secret. The assertions are about
 * two rules that are easy to get wrong: a three-letter password must not rewrite ordinary words,
 * and a private key split over several stream deltas must still be masked as one value.
 */
import { describe, expect, test } from "bun:test";
import type { BaseEvent, Message } from "@ag-ui/client";
import { redactAuditPayload, setAuditTextRedactor } from "../src/audit";
import {
  buildRedactor,
  createEventRedactor,
  createSecretRedaction,
  HIDDEN,
  redactMessages,
} from "../src/secrets/redact";
import { SECRET_TOOL_DESCRIPTION } from "../src/secrets/tool";

const KEY = [
  "-----BEGIN PRIVATE KEY-----",
  "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj",
  "MzEfYyjiWA4R4/M2bS1GB4t7NXp98C3SC6dVMvDuictGeurT8jNbvJZHtCSuYEvu",
  "-----END PRIVATE KEY-----",
].join("\n");

function runDeltas(
  redactor: ReturnType<typeof buildRedactor>,
  parts: readonly string[],
): { shown: string[]; value: string } {
  const stream = redactor.stream();
  const shown = parts.map((part) => stream.write(part));
  shown.push(stream.end());
  return { shown, value: shown.join("") };
}

describe("the text redactor", () => {
  test("a short password is masked as a whole token, not inside a word", () => {
    const redactor = buildRedactor(["abc"]);
    expect(redactor.redact("the code is abc, not xabc or abcdef")).toBe(
      `the code is ${HIDDEN}, not xabc or abcdef`,
    );
  });

  test("a long value glued to letters is masked; a short one still needs a boundary", () => {
    const long = "sk-proj-abcdefghijklmnop7890xyz";
    const longRedactor = buildRedactor([long]);
    expect(longRedactor.redact(`prefix${long}suffix`)).toBe(
      `prefix${HIDDEN}suffix`,
    );
    expect(longRedactor.redact(`key=${long}rest`)).toBe(`key=${HIDDEN}rest`);

    // The boundary rule ends at 16 characters: fifteen still has to stand alone.
    const fifteen = "abcdefghijklmno";
    const shortRedactor = buildRedactor([fifteen]);
    expect(shortRedactor.redact(`x${fifteen}y`)).toBe(`x${fifteen}y`);
    expect(shortRedactor.redact(`x ${fifteen} y`)).toBe(`x ${HIDDEN} y`);

    const sixteen = "abcdefghijklmnop";
    expect(buildRedactor([sixteen]).redact(`x${sixteen}y`)).toBe(`x${HIDDEN}y`);
  });

  test("a long private key is masked across lines and across stream deltas", () => {
    const redactor = buildRedactor([KEY]);
    const text = `before\n${KEY}\nafter`;
    const { value } = runDeltas(redactor, Array.from(text));
    expect(value).toContain(HIDDEN);
    expect(value).not.toContain("MIIEvQIBADAN");
    expect(value).toContain("before");
    expect(value).toContain("after");
    expect(value).not.toContain("-----BEGIN PRIVATE KEY-----");
  });

  test("a value split between two deltas is held, never half-shown", () => {
    const redactor = buildRedactor(["hunter2!"]);
    const { shown, value } = runDeltas(redactor, [
      "the pass is hun",
      "ter2! ok",
    ]);
    expect(shown[0]).toBe("the pass is ");
    expect(value).toBe(`the pass is ${HIDDEN} ok`);
    expect(value).not.toContain("hunter2!");
  });

  test("a key stored with CRLF is masked in LF text and in JSON arguments", () => {
    const windows = KEY.replaceAll("\n", "\r\n");
    const redactor = buildRedactor([windows]);
    expect(redactor.redact(KEY)).toContain(HIDDEN);
    const args = JSON.stringify({ key: windows });
    expect(redactor.redact(args)).not.toContain("MIIEvQIBADAN");
  });

  test("redacting an already redacted text changes nothing", () => {
    const redactor = buildRedactor(["s3cret-value"]);
    const once = redactor.redact("a s3cret-value here");
    expect(redactor.redact(once)).toBe(once);
  });

  test("very short values are left alone rather than corrupting prose", () => {
    const redactor = buildRedactor(["ab"]);
    expect(redactor.redact("a table ab")).toBe("a table ab");
  });
});

describe("the run stream", () => {
  test("text content split over deltas is masked before it reaches the screen", () => {
    const redactor = buildRedactor(["sk-live-ABC123"]);
    const redact = createEventRedactor(redactor);
    const events: BaseEvent[] = [
      {
        type: "TEXT_MESSAGE_START",
        messageId: "m1",
        role: "assistant",
      } as BaseEvent,
      {
        type: "TEXT_MESSAGE_CONTENT",
        messageId: "m1",
        delta: "the key is sk-",
      } as BaseEvent,
      {
        type: "TEXT_MESSAGE_CONTENT",
        messageId: "m1",
        delta: "live-ABC123 ok",
      } as BaseEvent,
      {
        type: "TEXT_MESSAGE_END",
        messageId: "m1",
      } as BaseEvent,
    ];
    const out = events.flatMap((event) => redact.redact(event));
    const text = out
      .filter((event) => event.type === "TEXT_MESSAGE_CONTENT")
      .map((event) => String((event as { delta?: unknown }).delta ?? ""))
      .join("");
    expect(text).toBe(`the key is ${HIDDEN} ok`);
    expect(text).not.toContain("sk-live-ABC123");
  });

  test("tool arguments, tool results and the final snapshot are masked", () => {
    const redactor = buildRedactor(["hunter2!"]);
    const redact = createEventRedactor(redactor);
    const args = [
      {
        type: "TOOL_CALL_ARGS",
        toolCallId: "c1",
        delta: '{"password":"hunter',
      } as BaseEvent,
      {
        type: "TOOL_CALL_ARGS",
        toolCallId: "c1",
        delta: '2!"}',
      } as BaseEvent,
      { type: "TOOL_CALL_END", toolCallId: "c1" } as BaseEvent,
      {
        type: "TOOL_CALL_RESULT",
        toolCallId: "c1",
        content: "output: hunter2!",
      } as BaseEvent,
      {
        type: "MESSAGES_SNAPSHOT",
        messages: [
          { id: "m1", role: "assistant", content: "it is hunter2!" },
          { id: "m2", role: "tool", toolCallId: "c1", content: "hunter2!" },
        ],
      } as BaseEvent,
    ];
    const out = eventsText(eventsOf(redact, args));
    expect(out).not.toContain("hunter2!");
    expect(out).toContain(HIDDEN);
  });

  test("person and tool text in a finished run's journal are masked", () => {
    const redactor = buildRedactor(["hunter2!"]);
    const messages = [
      { id: "u1", role: "user", content: "my password is hunter2!" },
      { id: "a1", role: "assistant", content: "noted hunter2!" },
      { id: "t1", role: "tool", content: "hunter2!" },
    ] as Message[];
    const out = redactMessages(messages, redactor);
    expect(JSON.stringify(out)).not.toContain("hunter2!");
    expect(out.length).toBe(3);
  });
});

describe("the secret tool's instructions", () => {
  test("tell the model to read the file, not to put the value in argv", () => {
    expect(SECRET_TOOL_DESCRIPTION).toContain("sshpass -f");
    expect(SECRET_TOOL_DESCRIPTION).toContain("stdin");
    expect(SECRET_TOOL_DESCRIPTION).toContain("set -x");
    expect(SECRET_TOOL_DESCRIPTION).toContain("never print");
  });
});

describe("the audit trail", () => {
  test("a value known to the process is masked in a payload", () => {
    setAuditTextRedactor((text) => text.split("hunter2!").join(HIDDEN));
    try {
      expect(
        redactAuditPayload({
          note: "the value is hunter2!",
          content: "hunter2!",
        }),
      ).toEqual({ note: `the value is ${HIDDEN}`, content: "[REDACTED]" });
    } finally {
      setAuditTextRedactor(undefined);
    }
  });
});

describe("scope", () => {
  test("a Bot-scoped secret is masked in that Bot's text and left in another Bot's", async () => {
    const redaction = createSecretRedaction({
      readValues: async (_owner, agent) =>
        agent === "bot-a"
          ? ["only-for-a", "shared-by-person"]
          : ["shared-by-person"],
    });
    const forA = await redaction.redactText({
      ownerUserId: "person",
      agentId: "bot-a",
      text: "only-for-a and shared-by-person",
    });
    const forB = await redaction.redactText({
      ownerUserId: "person",
      agentId: "bot-b",
      text: "only-for-a and shared-by-person",
    });
    expect(forA).toBe(`${HIDDEN} and ${HIDDEN}`);
    expect(forB).toBe(`only-for-a and ${HIDDEN}`);
  });

  test("a person-wide secret is masked for every Bot, and a Bot value only for its Bot", async () => {
    const redaction = createSecretRedaction({
      readValues: async (_owner, agent) =>
        agent === "bot-a" ? ["person-secret", "bot-secret"] : ["person-secret"],
    });
    const a = await redaction.redactText({
      ownerUserId: "person",
      agentId: "bot-a",
      text: "person-secret bot-secret",
    });
    const b = await redaction.redactText({
      ownerUserId: "person",
      agentId: "bot-b",
      text: "person-secret bot-secret",
    });
    expect(a).toBe(`${HIDDEN} ${HIDDEN}`);
    expect(b).toBe(`${HIDDEN} bot-secret`);
  });

  test("invalidating one person drops only that person's cached list", async () => {
    let generation = 0;
    const redaction = createSecretRedaction({
      readValues: async (owner) =>
        owner === "one" ? [`one-${generation}`] : [`two-${generation}`],
    });
    expect(
      await redaction.redactText({
        ownerUserId: "one",
        agentId: null,
        text: "one-0",
      }),
    ).toBe(HIDDEN);
    expect(
      await redaction.redactText({
        ownerUserId: "two",
        agentId: null,
        text: "two-0",
      }),
    ).toBe(HIDDEN);
    generation = 1;
    redaction.invalidate("one");
    // The other person's entry was not dropped: its old value is still the one it knows.
    expect(
      await redaction.redactText({
        ownerUserId: "two",
        agentId: null,
        text: "two-0",
      }),
    ).toBe(HIDDEN);
    // The invalidated person reloads and sees the new value.
    expect(
      await redaction.redactText({
        ownerUserId: "one",
        agentId: null,
        text: "one-1",
      }),
    ).toBe(HIDDEN);
  });
});

function eventsOf(
  redact: ReturnType<typeof createEventRedactor>,
  events: readonly BaseEvent[],
): BaseEvent[] {
  return events.flatMap((event) => redact.redact(event));
}

function eventsText(events: readonly BaseEvent[]): string {
  return events
    .map((event) => {
      const row = event as {
        delta?: unknown;
        content?: unknown;
        messages?: unknown;
      };
      return [row.delta, row.content, row.messages]
        .filter((value) => value !== undefined)
        .map((value) =>
          typeof value === "string" ? value : JSON.stringify(value),
        )
        .join(" ");
    })
    .join(" ");
}
