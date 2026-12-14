import { expect, test } from "bun:test";
import { createDeliveryRouter } from "../src/delivery/router";
import {
  type DeliveryBinding,
  type DeliveryInbox,
  type DeliveryOutbox,
  DeliveryProviderError,
  type WebPushSubscription,
} from "../src/delivery/types";

const scope = {
  ownerUserId: "owner",
  channelId: "channel",
  agentId: "bot",
  threadId: "canonical",
};
const binding: DeliveryBinding = {
  ...scope,
  id: "binding",
  transport: "slack",
  realm: "T",
  identity: "U",
  address: "D",
  enabled: true,
};
function fixture(
  override: Partial<DeliveryBinding> = {},
  turnHook?: (router: ReturnType<typeof createDeliveryRouter>) => Promise<void>,
  allowBinding?: () => Promise<boolean>,
  web?: {
    subscription: WebPushSubscription;
    removed: string[];
    fail?: DeliveryProviderError;
  },
) {
  const ownedBinding = { ...binding, ...override };
  const inbox: DeliveryInbox = {
    ...scope,
    id: "in",
    bindingId: "binding",
    source: "slack",
    externalId: "event",
    text: "Hi",
    state: "queued",
    error: null,
  };
  const outbound: DeliveryOutbox = {
    ...scope,
    id: "out",
    bindingId: "binding",
    deviceId: null,
    transport: "slack",
    text: "Reply",
    kind: "reply",
    requestId: null,
    state: "queued",
    error: null,
    providerId: null,
  };
  const offered: unknown[] = [];
  const statuses: unknown[] = [];
  const calls: unknown[] = [];
  const webSent: unknown[] = [];
  let live = true;
  const store = {
    findBinding: async (
      _source: string,
      realm: string,
      identity: string,
      address?: string,
    ) =>
      realm === ownedBinding.realm &&
      identity === ownedBinding.identity &&
      (!address || address === ownedBinding.address)
        ? ownedBinding
        : null,
    binding: async () => ownedBinding,
    bindingsFor: async () => [ownedBinding],
    bindingsByUse: async () => [ownedBinding],
    checkInConversations: async () => [],
    devices: async () => [],
    webSubscriptions: async () => (web ? [web.subscription] : []),
    webSubscription: async (id: string) =>
      web?.subscription.id === id ? web.subscription : null,
    removeWebSubscription: async (_owner: string, id: string) => {
      web?.removed.push(id);
    },
    offerInbox: async (input: unknown) => {
      offered.push(input);
      return { queued: true, id: "in" };
    },
    inbox: async () => inbox,
    setInbox: async (_id: string, state: string, error?: string | null) => {
      statuses.push({ state, error });
    },
    offerOutbox: async (input: unknown) => {
      offered.push(input);
      return outbound;
    },
    outbox: async () => outbound,
    startOutbox: async () => outbound,
    setOutbox: async (
      _id: string,
      state: string,
      error?: string | null,
      providerId?: string,
    ) => {
      statuses.push({ state, error, providerId });
    },
    offerReceipt: async () => {},
    removeDevice: async () => {},
    device: async () => null,
    recordInbox: async (input: Record<string, unknown>) => {
      offered.push({ recorded: input });
      return input.externalId === "seen" ? null : { ...inbox, id: "in2" };
    },
    setSmsOptOut: async (...input: unknown[]) => {
      calls.push({ optOut: input });
      return [{ id: "binding", ownerUserId: "owner", channelId: "channel" }];
    },
    botIdentity: async (agentId: string) => ({ agentId, name: "Research Bot" }),
  };
  const queue = {
    claim: async ({ kind }: { kind: string }) => [
      {
        kind,
        key: kind === "delivery.inbound" ? "in" : "out",
        payload: {},
        attempts: 1,
      },
    ],
    renew: async () => live,
    finish: async () => true,
    release: async () => true,
  };
  const router = createDeliveryRouter({
    store,
    queue,
    owner: "worker",
    authoriseScope: async () => live,
    ...(allowBinding ? { allowBinding } : {}),
    scopeFor: async () => null,
    runTurn: async (input) => {
      calls.push(input);
      await turnHook?.(router);
      return { replyText: "Reply" };
    },
    providers: {
      slack: {
        send: async (input) => {
          calls.push(input);
          return { id: "ts", status: "sent" };
        },
      },
      ...(web
        ? {
            webPush: {
              send: async (input) => {
                webSent.push(input);
                if (web.fail) throw web.fail;
                return { id: "", status: "accepted" as const };
              },
            },
          }
        : {}),
    },
  });
  return {
    router,
    store,
    queue,
    inbox,
    outbound,
    offered,
    statuses,
    calls,
    webSent,
    revoke: () => {
      live = false;
    },
  };
}
test("a paused connection cannot queue, run, or send", async () => {
  const f = fixture({}, undefined, async () => false);
  expect(
    await f.router.receive({
      source: "slack",
      realm: "T",
      identity: "U",
      externalId: "e",
      text: "hi",
    }),
  ).toEqual({ queued: false });
  expect(
    (
      await f.router.converse({
        transport: "slack",
        realm: "T",
        identity: "U",
        externalId: "e",
        text: "hi",
        signal: new AbortController().signal,
      })
    ).kind,
  ).toBe("unbound");
  await f.router.sweep("delivery.inbound");
  await f.router.sweep("delivery.outbound");
  expect(f.calls).toHaveLength(0);
  expect(
    f.statuses.some((entry) => (entry as { state: string }).state === "failed"),
  ).toBe(true);
});
test("verified identity resolves canonical scope and suppresses echoes", async () => {
  const f = fixture();
  expect(
    await f.router.receive({
      source: "sms",
      realm: "T",
      identity: "U",
      address: "D",
      externalId: "e",
      text: "Hi",
      echo: true,
    }),
  ).toEqual({ queued: false });
  expect(f.offered).toHaveLength(0);
  await f.router.receive({
    source: "sms",
    realm: "T",
    identity: "U",
    address: "D",
    externalId: "e",
    text: "Hi",
  });
  expect(f.offered[0]).toMatchObject({
    ...scope,
    source: "sms",
    bindingId: "binding",
  });
});
test("queue invokes selected Bot and original conversation, emits durable async reply", async () => {
  const f = fixture();
  await f.router.sweep("delivery.inbound");
  expect(f.calls[0]).toMatchObject({ ...scope, runId: "in", text: "Hi" });
  expect(f.offered[0]).toMatchObject({
    ...scope,
    bindingId: "binding",
    transport: "slack",
    text: "Reply",
    kind: "reply",
  });
  expect(f.statuses.at(-1)).toMatchObject({ state: "sent" });
});
test("a turn knows where its message was written, so its surface can be told", async () => {
  const queued = fixture();
  await queued.router.sweep("delivery.inbound");
  const native = fixture();
  native.inbox.source = "native";
  await native.router.sweep("delivery.inbound");
  const paired = fixture();
  await paired.router.converse({
    transport: "teams",
    realm: "T",
    identity: "U",
    externalId: "m1",
    text: "Hi",
    signal: new AbortController().signal,
  });
  expect(
    [queued, native, paired].map(
      (f) => (f.calls[0] as { source?: unknown }).source,
    ),
  ).toEqual(["slack", "native", "teams"]);
});
test("revoked source ownership and lost lease cannot execute turns or sends", async () => {
  const f = fixture();
  f.revoke();
  await f.router.sweep("delivery.inbound");
  await f.router.sweep("delivery.outbound");
  expect(f.calls).toHaveLength(0);
});
test("uncertain recovered outbound is never silently resent", async () => {
  const f = fixture();
  f.outbound.state = "running";
  f.store.startOutbox = async () => null;
  await f.router.sweep("delivery.outbound");
  expect(f.calls).toHaveLength(0);
  expect(f.statuses).toContainEqual({
    state: "unknown",
    error:
      "Previous delivery stopped after sending began; inspect provider history before retrying.",
    providerId: undefined,
  });
});
test("provider refusal persists failure while uncertain network persists unknown", async () => {
  const f = fixture();
  const router = createDeliveryRouter({
    store: f.store,
    queue: f.queue,
    owner: "w",
    authoriseScope: async () => true,
    scopeFor: async () => null,
    runTurn: async () => ({ replyText: "" }),
    providers: {
      slack: {
        send: async () => {
          throw new DeliveryProviderError("Slack", "network_error", true);
        },
      },
    },
  });
  await router.sweep("delivery.outbound");
  expect(f.statuses.at(-1)).toMatchObject({
    state: "unknown",
    error: "Slack delivery failed (network_error).",
  });
});

