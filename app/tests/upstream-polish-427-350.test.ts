import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import i18n from "@/i18n";
import {
  evaluateCommandCall,
  formatToolResultForDisplay,
  groupFailedLineView,
  groupWaitingLineView,
  isToolResultFailed,
  type MinimalQuery,
  type MinimalQueryClient,
  onApprovalDecided,
  readCommandOutcome,
  scheduleReadAgainWhenLanded,
  withoutOutcomeLine,
} from "../src/lib/upstream-polish";

describe("Upstream polish fixes (#427, #350, #2558)", () => {
  describe("cc331ebb2 (#1541) — Error: prefix, host operation failure, and outcome line stripping", () => {
    it("recognizes failed tool results behind the runtime Error: prefix and host operation failures", () => {
      expect(
        isToolResultFailed("The vendor reported an error: rate limited"),
      ).toBe(true);
      expect(
        isToolResultFailed("Error: The vendor reported an error: rate limited"),
      ).toBe(true);
      expect(
        isToolResultFailed(
          JSON.stringify("Error: That tool could not be called: timeout"),
        ),
      ).toBe(true);
      expect(
        isToolResultFailed(
          "Error: That host operation could not be completed: EACCES",
        ),
      ).toBe(true);
      expect(isToolResultFailed("Refused. Policy says no.")).toBe(false);
    });

    it("strips Ran / Partly ran / Already done outcome lines before formatting JSON for display", () => {
      const raw =
        'Ran: the app made this change. It answered: sheetId 12.\n{"sheetId":12,"title":"Summary"}';
      expect(withoutOutcomeLine(raw)).toBe('{"sheetId":12,"title":"Summary"}');
      expect(formatToolResultForDisplay(raw)).toBe(
        '```json\n{\n  "sheetId": 12,\n  "title": "Summary"\n}\n```',
      );
      expect(
        withoutOutcomeLine('Partly ran: 1 of 2 succeeded.\n{"ok":true}'),
      ).toBe('{"ok":true}');
      expect(
        withoutOutcomeLine('Already done: nothing changed.\n{"ok":true}'),
      ).toBe('{"ok":true}');
    });
  });

  describe("54d818f96 (#1741) — conversation name kept when a roster read lands after a patch", () => {
    it("schedules exactly one follow-up invalidation when a query is patched while fetching", () => {
      const listeners = new Set<(event: { query: MinimalQuery }) => void>();
      const invalidated: {
        queryKey: readonly unknown[];
        exact?: boolean;
        cancelRefetch?: boolean;
      }[] = [];

      const listQuery: MinimalQuery = {
        queryKey: ["channels", "list"],
        state: { fetchStatus: "fetching" },
      };

      const queryClient: MinimalQueryClient = {
        getQueryCache() {
          return {
            subscribe(listener) {
              listeners.add(listener);
              return () => listeners.delete(listener);
            },
          };
        },
        invalidateQueries(filters, options) {
          invalidated.push({
            queryKey: filters.queryKey,
            exact: filters.exact,
            cancelRefetch: options?.cancelRefetch,
          });
        },
      };

      // Two patches land while the initial refetch is still in flight.
      scheduleReadAgainWhenLanded(queryClient, listQuery);
      scheduleReadAgainWhenLanded(queryClient, listQuery);
      expect(invalidated).toHaveLength(0);

      // Still fetching: intermediate cache notification does not invalidate prematurely.
      for (const listener of [...listeners]) {
        listener({ query: listQuery });
      }
      expect(invalidated).toHaveLength(0);

      // The in-flight fetch lands (`fetchStatus` becomes "idle"): triggers one follow-up refetch.
      listQuery.state.fetchStatus = "idle";
      for (const listener of [...listeners]) {
        listener({ query: listQuery });
      }
      expect(invalidated).toEqual([
        {
          queryKey: ["channels", "list"],
          exact: true,
          cancelRefetch: false,
        },
      ]);
      expect(listeners.size).toBe(0);
    });
  });

  describe("95657e57f (#1827) — owner-only Open link and declined group share as status notice", () => {
    it("shows the Open <Bot> link only to the turn owner and shows a muted status for other members", async () => {
      const before = i18n.language;
      await i18n.changeLanguage("en");
      try {
        const ownerView = groupWaitingLineView({
          mine: true,
          botName: "General Assistant",
          agentId: "bot-1",
        });
        expect(ownerView.role).toBe("status");
        expect(ownerView.text).toBe("Waiting for your response.");
        expect(ownerView.showOpenLink).toBe(true);
        expect(ownerView.linkLabel).toBe("Open General Assistant");

        const memberView = groupWaitingLineView({
          mine: false,
          botName: "General Assistant",
          agentId: "bot-1",
        });
        expect(memberView.role).toBe("status");
        expect(memberView.text).toBe("Waiting for someone else to answer.");
        expect(memberView.showOpenLink).toBe(false);
        expect(memberView.linkLabel).toBeNull();
      } finally {
        await i18n.changeLanguage(before);
      }
    });

    it("draws a declined group reply as a muted status notice and other failures as alerts", () => {
      const declined = groupFailedLineView({
        text: "Alex chose not to share this reply.",
        declined: true,
      });
      expect(declined).toEqual({
        role: "status",
        tone: "muted",
        text: "Alex chose not to share this reply.",
      });

      const failed = groupFailedLineView({
        text: "Model timeout.",
        declined: false,
      });
      expect(failed).toEqual({
        role: "alert",
        tone: "destructive",
        text: "Model timeout.",
      });
    });

    it("includes the pt-BR translations and uses them in the waiting line", async () => {
      const ptBrPath = join(import.meta.dir, "../src/i18n/locales/pt-BR.json");
      const catalog = JSON.parse(readFileSync(ptBrPath, "utf8")) as Record<
        string,
        string
      >;
      expect(catalog["Waiting for your response."]).toBe(
        "Aguardando a sua resposta.",
      );
      expect(catalog["Waiting for someone else to answer."]).toBe(
        "Aguardando outra pessoa responder.",
      );

      const before = i18n.language;
      await i18n.changeLanguage("pt-BR");
      try {
        expect(
          groupWaitingLineView({
            mine: true,
            botName: "General Assistant",
            agentId: "bot-1",
          }).text,
        ).toBe("Aguardando a sua resposta.");
        expect(
          groupWaitingLineView({
            mine: false,
            botName: "General Assistant",
            agentId: "bot-1",
          }).text,
        ).toBe("Aguardando outra pessoa responder.");
      } finally {
        await i18n.changeLanguage(before);
      }
    });
  });

  describe("dd53aba64 (#1709) — deciding an approval re-reads the attention badge immediately", () => {
    it("invalidates both the bot-lifecycle attention badge and the approvals inbox", () => {
      const calls: (readonly unknown[])[] = [];
      onApprovalDecided({
        invalidateQueries({ queryKey }) {
          calls.push(queryKey);
        },
      });
      expect(calls).toEqual([["bot-lifecycle", "attention"], ["approvals"]]);
    });
  });

  describe("1a8db266 (#2558) — stopped command shows Not completed (stopped) instead of Running or Didn't run", () => {
    it("marks a command with no answer as running while the turn is live, and stopped once the turn ends", () => {
      const whileLive = evaluateCommandCall("sleep 30", undefined, true);
      expect(whileLive.status).toEqual({ state: "running" });

      const afterStop = evaluateCommandCall("sleep 30", undefined, false);
      expect(afterStop.status).toEqual({ state: "stopped" });
      expect(afterStop.output).toBe("");
    });

    it("marks a command closed by the runtime with { status: 'stopped', message } as stopped on reload", () => {
      const runtimeStoppedResult = JSON.stringify({
        status: "stopped",
        reason: "user_stopped",
        message: "The turn was stopped before this step completed.",
      });
      const parsed = readCommandOutcome(runtimeStoppedResult);
      expect(parsed?.ok).toBe(false);
      expect(parsed?.runStopped).toBe(true);

      const reloaded = evaluateCommandCall(
        "bun run build",
        runtimeStoppedResult,
        false,
      );
      expect(reloaded.status).toEqual({ state: "stopped" });
      expect(reloaded.output).toBe("");
    });

    it("preserves normal exited and failed command states", () => {
      const okCall = evaluateCommandCall(
        "echo hi",
        JSON.stringify({ ok: true, exitCode: 0, stdout: "hi\n" }),
        false,
      );
      expect(okCall.status).toEqual({ state: "exited", exitCode: 0 });
      expect(okCall.output).toBe("hi\n");

      const runtimeErrorResult = JSON.stringify({
        status: "error",
        message: "Container disconnected.",
      });
      const errCall = evaluateCommandCall("echo hi", runtimeErrorResult, false);
      expect(errCall.status).toEqual({ state: "failed" });
    });
  });
});
