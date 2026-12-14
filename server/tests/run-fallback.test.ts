import { describe, expect, test } from "bun:test";
import type { BaseEvent } from "@ag-ui/client";
import { Observable, of } from "rxjs";
import type { FallbackCandidate } from "../src/agents/fallback-chain";
import {
  fallbackRunChoice,
  MODEL_FALLBACK_EVENT,
  MODEL_OFFER_EVENT,
  type RunFallback,
  runWithFallback,
} from "../src/agents/run-fallback";

/*
 * A switch to the next model happens only for a refusal that came before the model's output or a tool
 * call, and only when the person's policy says `automatic`. Each attempt here is a scripted stream of
 * AG-UI events, so the test is about the switching, not about any provider.
 */

const started = { type: "RUN_STARTED" } as unknown as BaseEvent;
const finished = { type: "RUN_FINISHED" } as unknown as BaseEvent;
const text = (delta: string) =>
  ({ type: "TEXT_MESSAGE_CONTENT", delta }) as unknown as BaseEvent;
const refusal = (code: string) =>
  [
    { type: "CUSTOM", name: "openbot.error", value: { code } },
    { type: "RUN_ERROR", message: "refused" },
  ] as unknown as BaseEvent[];

const first: FallbackCandidate = {
  provider: "openai",
  model: "gpt-b",
  accountId: null,
};
const second: FallbackCandidate = {
  provider: "openai",
  model: "gpt-c",
  accountId: null,
};

/** Runs the scenario and collects what the person would see, in order. */
function collect(
  scripts: Record<string, BaseEvent[]>,
  plan: RunFallback | undefined,
  switches: string[] = [],
) {
  const attempts: string[] = [];
  const stream = runWithFallback({
    attempt: (candidate) => {
      const key = candidate ? candidate.model : "primary";
      attempts.push(key);
      return of(...(scripts[key] ?? [])) as Observable<BaseEvent>;
    },
    plan: () => plan,
    onSwitch: (from, to) =>
      switches.push(`${from?.model ?? "primary"}->${to.model}`),
  });
  const seen: BaseEvent[] = [];
  return new Promise<{ seen: BaseEvent[]; attempts: string[] }>(
    (resolve, reject) => {
      stream.subscribe({
        next: (event) => seen.push(event),
        error: reject,
        complete: () => resolve({ seen, attempts }),
      });
    },
  );
}

describe("the choice a switched-to model runs on", () => {
  test("carries the entry's effort, and sends none when the entry names none", () => {
    expect(fallbackRunChoice({ ...first, effort: "high" })).toEqual({
      model: "gpt-b",
      listed: true,
      effort: "high",
    });
    expect(fallbackRunChoice({ ...first, effort: null })).toEqual({
      model: "gpt-b",
      listed: true,
    });
  });
});

