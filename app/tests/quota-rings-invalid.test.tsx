import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QuotaRing } from "@/components/usage/quota-rings";
import type { ModelAccount } from "@/lib/accounts/catalogue";

beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());
afterEach(() => cleanup());

const needsReconnect: ModelAccount = {
  id: "acc-1",
  provider: "openai-codex",
  vendor: "openai",
  label: "ChatGPT Marina",
  kind: "subscription",
  priority: 0,
  status: "invalid",
  pausedUntil: null,
  lastError: null,
  accountIdentifier: "marina@exemplo.test",
};

function page(account: ModelAccount) {
  return render(
    <TooltipProvider>
      <QuotaRing account={account} />
    </TooltipProvider>,
  );
}

for (const status of ["invalid", "reconnect"] as const) {
  test(`a ${status} account has no ring and only the hint`, () => {
    const view = page({ ...needsReconnect, status });
    const trigger = view.getByLabelText(/Needs reconnecting/);
    // No progress arc: the dash length is zero and the arc is transparent.
    const arc = view.getByTestId("quota-progress");
    expect(arc.getAttribute("stroke-dasharray")).toBe("0 100");
    expect(arc.getAttribute("stroke")).toBe("transparent");
    fireEvent.click(trigger);
    // The old popup and its Reconnect shortcut are gone; the hint is the only surface.
    expect(view.queryByRole("link", { name: "Reconnect" })).toBeNull();
    expect(view.queryByRole("dialog")).toBeNull();
  });
}