test("paired chat turn runs inline, is recorded once, and keeps its own approvals and questions", async () => {
  const f = fixture({}, async (router) => {
    await router.notify(scope, {
      id: "a1",
      text: "asks for approval",
      kind: "approval",
      requestId: "a1",
    });
    await router.notify(scope, {
      id: "q1",
      text: "Bot asks: which repo?",
      kind: "question",
      requestId: "q1",
    });
  });
  const result = await f.router.converse({
    transport: "slack",
    realm: "T",
    identity: "U",
    externalId: "m1",
    text: "Hi",
    signal: new AbortController().signal,
  });
  expect(result).toMatchObject({
    kind: "waiting",
    inboxId: "in2",
    replyText: "Reply",
    extras: {
      approvals: ["a1"],
      questions: [{ id: "q1", text: "Bot asks: which repo?" }],
    },
  });
  expect(f.calls[0]).toMatchObject({ ...scope, runId: "in2", text: "Hi" });
  // Neither the approval nor the question became a second, proactive Slack message.
  expect(f.offered.filter((o) => (o as { kind?: string }).kind)).toHaveLength(
    0,
  );
  expect(f.statuses.at(-1)).toMatchObject({ state: "sent" });
  // Once the turn ends, notifications go through the outbox again.
  await f.router.notify(scope, { id: "r", text: "Later", kind: "question" });
  expect(f.offered.at(-1)).toMatchObject({
    kind: "question",
    transport: "slack",
  });
  expect(
    await f.router.converse({
      transport: "slack",
      realm: "T",
      identity: "U",
      externalId: "seen",
      text: "Hi",
      signal: new AbortController().signal,
    }),
  ).toMatchObject({ kind: "duplicate" });
  expect(
    await f.router.converse({
      transport: "slack",
      realm: "T",
      identity: "STRANGER",
      externalId: "m2",
      text: "Hi",
      signal: new AbortController().signal,
    }),
  ).toEqual({ kind: "unbound" });
  expect(f.calls).toHaveLength(1);
});
test("a suspended governed turn reports its pending approval", async () => {
  const f = fixture();
  const suspended = Object.assign(new Error("waiting"), {
    name: "HeadlessToolSuspension",
    waiting: { kind: "approval", approvalId: "a9", requestId: "a9" },
  });
  const router = createDeliveryRouter({
    store: f.store,
    queue: f.queue,
    owner: "w",
    authoriseScope: async () => true,
    scopeFor: async () => null,
    runTurn: async () => {
      throw suspended;
    },
    providers: {},
  });
  expect(
    await router.converse({
      transport: "slack",
      realm: "T",
      identity: "U",
      externalId: "m3",
      text: "go",
      signal: new AbortController().signal,
    }),
  ).toMatchObject({ kind: "waiting", extras: { approvals: ["a9"] } });
  expect(f.statuses.at(-1)).toMatchObject({ state: "accepted" });
});
test("chat sends carry the Bot's identity; SMS after STOP is recorded opted out, not sent", async () => {
  const f = fixture();
  await f.router.sweep("delivery.outbound");
  expect(f.calls[0]).toMatchObject({
    address: "D",
    transport: "slack",
    sender: { agentId: "bot", name: "Research Bot" },
  });
  const sms = fixture({ transport: "sms", optedOutAt: new Date() });
  sms.outbound.transport = "sms";
  await sms.router.sweep("delivery.outbound");
  expect(sms.calls).toHaveLength(0);
  expect(sms.statuses.at(-1)).toMatchObject({ state: "opted_out" });
  expect(
    await sms.router.receive({
      source: "sms",
      realm: "T",
      identity: "U",
      externalId: "x",
      text: "hello",
    }),
  ).toEqual({ queued: false });
  const refused = fixture({ transport: "sms" });
  refused.outbound.transport = "sms";
  const router = createDeliveryRouter({
    store: refused.store,
    queue: refused.queue,
    owner: "w",
    authoriseScope: async () => true,
    scopeFor: async () => null,
    runTurn: async () => ({ replyText: "" }),
    audit: async (event) => {
      refused.calls.push({ audit: event });
    },
    providers: {
      sms: {
        send: async () => {
          throw new DeliveryProviderError("Twilio", "21610");
        },
      },
    },
  });
  await router.sweep("delivery.outbound");
  expect(refused.calls).toContainEqual({ optOut: ["T", "U", true] });
  expect(refused.calls).toContainEqual({
    audit: {
      ownerUserId: "owner",
      channelId: "channel",
      id: "binding",
      kind: "sms_opt_out",
      state: "opted_out",
    },
  });
  expect(refused.statuses.at(-1)).toMatchObject({ state: "opted_out" });
});

