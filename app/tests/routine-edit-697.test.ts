import { expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { updateRoutineMutationOptions } from "@/lib/routines/mutations";

/** #697: the edit column sends the words and where it publishes in one PUT. */

test("editing a routine sends instruction, title and channel together", async () => {
  const sent: { path: string; method?: string; body?: unknown }[] = [];
  const original = global.fetch;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({
      path: String(input),
      ...(init?.method ? { method: init.method } : {}),
      ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
    });
    return Response.json({ routine: { id: "routine-1" } });
  }) as typeof fetch;

  try {
    const options = updateRoutineMutationOptions(new QueryClient());
    await options.mutationFn?.(
      {
        id: "routine-1",
        instruction: "Send the report.",
        title: null,
        channelId: "new",
      },
      {} as never,
    );
  } finally {
    global.fetch = original;
  }

  expect(sent).toEqual([
    {
      path: "/api/routines/routine-1",
      method: "PUT",
      body: {
        instruction: "Send the report.",
        title: null,
        channelId: "new",
      },
    },
  ]);
});
