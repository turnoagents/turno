import { expect, mock, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";

/*
 * #317: a ring is never an empty circle. Every provider whose quota is read wears its owner's own
 * mark, whichever of its names the server used (`opencode-go` for the plan, `opencode` for the
 * file). Bun cannot run Vite's `import.meta.glob`, so the mark lookup is the real folder: a mark
 * exists exactly when its file does.
 */
const marks = join(import.meta.dir, "../../shared/marks");
mock.module("@/lib/marks", () => ({
  markFor: (id: string | null | undefined) =>
    id && existsSync(join(marks, `${id}.svg`))
      ? "data:image/svg+xml;utf8,<svg/>"
      : null,
}));
const { TooltipProvider } = await import("../src/components/ui/tooltip");
const { QUOTA_PROVIDERS, QuotaRing } = await import(
  "../src/components/usage/quota-rings"
);
const { accountMarkId } = await import("../src/lib/accounts/catalogue");
type ModelAccount = import("../src/lib/accounts/catalogue").ModelAccount;

/** The vendor each plan account carries, as the accounts list sends it. */
const VENDOR_OF: Record<string, string> = {
  "openai-codex": "openai",
  "claude-code": "anthropic",
  "opencode-go": "opencode-go",
  commandcode: "commandcode",
  "commandcode-anthropic": "commandcode-anthropic",
};

const account = (provider: string): ModelAccount => ({
  id: `acc-${provider}`,
  provider,
  vendor: VENDOR_OF[provider] ?? provider,
  label: provider,
  kind: "subscription",
  priority: 0,
  status: "ok",
  pausedUntil: null,
  lastError: null,
  accountIdentifier: null,
});

test("every provider whose usage is read has an official mark file in shared/marks", () => {
  expect(Object.keys(VENDOR_OF).sort()).toEqual([...QUOTA_PROVIDERS].sort());
  for (const provider of QUOTA_PROVIDERS) {
    const id = accountMarkId(VENDOR_OF[provider]);
    expect(id, provider).not.toBeNull();
    expect(existsSync(join(marks, `${id}.svg`)), provider).toBe(true);
  }
});

test("a ring wears the mark, never an empty circle", () => {
  for (const provider of QUOTA_PROVIDERS) {
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <QuotaRing account={account(provider)} />
      </TooltipProvider>,
    );
    expect(html, provider).toContain("<img");
  }
});

test("the plan's provider id and the brand's file name find the same OpenCode mark", () => {
  expect(accountMarkId("opencode-go")).toBe("opencode");
  expect(accountMarkId("opencode")).toBe("opencode");
  expect(accountMarkId("unknown-provider")).toBeNull();
});

/*
 * #376, D14: in the conversation's header the model button sits beside these rings and already
 * wears the provider's mark. With one account the ring drew the same logo twice, side by side; with
 * more than one, the mark is what tells the rings apart, so it stays.
 */
test("a header ring wears no mark when it is the only one", () => {
  const html = renderToStaticMarkup(
    <TooltipProvider>
      <QuotaRing account={account("opencode-go")} compact showMark={false} />
    </TooltipProvider>,
  );
  expect(html).not.toContain("<img");
  // The arcs are still there: the ring is not an empty circle.
  expect(html).toContain("stroke-dasharray");
});

test("a header ring keeps its mark when there is another to tell it apart from", () => {
  const html = renderToStaticMarkup(
    <TooltipProvider>
      <QuotaRing
        account={account("opencode-go")}
        compact
        emphasis="active"
        showMark
      />
    </TooltipProvider>,
  );
  expect(html).toContain("<img");
});
