import { describe, expect, test } from "bun:test";
import {
  FINISH_CHECK_EVENT,
  UNFINISHED_TURN_EVENT,
} from "@openbot/shared/run-notices";
import i18n from "@/i18n";
import {
  billingFailureIsShown,
  followLastRun,
  laterRunFailure,
  STOPPED_WITHOUT_REASON,
  stoppedReason,
  TURN_CUT_OFF,
  TURN_INTERRUPTED,
} from "../src/lib/copilot/stopped-turn";

/**
 * What a person is told when a turn ends and no answer came.
 *
 * The cases are the three things that actually arrive: the sentence the deployment's stall watchdog
 * wrote into the run, an error thrown in the browser, and nothing at all.
 */

/*
 * FOUND ON A PERSON'S 1.1.2 DESKTOP. The server stopped and started again in the middle of a long
 * turn of file saves. The run that would have carried the last save's result was never made, and the
 * failure was dropped as if the person had pressed Stop: the turn ended with nothing said.
 *
 * Ported from the upstream's `stopped-turn.test.ts` (#1950).
 */
describe("a later run of a turn that fails", () => {
  test("says the turn was cut off when the back end couldn't be reached, and keeps what it did", () => {
    // The key goes through the app's translation, which also names the product.
    const cutOff = i18n.t(TURN_CUT_OFF);
    expect(
      laterRunFailure(new Error("REST run request failed: Failed to fetch")),
    ).toBe(cutOff);
    expect(laterRunFailure(new TypeError("Failed to fetch"))).toBe(cutOff);
    // Not the first run's sentence: the message was sent and the agent worked on it.
    expect(i18n.t(TURN_CUT_OFF)).not.toContain("wasn't sent");
  });

  /*
   * FOUND ON OPENBOT CLOUD, 2026-12-01 (#2658). The server carrying a long turn ran out of memory
   * and was restarted, the back end ended the run "Runner connection dropped", and the person read
   * that the server had stopped answering. It had not: it answered, and ended the run itself.
   */
  test("a run its server dropped says the Bot was interrupted, not that the server stopped answering", () => {
    // The exact words the back end's event store ends such a run with.
    const said = stoppedReason("Runner connection dropped");
    expect(said).toBe(i18n.t(TURN_INTERRUPTED));
    expect(said).not.toContain("stopped answering");
    expect(said).toContain("interrupted");
    expect(said).toContain("What it saved is shown here.");
  });

  /*
   * READ IN PORTUGUESE, NOT IN ENGLISH (REVIEW.md, item 8). `i18n.t` returns the key itself when the
   * translation is missing, so comparing it with itself passes either way: the sentences are
   * asserted here as words a person reads.
   */
  test("the sentence and the button are in Portuguese", async () => {
    const before = i18n.language;
    await i18n.changeLanguage("pt-BR");
    try {
      expect(i18n.t(TURN_INTERRUPTED)).toBe(
        "O agente foi interrompido antes de terminar. O que ele salvou está aqui.",
      );
      expect(i18n.t("Dismiss")).toBe("Dispensar");
      expect(i18n.t("Dismiss this notice")).toBe("Dispensar este aviso");
      expect(i18n.t("Carry on")).toBe("Continuar");
    } finally {
      await i18n.changeLanguage(before);
    }
  });

  test("passes on any other failure in its own words", () => {
    expect(laterRunFailure(new Error("The model refused the request."))).toBe(
      "The model refused the request.",
    );
  });

  test("says nothing about a run stopped here", () => {
    expect(
      laterRunFailure(
        new DOMException("The user aborted a request.", "AbortError"),
      ),
    ).toBeNull();
    expect(
      laterRunFailure(new Error("signal is aborted without reason")),
    ).toBeNull();
  });
});

