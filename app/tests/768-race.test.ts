import { describe, expect, test } from "bun:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { putBotInCache } from "../src/lib/in-background";
import type { AgentProfile } from "../src/lib/agents/queries";

function bot(name: string): AgentProfile {
  return {
    id: "expense",
    name,
    title: "Powered by Turno",
    roleDescription: "You are Expense Review.",
    avatarSeed: "expense",
    visibility: "private",
    endpoint: null,
    builtIn: true,
    hasAuth: false,
    hasCallbackToken: false,
    hidden: false,
    pinned: false,
    systemOwned: false,
    canManage: true,
    mine: true,
    isolated: false,
    isolationActive: false,
    isolationOffReason: null,
  };
}

describe("Sentinel race probe on #768", () => {
  test("an active query's old refetch cannot overwrite a newer write", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 0 } },
    });
    const key = ["agents", "list", { hidden: false }];
    client.setQueryData(key, [bot("Old")]);

    let resolveOld!: (value: AgentProfile[]) => void;
    const oldRead = new Promise<AgentProfile[]>((resolve) => {
      resolveOld = resolve;
    });
    let calls = 0;
    const queryFn = () => {
      calls += 1;
      return calls === 1 ? oldRead : Promise.resolve([bot("New")]);
    };
    const observer = new QueryObserver(client, { queryKey: key, queryFn });
    const unsubscribe = observer.subscribe(() => {});
    await Promise.resolve();

    // The first (slow) background refetch is in flight.
    const first = observer.refetch();
    await Promise.resolve();

    // The newer write answers and puts its value, then invalidates (its refetch starts).
    putBotInCache(client, bot("New"));
    const second = client.invalidateQueries({ queryKey: ["agents"] });

    // The old refetch lands after the newer value.
    resolveOld([bot("Old")]);
    await first.catch(() => undefined);
    await second.catch(() => undefined);

    const list = client.getQueryData<AgentProfile[]>(key) ?? [];
    expect(list.find((entry) => entry.id === "expense")?.name).toBe("New");
    unsubscribe();
  });
});