test("the person's update routing decides which transports carry each kind", async () => {
  const f = fixture();
  const devices = [
    {
      id: "d1",
      ownerUserId: "owner",
      token: "t",
      projectId: "p",
      platform: "ios" as const,
      enabled: true,
    },
  ];
  f.store.devices = async () => devices;
  const kinds: string[] = [];
  const router = createDeliveryRouter({
    store: f.store,
    queue: f.queue,
    owner: "w",
    authoriseScope: async () => true,
    scopeFor: async () => null,
    runTurn: async () => ({ replyText: "" }),
    providers: {},
    routeFor: async ({ kind }) => {
      kinds.push(kind);
      return {
        kind: kind === "reply" ? "progress" : "question",
        notify: true,
        allows: (transport) =>
          kind === "reply" ? transport === "push" : transport === "slack",
      };
    },
  });
  await router.notify(scope, { id: "r1", text: "progress", kind: "reply" });
  await router.notify(scope, { id: "q1", text: "question", kind: "question" });
  expect(kinds).toEqual(["reply", "question"]);
  expect(
    f.offered.map((row) => {
      const r = row as { kind: string; transport: string };
      return `${r.kind}:${r.transport}`;
    }),
  ).toEqual(["reply:push", "question:slack"]);
});
test("a reply push carries the Bot's name and a summary, never the reply text", async () => {
  const web = {
    subscription: {
      id: "web-1",
      ownerUserId: "owner",
      endpoint: "https://fcm.googleapis.com/fcm/send/abc",
      p256dh: "p256dh-key",
      auth: "auth-key",
      createdAt: new Date(0),
      updatedAt: new Date(0),
    },
    removed: [] as string[],
  };
  const f = fixture({}, undefined, undefined, web);
  Object.assign(f.outbound, {
    transport: "push",
    bindingId: null,
    deviceId: null,
    webSubscriptionId: "web-1",
    kind: "reply",
    text: "The whole secret answer",
    requestId: "request-1",
  });
  await f.router.sweep("delivery.outbound");
  expect(f.webSent).toEqual([
    expect.objectContaining({
      title: "Research Bot",
      body: "Respondeu na conversa",
      channelId: "channel",
      kind: "reply",
      requestId: "request-1",
    }),
  ]);
  expect(JSON.stringify(f.webSent)).not.toContain("secret answer");
});

