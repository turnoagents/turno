import { afterAll, beforeAll, expect, test } from "bun:test";
import i18n from "@/i18n";
import {
  providerRefusal,
  proxyRefusal,
  refetchCatalogueAfter,
  refusalTracker,
} from "@/lib/copilot/provider-refusal";

const expected: Record<string, string> = {
  provider_key_rejected: "recusou a chave",
  provider_sign_in_rejected: "recusou o login",
  provider_out_of_credit: "sem crédito",
  // #129 named the limit with its time: without one the sentence says the provider did not say
  // when it comes back, instead of "waiting a little" for a two-second window and a spent plan alike.
  provider_rate_limited: "O limite desta conta acabou",
  provider_model_unavailable: "modelo não está disponível",
  provider_too_many_tools: "ferramentas demais",
  provider_context_too_long: "conversa ficou longa demais",
  provider_request_too_large: "pedido ficou grande demais",
  provider_unavailable: "indisponível ou sobrecarregado",
  provider_refused: "recusou o pedido",
  model_proxy_unavailable: "acessar as suas contas",
};
beforeAll(async () => {
  await i18n.changeLanguage("pt-BR");
});
afterAll(async () => {
  await i18n.changeLanguage("en");
});
for (const [code, phrase] of Object.entries(expected))
  test(`CUSTOM ${code} renders its Portuguese refusal`, () => {
    const tracker = refusalTracker();
    tracker.onCustom({
      name: "openbot.error",
      value: { code, providerName: "Exemplo" },
    });
    const refusal = tracker.take();
    expect(refusal?.message).toContain(phrase);
    expect(refusal?.message).toContain("Exemplo");
    expect(refusal?.accounts).toBe(
      [
        "provider_key_rejected",
        "provider_sign_in_rejected",
        "model_proxy_unavailable",
      ].includes(code),
    );
    expect(tracker.take()).toBeNull();
  });
test("unknown and unrelated events leave the server message available as fallback", () => {
  const tracker = refusalTracker();
  tracker.onCustom({ name: "openbot.error", value: { code: "new_code" } });
  expect(tracker.take()).toBeNull();
  tracker.onCustom({
    name: "unrelated",
    value: { code: "provider_key_rejected" },
  });
  expect(tracker.take()).toBeNull();
  expect(providerRefusal(null)).toBeNull();
});
test("starting a new run clears a preceding failure", () => {
  const tracker = refusalTracker();
  tracker.onCustom({
    name: "openbot.error",
    value: { code: "provider_key_rejected" },
  });
  tracker.reset();
  expect(tracker.take()).toBeNull();
});

test("a provider the server could not name is never printed as English prose (#545)", () => {
  /*
   * The dogfood report read "Provedor: Your model provider. Este modelo não está no plano da sua
   * conta." on a Portuguese screen. "Your model provider" is the server's placeholder for a
   * provider it could not identify — data, and English — so the app drops it and keeps the sentence
   * that says what to do.
   */
  const tracker = refusalTracker();
  tracker.onCustom({
    name: "openbot.error",
    value: {
      code: "provider_model_not_in_plan",
      providerName: "Your model provider",
    },
  });
  const refusal = tracker.take();
  expect(refusal?.message).toBe(
    "Este modelo não está no plano da sua conta. Escolha outro modelo ou faça upgrade do plano em Contas de IA.",
  );
  expect(refusal?.message).not.toContain("Provedor:");
  expect(refusal?.message).not.toContain("Your model provider");
});

test("a provider with a name still leads the sentence (#545)", () => {
  const tracker = refusalTracker();
  tracker.onCustom({
    name: "openbot.error",
    value: { code: "provider_model_not_in_plan", providerName: "OpenAI" },
  });
  expect(tracker.take()?.message).toStartWith("Provedor: OpenAI. ");
});

test("run POST proxy refusal is translated by code, with an accounts link", () => {
  const result = proxyRefusal(
    new Error(
      'REST run request failed: {"error":"model_proxy_unavailable","message":"fallback"}',
    ),
  );
  expect(result?.message).toContain("acessar as suas contas");
  expect(result?.accounts).toBe(true);
  expect(
    proxyRefusal(new Error('REST run request failed: {"error":"another"}')),
  ).toBeNull();
});

test("a replayed CUSTOM followed by RUN_ERROR uses the refusal without changing the event", async () => {
  const { followLastRun } = await import("@/lib/copilot/stopped-turn");
  let handlers: Record<string, (args: never) => void> = {};
  const agent = {
    subscribe: (value: typeof handlers) => {
      handlers = value;
      return { unsubscribe() {} };
    },
  };
  const replay = followLastRun(agent as never);
  handlers.onRunStartedEvent?.({} as never);
  handlers.onCustomEvent?.({
    event: {
      name: "openbot.error",
      value: { code: "provider_key_rejected", providerName: "Exemplo" },
    },
  } as never);
  const event = {
    message: "server fallback",
    code: "OPENBOT_MODEL_AUTH_REQUIRED",
  };
  handlers.onRunErrorEvent?.({ event } as never);
  expect(replay.failure()).toContain("recusou a chave");
  expect(replay.accounts()).toBe(true);
  expect(event.code).toBe("OPENBOT_MODEL_AUTH_REQUIRED");
  replay.stop();
});

test("a plan refusal makes the picker read the catalogue again, in the same session (#381 N4)", () => {
  /*
   * THE DEFECT. The server had already written the cooldown; the menu drew its old answer until the
   * page was reloaded, so in the session that was refused the refused model still looked choosable.
   */
  expect(
    refetchCatalogueAfter({
      code: "provider_model_not_in_plan",
      message: "",
      accounts: false,
    }),
  ).toBe(true);
  // No other refusal proves anything about a model, so none of them re-reads the listing.
  for (const code of [
    "provider_unavailable",
    "provider_rate_limited",
    "provider_out_of_credit",
    "provider_key_rejected",
  ])
    expect(refetchCatalogueAfter({ code, message: "", accounts: false })).toBe(
      false,
    );
  expect(refetchCatalogueAfter(null)).toBe(false);
});