describe("a refused run moves to the next model only when it may", () => {
  test("a run that succeeds on the Bot's own model never switches", async () => {
    const result = await collect(
      { primary: [started, text("hi"), finished] },
      { policy: "automatic", candidates: [first] },
    );
    expect(result.attempts).toEqual(["primary"]);
    expect(result.seen.map((event) => event.type)).toEqual([
      "RUN_STARTED",
      "TEXT_MESSAGE_CONTENT",
      "RUN_FINISHED",
    ]);
  });

  test("a refusal before any output switches to the next model, says so, and runs it once", async () => {
    const switches: string[] = [];
    const result = await collect(
      {
        primary: [started, ...refusal("provider_out_of_credit")],
        "gpt-b": [started, text("from b"), finished],
      },
      { policy: "automatic", candidates: [first] },
      switches,
    );
    expect(result.attempts).toEqual(["primary", "gpt-b"]);
    expect(switches).toEqual(["primary->gpt-b"]);
    // The first RUN_STARTED is the one the person saw; the second attempt does not start a new run.
    expect(result.seen.map((event) => event.type)).toEqual([
      "RUN_STARTED",
      "CUSTOM",
      "TEXT_MESSAGE_CONTENT",
      "RUN_FINISHED",
    ]);
    const notice = result.seen[1] as unknown as {
      name: string;
      value: { model: string; reason: string };
    };
    expect(notice.name).toBe(MODEL_FALLBACK_EVENT);
    expect(notice.value).toMatchObject({
      model: "gpt-b",
      reason: "provider_out_of_credit",
    });
  });

  test("a rate limit carries the provider's reset to the switch and the notice (#609)", async () => {
    const resetsAtMs = Date.now() + 3_600_000;
    const seenSwitches: Array<{
      code: string;
      refusal?: {
        message?: string;
        providerName?: string;
        resetsAtMs?: number;
      };
    }> = [];
    const stream = runWithFallback({
      attempt: (candidate) =>
        of(
          ...(candidate
            ? [started, text("from b"), finished]
            : [
                started,
                {
                  type: "CUSTOM",
                  name: "openbot.error",
                  value: {
                    code: "provider_rate_limited",
                    providerName: "OpenAI",
                    resetsAtMs,
                  },
                  message: "OpenAI's limit is used up.",
                },
                { type: "RUN_ERROR", message: "OpenAI's limit is used up." },
              ]),
        ) as Observable<BaseEvent>,
      plan: () => ({ policy: "automatic", candidates: [first] }),
      onSwitch: (_from, _to, code, refusal) =>
        seenSwitches.push({ code, refusal }),
    });
    const seen: BaseEvent[] = [];
    await new Promise<void>((resolve, reject) =>
      stream.subscribe({
        next: (event) => seen.push(event),
        error: reject,
        complete: resolve,
      }),
    );
    expect(seenSwitches).toHaveLength(1);
    expect(seenSwitches[0]?.code).toBe("provider_rate_limited");
    expect(seenSwitches[0]?.refusal).toMatchObject({
      providerName: "OpenAI",
      resetsAtMs,
    });
    const notice = seen.find(
      (event) => (event as { name?: string }).name === MODEL_FALLBACK_EVENT,
    ) as unknown as { value: Record<string, unknown> };
    expect(notice.value).toMatchObject({
      reason: "provider_rate_limited",
      providerName: "OpenAI",
      resetsAtMs,
    });
  });

  test("a billing switch names the account that answered (#558)", async () => {
    const sameModelOnAnotherAccount: FallbackCandidate = {
      ...first,
      accountId: "acc-2",
      label: "DeepSeek V4.1 Flash",
      accountLabel: "OpenCode Go",
    };
    const result = await collect(
      {
        primary: [started, ...refusal("provider_out_of_credit")],
        "gpt-b": [started, text("from b"), finished],
      },
      {
        policy: "automatic",
        onlyFor: ["provider_out_of_credit"],
        candidates: [sameModelOnAnotherAccount],
      },
    );
    expect(result.attempts).toEqual(["primary", "gpt-b"]);
    const notice = result.seen[1] as unknown as {
      name: string;
      value: Record<string, unknown>;
    };
    expect(notice.name).toBe(MODEL_FALLBACK_EVENT);
    expect(notice.value).toMatchObject({
      model: "gpt-b",
      accountId: "acc-2",
      label: "DeepSeek V4.1 Flash",
      accountLabel: "OpenCode Go",
    });
  });

  test("a plan refusal takes the account plan even when the Bot has its own list (#553)", async () => {
    const switches: string[] = [];
    const result = await collect(
      {
        primary: [started, ...refusal("provider_model_not_in_plan")],
        "gpt-c": [started, text("from c"), finished],
      },
      {
        policy: "ask",
        candidates: [first],
        offer: async () => {},
        planRefusal: {
          policy: "automatic",
          onlyFor: ["provider_out_of_credit", "provider_model_not_in_plan"],
          candidates: [second],
        },
      },
      switches,
    );
    // The Bot's own list is an `ask` one and cannot answer a plan refusal; the account plan runs.
    expect(result.attempts).toEqual(["primary", "gpt-c"]);
    expect(switches).toEqual(["primary->gpt-c"]);
  });

  test("a plan refusal moves to the account failover, and leaves the switch notice (#553)", async () => {
    const switches: string[] = [];
    const notices: string[] = [];
    const sameModelOnAnotherAccount: FallbackCandidate = {
      ...first,
      accountId: "acc-2",
      label: "Claude Haiku 5.5",
      accountLabel: "OpenCode Go",
    };
    const result = await collect(
      {
        primary: [started, ...refusal("provider_model_not_in_plan")],
        "gpt-b": [started, text("from b"), finished],
      },
      {
        policy: "automatic",
        onlyFor: ["provider_out_of_credit", "provider_model_not_in_plan"],
        candidates: [sameModelOnAnotherAccount],
        notify: (candidate, reason) =>
          notices.push(`${candidate.model}:${reason}`),
      },
      switches,
    );
    expect(result.attempts).toEqual(["primary", "gpt-b"]);
    expect(switches).toEqual(["primary->gpt-b"]);
    expect(notices).toEqual(["gpt-b:provider_model_not_in_plan"]);
    const notice = result.seen[1] as unknown as {
      name: string;
      value: Record<string, unknown>;
    };
    expect(notice.name).toBe(MODEL_FALLBACK_EVENT);
    expect(notice.value).toMatchObject({
      model: "gpt-b",
      accountId: "acc-2",
      accountLabel: "OpenCode Go",
      reason: "provider_model_not_in_plan",
    });
  });

  test("a plan refusal without the account failover still does not switch", async () => {
    const result = await collect(
      {
        primary: [started, ...refusal("provider_model_not_in_plan")],
        "gpt-b": [started, text("from b"), finished],
      },
      { policy: "automatic", candidates: [first] },
    );
    expect(result.attempts).toEqual(["primary"]);
    expect(result.seen.at(-1)?.type).toBe("RUN_ERROR");
  });

  test("a refusal after the model has written something does not switch, and the error is shown", async () => {
    const result = await collect(
      {
        primary: [
          started,
          text("partial"),
          ...refusal("provider_out_of_credit"),
        ],
      },
      { policy: "automatic", candidates: [first] },
    );
    expect(result.attempts).toEqual(["primary"]);
    expect(result.seen.at(-1)?.type).toBe("RUN_ERROR");
  });

  test("a refusal that is not one of the switchable codes does not switch", async () => {
    const result = await collect(
      { primary: [started, ...refusal("provider_context_too_long")] },
      { policy: "automatic", candidates: [first] },
    );
    expect(result.attempts).toEqual(["primary"]);
    expect(result.seen.at(-1)?.type).toBe("RUN_ERROR");
  });

  test("a plan limited to billing does not switch on another refusal (#558)", async () => {
    const result = await collect(
      { primary: [started, ...refusal("provider_rate_limited")] },
      {
        policy: "automatic",
        onlyFor: ["provider_out_of_credit"],
        candidates: [first],
      },
    );
    expect(result.attempts).toEqual(["primary"]);
    expect(result.seen.at(-1)?.type).toBe("RUN_ERROR");
  });

  test("the ask policy never switches on its own", async () => {
    const result = await collect(
      { primary: [started, ...refusal("provider_out_of_credit")] },
      { policy: "ask", candidates: [first] },
    );
    expect(result.attempts).toEqual(["primary"]);
    expect(result.seen.at(-1)?.type).toBe("RUN_ERROR");
  });

  test("with no plan, or an empty list, the refusal is simply shown", async () => {
    const none = await collect(
      { primary: [started, ...refusal("provider_out_of_credit")] },
      undefined,
    );
    expect(none.attempts).toEqual(["primary"]);
    const empty = await collect(
      { primary: [started, ...refusal("provider_out_of_credit")] },
      { policy: "automatic", candidates: [] },
    );
    expect(empty.attempts).toEqual(["primary"]);
  });

  test("when every candidate refuses, the last refusal ends the run; nothing runs twice", async () => {
    const switches: string[] = [];
    const result = await collect(
      {
        primary: [started, ...refusal("provider_rate_limited")],
        "gpt-b": [started, ...refusal("provider_rate_limited")],
        "gpt-c": [started, ...refusal("provider_rate_limited")],
      },
      { policy: "automatic", candidates: [first, second] },
      switches,
    );
    expect(result.attempts).toEqual(["primary", "gpt-b", "gpt-c"]);
    expect(switches).toEqual(["primary->gpt-b", "gpt-b->gpt-c"]);
    expect(result.seen.at(-1)?.type).toBe("RUN_ERROR");
  });

  test("the plan is read when the run ends in error, so a plan recorded by the first try is used", async () => {
    let recorded: RunFallback | undefined;
    const attempts: string[] = [];
    const stream = runWithFallback({
      attempt: (candidate) => {
        attempts.push(candidate ? candidate.model : "primary");
        if (!candidate) recorded = { policy: "automatic", candidates: [first] };
        return of(
          ...(candidate
            ? [started, text("b"), finished]
            : [started, ...refusal("provider_unavailable")]),
        ) as unknown as Observable<BaseEvent>;
      },
      plan: () => recorded,
    });
    const seen: BaseEvent[] = [];
    await new Promise<void>((resolve) =>
      stream.subscribe({
        next: (e) => seen.push(e),
        complete: () => resolve(),
      }),
    );
    expect(attempts).toEqual(["primary", "gpt-b"]);
    expect(seen.at(-1)?.type).toBe("RUN_FINISHED");
  });

  test("an error thrown by an attempt is passed on, not treated as a refusal", async () => {
    const stream = runWithFallback({
      attempt: () =>
        new Observable<BaseEvent>((subscriber) =>
          subscriber.error(new Error("socket reset")),
        ),
      plan: () => ({ policy: "automatic", candidates: [first] }),
    });
    const error = await new Promise<unknown>((resolve) =>
      stream.subscribe({ error: resolve }),
    );
    expect((error as Error).message).toBe("socket reset");
  });
});

