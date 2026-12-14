import { describe, expect, test } from "bun:test";
import {
  createTelegramTransport,
  parseTelegramUpdate,
  startCode,
  verifyTelegramSecret,
} from "../src/delivery/telegram";

function update(over: Record<string, unknown> = {}) {
  return {
    update_id: 10,
    message: {
      message_id: 1,
      date: 1762948800,
      text: "olá",
      chat: { id: 42, type: "private" },
      from: {
        id: 42,
        is_bot: false,
        first_name: "Ana",
        last_name: "Souza",
        username: "ana",
      },
      ...over,
    },
  };
}

describe("Telegram", () => {
  test("parses a private text and ignores bots, edits and non-text", () => {
    expect(parseTelegramUpdate(update())).toEqual({
      updateId: 10,
      chatId: "42",
      userId: "42",
      username: "ana",
      displayName: "Ana Souza",
      text: "olá",
      isBot: false,
    });
    expect(
      parseTelegramUpdate(update({ from: { id: 1, is_bot: true } })),
    ).toMatchObject({ isBot: true });
    expect(
      parseTelegramUpdate({ update_id: 1, edited_message: {} }),
    ).toBeNull();
    expect(parseTelegramUpdate(update({ text: undefined }))).toBeNull();
  });

  test("/start code and /start are recognized; a normal text is not", () => {
    expect(startCode("/start abc-123")).toBe("abc-123");
    expect(startCode("/start@turno_bot abc")).toBe("abc");
    expect(startCode("/start")).toBe("");
    expect(startCode("start abc")).toBeNull();
  });

  test("the webhook secret is compared in constant time and only when equal", () => {
    expect(verifyTelegramSecret("abc", "abc")).toBe(true);
    expect(verifyTelegramSecret("abc", "abd")).toBe(false);
    expect(verifyTelegramSecret(null, "abc")).toBe(false);
    expect(verifyTelegramSecret("abc", "abcd")).toBe(false);
  });

  test("a send posts to sendMessage and returns the message id", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const transport = createTelegramTransport({
      token: "123:fake",
      fetch: async (url, init) => {
        calls.push({
          url: String(url),
          body: JSON.parse(String(init?.body)) as Record<string, unknown>,
        });
        return Response.json({ ok: true, result: { message_id: 77 } });
      },
    });
    const result = await transport.send({
      id: "out",
      address: "42",
      text: "olá",
    });
    expect(result).toEqual({ id: "77", status: "sent" });
    expect(calls[0]?.url).toContain("/bot123:fake/sendMessage");
    expect(calls[0]?.body).toMatchObject({ chat_id: "42", text: "olá" });
  });

  test("a 429 exposes retry_after; a 403 is a blocked chat", async () => {
    const transport = createTelegramTransport({
      token: "123:fake",
      fetch: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { text?: string };
        if (body.text === "blocked")
          return Response.json(
            {
              ok: false,
              description: "Forbidden: bot was blocked by the user",
            },
            { status: 403 },
          );
        return Response.json(
          { ok: false, parameters: { retry_after: 7 } },
          { status: 429 },
        );
      },
    });
    await expect(
      transport.send({ id: "o", address: "42", text: "blocked" }),
    ).rejects.toMatchObject({ code: "blocked" });
    await expect(
      transport.send({ id: "o", address: "42", text: "rate" }),
    ).rejects.toMatchObject({ code: "rate_limited:7" });
  });

  test("getMe reads the bot id and username; setWebhook carries the secret", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const transport = createTelegramTransport({
      token: "123:fake",
      fetch: async (url, init) => {
        calls.push({
          url: String(url),
          body: JSON.parse(String(init?.body ?? "{}")) as Record<
            string,
            unknown
          >,
        });
        if (String(url).endsWith("/getMe"))
          return Response.json({
            ok: true,
            result: { id: 123, username: "turno_bot" },
          });
        return Response.json({ ok: true, result: true });
      },
    });
    expect(await transport.getMe()).toEqual({
      id: "123",
      username: "turno_bot",
    });
    await transport.setWebhook("https://example.test/hook", "secret");
    expect(calls.at(-1)?.body).toMatchObject({
      url: "https://example.test/hook",
      secret_token: "secret",
    });
  });

  test("getUpdates sends the offset and returns the batch", async () => {
    let body: Record<string, unknown> = {};
    const transport = createTelegramTransport({
      token: "123:fake",
      fetch: async (_url, init) => {
        body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return Response.json({
          ok: true,
          result: [{ update_id: 11, message: { text: "oi" } }],
        });
      },
    });
    const updates = await transport.getUpdates(10, 1);
    expect(body).toMatchObject({ offset: 10, timeout: 1 });
    expect(updates).toHaveLength(1);
  });
});
