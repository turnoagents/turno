import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import {
  createWhatsAppCloudTransport,
  parseCloudWebhook,
  verifyCloudSignature,
} from "../src/delivery/whatsapp-cloud";

const APP_SECRET = "fake-app-secret-do-not-print";

function signed(body: string): string {
  return `sha256=${createHmac("sha256", APP_SECRET).update(body).digest("hex")}`;
}

function webhook(
  over: { type?: string; text?: string; status?: boolean } = {},
) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "waba-1",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: {
                display_phone_number: "555100000000",
                phone_number_id: "phone-1",
              },
              contacts: [
                { profile: { name: "Cliente" }, wa_id: "5551999999999" },
              ],
              ...(over.status
                ? { statuses: [{ id: "wamid.1", status: "delivered" }] }
                : {
                    messages: [
                      {
                        from: "5551999999999",
                        id: "wamid.1",
                        timestamp: "1762948800",
                        type: over.type ?? "text",
                        ...(over.type === undefined
                          ? { text: { body: over.text ?? "oi" } }
                          : {}),
                      },
                    ],
                  }),
            },
          },
        ],
      },
    ],
  };
}

describe("WhatsApp Cloud", () => {
  test("the signature is computed over the raw body and refuses a wrong one", () => {
    const body = JSON.stringify(webhook());
    expect(
      verifyCloudSignature({
        rawBody: body,
        signature: signed(body),
        appSecret: APP_SECRET,
      }),
    ).toBe(true);
    expect(
      verifyCloudSignature({
        rawBody: `${body} `,
        signature: signed(body),
        appSecret: APP_SECRET,
      }),
    ).toBe(false);
    expect(
      verifyCloudSignature({
        rawBody: body,
        signature: null,
        appSecret: APP_SECRET,
      }),
    ).toBe(false);
  });

  test("parses text, keeps the profile name, and ignores statuses", () => {
    const parsed = parseCloudWebhook(webhook({ text: "olá" }));
    expect(parsed.phoneNumberId).toBe("phone-1");
    expect(parsed.wabaId).toBe("waba-1");
    expect(parsed.messages).toEqual([
      {
        wamid: "wamid.1",
        from: "5551999999999",
        timestamp: "1762948800",
        type: "text",
        text: "olá",
        displayName: "Cliente",
      },
    ]);
    expect(parseCloudWebhook(webhook({ status: true })).messages).toEqual([]);
  });

  test("media arrives with an empty text so the ingress can answer the fixed sentence", () => {
    const parsed = parseCloudWebhook(webhook({ type: "image" }));
    expect(parsed.messages[0]?.text).toBe("");
    expect(parsed.messages[0]?.type).toBe("image");
  });

  test("a text send posts to the phone number id and returns the wamid", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const transport = createWhatsAppCloudTransport({
      phoneNumberId: "phone-1",
      accessToken: "fake-token",
      fetch: async (url, init) => {
        calls.push({ url: String(url), init });
        return Response.json({ messages: [{ id: "wamid.out" }] });
      },
    });
    const result = await transport.send({
      id: "out",
      address: "+5551999999999",
      text: "olá",
    });
    expect(result).toEqual({ id: "wamid.out", status: "queued" });
    expect(calls[0]?.url).toContain("/phone-1/messages");
    expect(JSON.parse(String(calls[0]?.init?.body))).toMatchObject({
      messaging_product: "whatsapp",
      to: "5551999999999",
      type: "text",
      text: { body: "olá" },
    });
  });

  test("a template send carries the approved name and language", async () => {
    let body: Record<string, unknown> = {};
    const transport = createWhatsAppCloudTransport({
      phoneNumberId: "phone-1",
      accessToken: "fake-token",
      fetch: async (_url, init) => {
        body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return Response.json({ messages: [{ id: "wamid.t" }] });
      },
    });
    await transport.send({
      id: "out",
      address: "+5551999999999",
      text: "",
      template: { name: "boas_vindas", language: "pt_BR" },
    });
    expect(body).toMatchObject({
      type: "template",
      template: { name: "boas_vindas", language: { code: "pt_BR" } },
    });
  });

  test("Meta's 131047 becomes WINDOW_CLOSED, not a generic HTTP error", async () => {
    const transport = createWhatsAppCloudTransport({
      phoneNumberId: "phone-1",
      accessToken: "fake-token",
      fetch: async () =>
        Response.json(
          { error: { code: 131047, message: "24h window closed" } },
          { status: 400 },
        ),
    });
    await expect(
      transport.send({ id: "out", address: "+55", text: "olá" }),
    ).rejects.toMatchObject({
      name: "DeliveryProviderError",
      provider: "WhatsAppCloud",
      code: "WINDOW_CLOSED",
    });
  });

  test("checkPhoneNumber reads the display number without returning the token", async () => {
    const seen: string[] = [];
    const transport = createWhatsAppCloudTransport({
      phoneNumberId: "phone-1",
      accessToken: "fake-token",
      fetch: async (_url, init) => {
        seen.push(new Headers(init?.headers).get("authorization") ?? "");
        return Response.json({
          display_phone_number: "+55 51 0000-0000",
          quality_rating: "GREEN",
        });
      },
    });
    const check = await transport.checkPhoneNumber();
    expect(check).toEqual({
      displayPhoneNumber: "+55 51 0000-0000",
      qualityRating: "GREEN",
    });
    expect(seen[0]).toBe("Bearer fake-token");
  });
});
