import { describe, expect, test } from "bun:test";
import i18n from "@/i18n";
import { accountSwitchNotice } from "@/lib/copilot/run-fallback-notice";

/*
 * #558: the account that paid moved, and the conversation says so. The server's switch event
 * carries the model and the account; anything else (a fallback the person configured) is silent.
 *
 * The expected sentence is read from the same catalogue the screen uses, so this file does not
 * depend on which language the test bundle opens in.
 */
describe("the notice under a billing failover (#558)", () => {
  test("names the model and the account that answered", () => {
    expect(
      accountSwitchNotice({
        reason: "provider_out_of_credit",
        model: "deepseek-v4.1-flash",
        label: "DeepSeek V4.1 Flash",
        accountLabel: "OpenCode Go",
      }),
    ).toBe(
      i18n.t("The answer came from {{model}} on {{account}}.", {
        model: "DeepSeek V4.1 Flash",
        account: "OpenCode Go",
      }),
    );
  });

  test("a model outside the plan is announced like a billing switch (#553)", () => {
    expect(
      accountSwitchNotice({
        reason: "provider_model_not_in_plan",
        model: "claude-haiku-5.5",
        label: "Claude Haiku 5.5",
        accountLabel: "OpenCode Go",
      }),
    ).toBe(
      i18n.t("The answer came from {{model}} on {{account}}.", {
        model: "Claude Haiku 5.5",
        account: "OpenCode Go",
      }),
    );
  });

  test("a switch with no account named says only which model answered", () => {
    expect(
      accountSwitchNotice({
        reason: "provider_out_of_credit",
        model: "gpt-6-luna",
      }),
    ).toBe(i18n.t("The answer came from {{model}}.", { model: "gpt-6-luna" }));
  });

  test("a rate limit is announced with the provider's reason and reset (#609)", () => {
    const value = {
      reason: "provider_rate_limited",
      model: "gpt-6-luna",
      accountLabel: "OpenCode Go",
      providerName: "OpenAI",
      resetsAtMs: Date.now() + 60 * 60_000,
    };
    const notice = accountSwitchNotice(value);
    expect(notice).toContain(
      i18n.t("The answer came from {{model}} on {{account}}.", {
        model: "gpt-6-luna",
        account: "OpenCode Go",
      }),
    );
    expect(notice).toContain("OpenAI");
  });

  test("a fallback the person configured is not announced", () => {
    expect(
      accountSwitchNotice({
        reason: "provider_unavailable",
        model: "gpt-6-luna",
        accountLabel: "OpenCode Go",
      }),
    ).toBeNull();
    expect(accountSwitchNotice(undefined)).toBeNull();
    expect(accountSwitchNotice({ model: "gpt-6-luna" })).toBeNull();
  });
});
