/*
 * The upstream polish fixes (#427/#350) exercised through the modules the app actually runs, not
 * through a pure mirror. The mirror's own tests stay as design checks; these are the proof.
 */
import { describe, expect, test } from "bun:test";
import type { QueryClient } from "@tanstack/react-query";
import { commandCall } from "@/components/computer/terminal-block";
import { decideApprovalMutationOptions } from "@/lib/approvals";
import { readAgainWhenLanded } from "@/lib/channels/use-channel-events";
import { readOutcome } from "@/lib/computers/activity";
import {
  forDisplay,
  toolResultFailed,
  withoutOutcomeLine,
} from "@/lib/plugins/tool-result";

describe("the real tool-result renderer (#1541)", () => {
  test("drops the outcome line and draws the JSON the app answered with", () => {
    const raw =
      'Ran: the app made this change. It answered: sheetId 12.\n{"sheetId":12,"title":"Summary"}';
    expect(withoutOutcomeLine(raw)).toBe('{"sheetId":12,"title":"Summary"}');
    expect(forDisplay(raw)).toBe(
      '```json\n{\n  "sheetId": 12,\n  "title": "Summary"\n}\n```',
    );
  });

  test("reads a failure behind the runtime's Error: prefix and a broken host operation", () => {
    expect(
      toolResultFailed("Error: The vendor reported an error: rate limited"),
    ).toBe(true);
    expect(
      toolResultFailed(
        "Error: That host operation could not be completed: EACCES",
      ),
    ).toBe(true);
    expect(toolResultFailed("Refused. Policy says no.")).toBe(false);
  });
});

describe("the real command block (#2558)", () => {
  test("runs while the turn is live and is Not completed once the turn ends with no answer", () => {
    expect(commandCall("sleep 30", undefined, true).status).toEqual({
      state: "running",
    });
    const afterStop = commandCall("sleep 30", undefined, false);
    expect(afterStop.status).toEqual({ state: "stopped" });
    expect(afterStop.output).toBe("");
  });

  test("reads the runtime's stopped answer as stopped after a reload, and keeps normal exits", () => {
    const stopped = JSON.stringify({
      status: "stopped",
      reason: "user_stopped",
      message: "The turn was stopped before this step completed.",
    });
    expect(readOutcome(stopped)).toMatchObject({
      ok: false,
      runStopped: true,
    });
    expect(commandCall("bun run build", stopped, false).status).toEqual({
      state: "stopped",
    });

    const exited = commandCall(
      "echo hi",
      JSON.stringify({ ok: true, exitCode: 0, stdout: "hi\n" }),
      false,
    );
    expect(exited.status).toEqual({ state: "exited", exitCode: 0 });
    expect(exited.output).toBe("hi\n");
  });
});

describe("the real roster re-read (#1741)", () => {
  test("reads once more when the in-flight roster read lands, however many patches arrive", () => {
    const listeners = new Set<(event: { query: unknown }) => void>();
    const invalidated: { key: readonly unknown[]; exact?: boolean }[] = [];
    const query = {
      queryKey: ["channels", "list"],
      state: { fetchStatus: "fetching" },
    };
    const queryClient = {
      getQueryCache: () => ({
        subscribe(listener: (event: { query: unknown }) => void) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      }),
      invalidateQueries: (filters: {
        queryKey: readonly unknown[];
        exact?: boolean;
      }) => {
        invalidated.push({ key: filters.queryKey, exact: filters.exact });
      },
    } as unknown as QueryClient;

    readAgainWhenLanded(queryClient, query as never);
    readAgainWhenLanded(queryClient, query as never);
    expect(invalidated).toHaveLength(0);

    for (const listener of [...listeners]) listener({ query });
    expect(invalidated).toHaveLength(0);

    query.state.fetchStatus = "idle";
    for (const listener of [...listeners]) listener({ query });
    expect(invalidated).toEqual([{ key: ["channels", "list"], exact: true }]);
    expect(listeners.size).toBe(0);
  });
});

describe("the real approval decision (#1709)", () => {
  test("re-reads the attention badge together with the approvals inbox", async () => {
    const keys: (readonly unknown[])[] = [];
    const queryClient = {
      invalidateQueries: (filters: { queryKey: readonly unknown[] }) => {
        keys.push(filters.queryKey);
      },
    } as unknown as QueryClient;
    const options = decideApprovalMutationOptions(queryClient);
    if (!options.onSuccess) throw new Error("the mutation has no onSuccess");
    await options.onSuccess(
      undefined as never,
      { id: "approval-1", choice: "allow_once" },
      undefined as never,
      undefined as never,
    );
    expect(keys).toEqual([["bot-lifecycle", "attention"], ["approvals"]]);
  });
});
