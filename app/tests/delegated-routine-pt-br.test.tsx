import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { DELEGATION_REVOKED } from "@openbot/shared/delegated-routine";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { DelegatedRoutineRow } from "@/components/channels/delegated-routine-row";
import { routineReasonKey } from "@/lib/routines/reason-words";
import { settleReactWork } from "./settle-react-work";

/*
 * TWO THINGS THE CEO READ IN ENGLISH IN A PORTUGUESE SCREEN.
 *
 * 1. The line a delegated routine leaves in the conversation read
 *    "Líder Teste criou a rotina Prepare o relatório de teste para Membro Teste" — the routine's
 *    name ran into the sentence with nothing to tell where one ended and the other began. The name
 *    is now its own element (`<strong>`), which is what `Trans` below renders.
 * 2. The revocation notice came from the server as a finished English sentence, so no app could
 *    translate it. The server now sends the CODE `delegation_revoked`, and the app turns it into
 *    words — here, in Portuguese.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

function draw(node: ReactNode) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      {node}
    </QueryClientProvider>,
  );
}

const part = {
  type: "delegated_routine_created" as const,
  routineId: "routine-1",
  title: "Prepare o relatório de teste",
  leader: "Líder Teste",
  member: "Membro Teste",
  instruction: "Preparar o relatório de teste",
  cron: "0 9 * * *",
  timezone: "UTC",
  at: "2026-11-14T12:00:00.000Z",
};

test("the routine's name stands apart from the sentence around it, in Portuguese", async () => {
  const i18n = (await import("@/i18n")).default;
  await i18n.changeLanguage("pt-BR");
  // The row reads the routines list to tell a removed routine from a live one.
  global.fetch = (async () =>
    Response.json({
      routines: [{ id: "routine-1" }],
    })) as unknown as typeof fetch;
  try {
    const view = draw(<DelegatedRoutineRow routine={part} />);
    await view.findByText(/Líder Teste/);
    const line = view.container.textContent ?? "";
    expect(line).toContain("Líder Teste criou a rotina");
    expect(line).toContain("para Membro Teste");
    /*
     * The name is a `strong` of its own, not a run of text inside the sentence: that element is
     * what separates "Prepare o relatório de teste" from the words around it.
     */
    const named = view.container.querySelector("strong");
    expect(named?.textContent).toBe("Prepare o relatório de teste");
  } finally {
    cleanup();
    await i18n.changeLanguage("en");
  }
});

test("the revocation notice is Portuguese, from the code the server sends", async () => {
  const i18n = (await import("@/i18n")).default;
  await i18n.changeLanguage("pt-BR");
  try {
    // Exactly what the server stores now: a code, never a sentence.
    expect(DELEGATION_REVOKED).toBe("delegation_revoked");
    expect(routineReasonKey(DELEGATION_REVOKED)).toBe(
      "This routine did not run because the Bot is no longer a member of the leader's team or is unavailable.",
    );
    const words = i18n.t(routineReasonKey(DELEGATION_REVOKED));
    expect(words).toContain("não foi executada");
    expect(words).toContain("equipe do líder");
    // Not the English sentence, and not the raw code on screen.
    expect(words).not.toContain("did not run");
    expect(words).not.toBe(DELEGATION_REVOKED);
  } finally {
    await i18n.changeLanguage("en");
  }
});

test("a reason the app does not know is drawn as it is, not swallowed", async () => {
  const i18n = (await import("@/i18n")).default;
  await i18n.changeLanguage("pt-BR");
  try {
    // An older row, or a provider's own message: free text still reaches the person.
    const free = "Error: could not reach the calendar";
    expect(routineReasonKey(free)).toBe(free);
    expect(i18n.t(routineReasonKey(free))).toBe(free);
  } finally {
    await i18n.changeLanguage("en");
  }
});
