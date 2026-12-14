import { describe, expect, test } from "bun:test";
import type { Message } from "@ag-ui/client";
import { inlineAttachments } from "../src/copilot";
import {
  buildRedactor,
  NO_REDACTION,
  redactMessages,
} from "../src/secrets/redact";

describe("server scale hot-path short-circuits (#767)", () => {
  test("inlineAttachments returns messages by identity without invoking loader when no user message has attachments", async () => {
    const messages: Message[] = [
      { id: "m1", role: "user", content: "Hello team, how is the release?" },
      { id: "m2", role: "assistant", content: "Everything is green." },
      { id: "m3", role: "user", content: "Great, ship it." },
    ];
    let loadCalls = 0;
    let markCalls = 0;
    const result = await inlineAttachments(
      messages,
      async () => {
        loadCalls += 1;
        return null;
      },
      "thread-scale-1",
      async () => {
        markCalls += 1;
      },
    );
    expect(result).toBe(messages);
    expect(loadCalls).toBe(0);
    expect(markCalls).toBe(0);
  });

  test("redactMessages returns messages by identity when redactor is NO_REDACTION", () => {
    const messages: Message[] = [
      { id: "m1", role: "user", content: "Check deployment status" },
      { id: "m2", role: "assistant", content: "All 190 agents are active." },
    ];
    const untouched = redactMessages(messages, NO_REDACTION);
    expect(untouched).toBe(messages);

    const activeRedactor = buildRedactor(["super-secret-token-value"]);
    const withSecret: Message[] = [
      {
        id: "m3",
        role: "assistant",
        content: "Leaked super-secret-token-value here",
      },
    ];
    const redacted = redactMessages(withSecret, activeRedactor);
    expect(redacted).not.toBe(withSecret);
    expect(redacted[0]?.content).toBe("Leaked [hidden] here");
  });
});