describe("with ask, a refusal is offered and nothing switches", () => {
  test("the offer is stored for the person, the run ends with the refusal, and no candidate runs", async () => {
    const offers: string[] = [];
    const result = await collect(
      { primary: [started, ...refusal("provider_out_of_credit")] },
      {
        policy: "ask",
        candidates: [first],
        offer: async (candidate, reason) => {
          offers.push(`${candidate.model}:${reason}`);
        },
      },
    );
    expect(result.attempts).toEqual(["primary"]);
    expect(offers).toEqual(["gpt-b:provider_out_of_credit"]);
    // The refusal's own code event goes first, then the offer, then the error the person already sees.
    expect(result.seen.map((event) => event.type)).toEqual([
      "RUN_STARTED",
      "CUSTOM",
      "CUSTOM",
      "RUN_ERROR",
    ]);
    expect((result.seen[2] as unknown as { name: string }).name).toBe(
      MODEL_OFFER_EVENT,
    );
  });

  test("the effort of a backup travels with the switch and with the offer", async () => {
    const withEffort: FallbackCandidate = { ...first, effort: "high" };
    const switched = await collect(
      {
        primary: [started, ...refusal("provider_out_of_credit")],
        "gpt-b": [started, text("from b"), finished],
      },
      { policy: "automatic", candidates: [withEffort] },
    );
    expect(
      (switched.seen[1] as unknown as { value: { effort: string | null } })
        .value.effort,
    ).toBe("high");

    const offers: (string | null)[] = [];
    const offered = await collect(
      { primary: [started, ...refusal("provider_out_of_credit")] },
      {
        policy: "ask",
        candidates: [withEffort],
        offer: async (candidate) => {
          offers.push(candidate.effort ?? null);
        },
      },
    );
    expect(offers).toEqual(["high"]);
    expect(
      (offered.seen[2] as unknown as { value: { effort: string | null } }).value
        .effort,
    ).toBe("high");
  });
});