test("the outbox row offered for a push holds the summary, not the reply", async () => {
  const web = {
    subscription: {
      id: "web-1",
      ownerUserId: "owner",
      endpoint: "https://fcm.googleapis.com/fcm/send/abc",
      p256dh: "p256dh-key",
      auth: "auth-key",
      createdAt: new Date(0),
      updatedAt: new Date(0),
    },
    removed: [] as string[],
  };
  const f = fixture({}, undefined, undefined, web);
  await f.router.notify(scope, {
    id: "r1",
    text: "The whole secret answer",
    kind: "reply",
  });
  const pushRow = f.offered.find(
    (row) => (row as { transport?: string }).transport === "push",
  );
  expect(pushRow).toMatchObject({
    transport: "push",
    text: "Respondeu na conversa",
  });
});

test("a 410 from the browser's push service removes the subscription", async () => {
  const web = {
    subscription: {
      id: "web-1",
      ownerUserId: "owner",
      endpoint: "https://push.example.test/abc",
      p256dh: "p256dh-key",
      auth: "auth-key",
      createdAt: new Date(0),
      updatedAt: new Date(0),
    },
    removed: [] as string[],
    fail: new DeliveryProviderError("WebPush", "subscription_gone"),
  };
  const f = fixture({}, undefined, undefined, web);
  Object.assign(f.outbound, {
    transport: "push",
    bindingId: null,
    deviceId: null,
    webSubscriptionId: "web-1",
    kind: "reply",
    text: "Hi",
  });
  await f.router.sweep("delivery.outbound");
  expect(web.removed).toEqual(["web-1"]);
  expect(f.statuses.at(-1)).toMatchObject({ state: "failed" });
});
