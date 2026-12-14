import { describe, expect, test } from "bun:test";
import * as webpush from "web-push";
import { DeliveryProviderError } from "../src/delivery/types";
import {
  createWebPushTransport,
  isAllowedWebPushEndpoint,
  webPushNotice,
  webPushUrl,
} from "../src/delivery/web-push";

const subscription = {
  endpoint: "https://fcm.googleapis.com/fcm/send/abc",
  p256dh: "p256dh-key",
  auth: "auth-key",
};

describe("the push service allowlist", () => {
  test.each([
    "https://fcm.googleapis.com/fcm/send/abc",
    "https://jmt17.google.com/fcm/send/abc",
    "https://updates.push.services.mozilla.com/wpush/v2/abc",
    "https://web.push.apple.com/abc",
    "https://db5.notify.windows.com/w/?token=abc",
  ])("accepts %s", (endpoint) => {
    expect(isAllowedWebPushEndpoint(endpoint)).toBe(true);
  });

  test.each([
    "http://fcm.googleapis.com/fcm/send/abc",
    "https://localhost/push",
    "https://169.254.169.254/latest/meta-data",
    "https://10.0.0.1/push",
    "https://fcm.googleapis.com.evil.tld/fcm/send/abc",
    "https://fcm.googleapis.com:8443/fcm/send/abc",
    "https://user:pass@fcm.googleapis.com/fcm/send/abc",
  ])("refuses %s", (endpoint) => {
    expect(isAllowedWebPushEndpoint(endpoint)).toBe(false);
  });

  test("the transport refuses before calling the push service", async () => {
    let called = false;
    const transport = createWebPushTransport({
      publicKey: "public",
      privateKey: "private",
      subject: "mailto:push@example.test",
      send: async () => {
        called = true;
        return { statusCode: 201, body: "", headers: {} };
      },
    });
    await expect(
      transport.send({
        subscription: { ...subscription, endpoint: "https://127.0.0.1/push" },
        title: "Turno",
        body: "Needs you",
        channelId: "channel-1",
        kind: "reply",
      }),
    ).rejects.toMatchObject({ code: "push_endpoint_not_allowed" });
    expect(called).toBe(false);
  });
});

describe("the push notice words", () => {
  test("a reply in Portuguese is the Bot's name and a summary", () => {
    expect(
      webPushNotice({ kind: "reply", botName: "Ana", locale: "pt-BR" }),
    ).toEqual({ title: "Ana", body: "Respondeu na conversa" });
  });

  test("a question in English says it needs the person", () => {
    expect(
      webPushNotice({ kind: "question", botName: "Ana", locale: "en" }),
    ).toEqual({ title: "Ana", body: "Needs you" });
  });

  test("without a Bot name the title falls back to Turno", () => {
    expect(webPushNotice({ kind: "attention" })).toEqual({
      title: "Turno",
      body: "Precisa de você",
    });
  });
});

describe("a web push notice", () => {
  test("carries the same title and body, and the web path of the conversation", async () => {
    const sent: {
      subscription: webpush.PushSubscription;
      payload: string;
      options: webpush.RequestOptions;
    }[] = [];
    const transport = createWebPushTransport({
      publicKey: "public",
      privateKey: "private",
      subject: "mailto:push@example.test",
      send: async (sub, payload, options) => {
        sent.push({
          subscription: sub,
          payload: String(payload ?? ""),
          options: options ?? {},
        });
        return { statusCode: 201, body: "", headers: {} };
      },
    });
    await transport.send({
      subscription,
      title: "Turno",
      body: "The answer is ready.",
      channelId: "channel 1",
      kind: "reply",
      requestId: "request-1",
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.subscription).toEqual({
      endpoint: subscription.endpoint,
      keys: { p256dh: subscription.p256dh, auth: subscription.auth },
    });
    expect(JSON.parse(sent[0]?.payload ?? "{}")).toEqual({
      title: "Turno",
      body: "The answer is ready.",
      url: "/channel/channel%201?requestId=request-1",
      kind: "reply",
      tag: "openbot-channel 1",
    });
    expect(sent[0]?.options.vapidDetails).toEqual({
      subject: "mailto:push@example.test",
      publicKey: "public",
      privateKey: "private",
    });
    expect(sent[0]?.options.TTL).toBe(3600);
  });

  test("a ping opens the Needs you list rather than one conversation", () => {
    expect(webPushUrl({ channelId: "channel-1", kind: "attention" })).toBe(
      "/bots",
    );
  });

  test("404 and 410 mean the subscription is gone", async () => {
    for (const statusCode of [404, 410]) {
      const transport = createWebPushTransport({
        publicKey: "public",
        privateKey: "private",
        subject: "mailto:push@example.test",
        send: async () => {
          throw new webpush.WebPushError(
            "gone",
            statusCode,
            {},
            "",
            subscription.endpoint,
          );
        },
      });
      try {
        await transport.send({
          subscription,
          title: "Turno",
          body: "Body",
          channelId: "channel-1",
          kind: "reply",
        });
        throw new Error("expected the send to fail");
      } catch (error) {
        expect(error).toBeInstanceOf(DeliveryProviderError);
        expect((error as DeliveryProviderError).code).toBe("subscription_gone");
        expect((error as DeliveryProviderError).uncertain).toBe(false);
      }
    }
  });

  test("a push service error is uncertain when it may have accepted the send", async () => {
    const transport = createWebPushTransport({
      publicKey: "public",
      privateKey: "private",
      subject: "mailto:push@example.test",
      send: async () => {
        throw new webpush.WebPushError(
          "server",
          503,
          {},
          "",
          subscription.endpoint,
        );
      },
    });
    try {
      await transport.send({
        subscription,
        title: "Turno",
        body: "Body",
        channelId: "channel-1",
        kind: "reply",
      });
      throw new Error("expected the send to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(DeliveryProviderError);
      expect((error as DeliveryProviderError).code).toBe("HTTP_503");
      expect((error as DeliveryProviderError).uncertain).toBe(true);
    }
  });
});
