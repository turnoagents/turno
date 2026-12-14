import { createRoot } from "react-dom/client";
import { RunStatusRow } from "@/components/channels/run-status";
import {
  type HermesApproval,
  HermesApprovalCard,
} from "@/lib/copilot/hermes-approval";
import "@/i18n";

/**
 * The two surfaces M6 acceptance reads at 1440 light and 390 dark: the line that says how the
 * Hermes run is going and the card that asks for the decision. Bundled for
 * m6-acceptance-states.test.tsx and drawn in a real Chromium.
 */
const approval: HermesApproval = {
  runId: "run-m6",
  promptId: "prompt-m6",
  command: "rm -rf /tmp/m6-proof",
  description: "delete in root path",
  choices: ["once", "deny"],
};

const dark = new URLSearchParams(location.search).get("theme") === "dark";
if (dark) document.documentElement.classList.add("dark");
document.documentElement.style.colorScheme = dark ? "dark" : "light";

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <main className="min-h-screen bg-background p-4 text-foreground">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-3">
        <h1 className="font-medium text-sm">Conversation</h1>
        <RunStatusRow status="waiting_approval" onReview={() => undefined} />
        <HermesApprovalCard
          approval={approval}
          resolve={async () => undefined}
        />
        <RunStatusRow status="completed" />
        <RunStatusRow status="failed" onRetry={() => undefined} />
      </div>
    </main>,
  );
}