describe("the reason a turn ended", () => {
  test("passes on what ended the turn, in its own words", () => {
    expect(
      stoppedReason(
        "Risk Analyst stopped responding. Nothing arrived from it for 2 minutes, so this turn was ended. Ask again, or check that the agent is running.",
      ),
    ).toContain("Risk Analyst stopped responding");
  });

  test("reads an Error the same way, because a failed run carries one", () => {
    expect(
      stoppedReason(new Error("The endpoint refused the connection")),
    ).toBe("The endpoint refused the connection");
  });

  test("says the app couldn't reach its server, not the raw request failure", () => {
    // The exact text a teammate saw on OpenBot 1.0.0, built by CopilotKit's Intelligence agent when
    // the run request to the runtime fails.
    const run = stoppedReason(
      new Error(
        'REST run request failed: {"error":"Failed to resolve Learning Container"}',
      ),
    );
    expect(run).toBe(
      "The app couldn't reach its server, so your message wasn't sent. Try again, or quit and reopen the app.",
    );

    // The same failure on joining a thread, which sends nothing.
    const connect = stoppedReason(
      "REST connect request failed: Failed to fetch",
    );
    expect(connect).toBe(
      "The app couldn't reach its server. Try again, or quit and reopen the app.",
    );

    for (const shown of [run, connect]) {
      expect(shown).not.toContain("REST");
      expect(shown).not.toContain("{");
      expect(shown).not.toContain("Learning Container");
    }
  });

  test("says an agent has no AI yet in words, not the server's credential note", () => {
    // The sentence the server sends when a Bot has no model credential: raw English and a key name.
    const said =
      "Model credential is not configured for Agente QA. Add the package credential or set OPENAI_API_KEY.";
    const shown = stoppedReason(said);
    expect(shown).toBe(
      "This agent has no AI connected yet. Choose a model so it can answer.",
    );
    expect(shown).not.toContain("OPENAI_API_KEY");
    expect(shown).not.toContain("credential");
    // The run event carries the same sentence as an Error, and reads the same way.
    expect(stoppedReason(new Error(said))).toBe(shown);
  });

  test("a billing refusal is always shown, even if the turn already closed (#558)", () => {
    expect(billingFailureIsShown("provider_out_of_credit")).toBe(true);
    expect(billingFailureIsShown("provider_rate_limited")).toBe(false);
    expect(billingFailureIsShown(undefined)).toBe(false);
  });

  test("says so plainly when nothing was reported, rather than inventing a cause", () => {
    // This is the one moment a person has no other way to find out what went wrong, so a guess here
    // would be worse than an admission.
    expect(stoppedReason(undefined)).toBe(
      "The agent stopped without saying why.",
    );
    expect(stoppedReason("")).toBe("The agent stopped without saying why.");
    expect(stoppedReason("   ")).toBe("The agent stopped without saying why.");
    expect(stoppedReason(new Error(""))).toBe(
      "The agent stopped without saying why.",
    );
    expect(stoppedReason({ message: "not a string or an Error" })).toBe(
      "The agent stopped without saying why.",
    );
  });
});

describe("a replayed turn whose finish check was also empty (#608 r2)", () => {
  test("keeps the no-answer notice after the terminal event, so a reload shows it", async () => {
    let handlers: Record<string, (args: never) => void> = {};
    const agent = {
      subscribe: (value: typeof handlers) => {
        handlers = value;
        return { unsubscribe() {} };
      },
    };
    const replay = followLastRun(agent as never);
    handlers.onRunStartedEvent?.({} as never);
    handlers.onCustomEvent?.({
      event: {
        name: FINISH_CHECK_EVENT,
        value: { checking: false, empty: true },
      },
    } as never);
    handlers.onRunFinishedEvent?.({ event: {} } as never);
    expect(replay.failure()).toBe(i18n.t(STOPPED_WITHOUT_REASON));
    // The next run is a clean start, not the old silence.
    handlers.onRunStartedEvent?.({} as never);
    expect(replay.failure()).toBeNull();
    replay.stop();
  });
});

describe("a turn that stopped unfinished (#718)", () => {
  function replayUnfinished(): {
    failure: () => string | null;
    stop: () => void;
  } {
    let handlers: Record<string, (args: never) => void> = {};
    const agent = {
      subscribe: (value: typeof handlers) => {
        handlers = value;
        return { unsubscribe() {} };
      },
    };
    const replay = followLastRun(agent as never);
    handlers.onRunStartedEvent?.({} as never);
    handlers.onCustomEvent?.({
      event: {
        name: UNFINISHED_TURN_EVENT,
        value: {
          reason: "steps",
          done: ["search_files"],
          left: "Run the tests.",
        },
      },
    } as never);
    handlers.onRunFinishedEvent?.({ event: {} } as never);
    return { failure: replay.failure, stop: replay.stop };
  }

  test("shows why it stopped, what it did and what is left, in the reader's language", async () => {
    const english = replayUnfinished();
    expect(english.failure()).toBe(
      "The turn reached the step limit before concluding. Done before stopping: search_files. Still left to do: Run the tests.",
    );
    english.stop();

    const before = i18n.language;
    await i18n.changeLanguage("pt-BR");
    try {
      const portuguese = replayUnfinished();
      expect(portuguese.failure()).toBe(
        "O turno atingiu o limite de etapas antes de concluir. Feito antes de parar: search_files. Ainda falta fazer: Run the tests.",
      );
      portuguese.stop();
    } finally {
      await i18n.changeLanguage(before);
    }
  });
});
