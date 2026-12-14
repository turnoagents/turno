/**
 * SENTINEL-815 — what the person's approval card actually renders for `servers_run_ssh`.
 *
 * The server builds an escaped copy of the command in `target` (`formatCommandForApproval`) but the
 * card body is drawn from `action.args` (`ApprovalDetails`). This renders the real component to show
 * which of the two reaches the screen.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { ApprovalDetails } from "@/components/approvals/approval-details";
import i18n from "@/i18n";
import { queryClient } from "@/query-client";

const action = {
  toolRef: "servers/servers_run_ssh",
  scope: "servers",
  botId: "bot-815",
  // The previewed args a client receives (`publicApproval` -> `approvalPreview`).
  args: {
    host: "vps.example.com",
    user: "root",
    port: 2222,
    secretName: "[private value]",
    command: "echo safe # \u202e sudo rm -rf / \u2066hidden\u2069",
  },
  // The escaped copy the server also sends, which the card body does not use.
  target:
    "ssh root@vps.example.com:2222 — echo safe # \\u202e sudo rm -rf / \\u2066hidden\\u2069",
};

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  await i18n.changeLanguage("pt-BR");
});

afterAll(async () => {
  await i18n.changeLanguage("en");
  GlobalRegistrator.unregister();
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe("SENTINEL-815 — the SSH approval card", () => {
  it("draws the command from the raw args, with bidi controls intact and no escaped copy", () => {
    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <ApprovalDetails action={action} />
      </QueryClientProvider>,
    );
    const text = container.textContent ?? "";
    expect(text).toContain("vps.example.com");
    // The person should see the controls escaped; the card renders the raw characters instead.
    expect(text).not.toContain("\u202e");
    expect(text).not.toContain("\u2066");
  });

  it("does not show the escaped target the server built for the approver", () => {
    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <ApprovalDetails action={action} />
      </QueryClientProvider>,
    );
    const text = container.textContent ?? "";
    // `\\u202e` appears only in `target`; if the card used it, this would be present.
    expect(text).not.toContain("ssh root@vps.example.com:2222");
  });
});
