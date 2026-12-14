import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import i18n from "@/i18n";
import { providerRefusal, proxyRefusal } from "@/lib/copilot/provider-refusal";
import { settleReactWork } from "./settle-react-work";

/**
 * A spending refusal is an Aviso chosen by the server's code. A provider's own “spending limit”
 * (out of credit) is a different fact and keeps the compact error line.
 */
beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
  await i18n.changeLanguage("en");
});

test("the stable spending code becomes the Aviso", () => {
  const { container } = render(
    <ChatTranscript
      messages={[]}
      stopped="Esta tarefa parou porque chegou ao limite de gasto de US$ 2,50."
      stoppedCode="spending_limit_run"
      threadId="t"
    />,
  );
  expect(container.querySelector('[data-slot="aviso"]')).not.toBeNull();
});

test("a provider's out-of-credit message keeps the ordinary line", () => {
  const { container, queryByTestId } = render(
    <ChatTranscript
      messages={[]}
      stopped="The AI account is out of credit or reached its spending limit."
      stoppedCode="provider_out_of_credit"
      threadId="t"
    />,
  );
  expect(queryByTestId("transcript-stopped")).not.toBeNull();
  expect(container.querySelector('[data-slot="aviso"]')).toBeNull();
});

test("the refusal carries the code and a localized amount", async () => {
  await i18n.changeLanguage("pt-BR");
  const refusal = providerRefusal({
    code: "spending_limit_month",
    limitMicroUsd: 2_500_000,
  });
  expect(refusal?.code).toBe("spending_limit_month");
  expect(refusal?.message).toContain("limite de gasto do mês");
  expect(refusal?.message).toContain("US$");
  const provider = providerRefusal({ code: "provider_out_of_credit" });
  expect(provider?.code).toBe("provider_out_of_credit");
});

test("a month refusal in the 402 body becomes the coded Aviso", async () => {
  await i18n.changeLanguage("pt-BR");
  const refusal = proxyRefusal(
    new Error(
      'HTTP 402: {"error":"budget_exceeded","code":"spending_limit_month","scope":"monthly","limitMicroUsd":2500000,"message":"raw"}',
    ),
  );
  expect(refusal?.code).toBe("spending_limit_month");
  expect(refusal?.message).toContain("limite de gasto do mês");
  expect(refusal?.message).toContain("US$");
});

test("an out-of-credit provider message is not a spending code", () => {
  const refusal = providerRefusal({
    code: "provider_out_of_credit",
    message: "reached its spending limit",
  });
  expect(refusal?.code).toBe("provider_out_of_credit");
  expect(refusal?.code?.startsWith("spending_limit_")).toBe(false);
});
