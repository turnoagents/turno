import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { PendingSkillProposals } from "@/components/learning/pending-proposals";
import i18n from "@/i18n";
import { queryClient } from "@/query-client";

/**
 * THE SCREEN A PENDING PROPOSAL IS DECIDED ON (`LEARN-LOOP`, #115, fatia 2).
 *
 * WHY THIS TEST EXISTS. A proposal is stored `pending` and filtered out of every read that offers a
 * skill, which is what makes "nothing publishes itself" true. That has a hard consequence: if no
 * screen lists pending proposals, a Bot's proposal is invisible for ever. The Atlas made integration
 * wait on exactly this question, so the test states the three things that answer it:
 *
 * 1. A pending proposal is LISTED, with its title and its text behind a disclosure.
 * 2. Approving calls `POST /api/plugins/skills/:slug/proposal` with `decision: "accept"`.
 * 3. An active skill is NOT listed here — this is the decision, not the catalogue.
 */

const ORIGIN = "http://localhost";
const calls: Array<{ method: string; path: string; body?: unknown }> = [];

const PENDING = {
  slug: "relatorio-semanal",
  title: "Relatório semanal",
  summary: "Como montar o resumo de sexta.",
  instructions: "1. Leia os números da semana.\n2. Escreva em três parágrafos.",
  status: "pending",
};
const ACTIVE = {
  slug: "ata-de-reuniao",
  title: "Ata de reunião",
  summary: "Resume uma reunião.",
  instructions: "Resuma.",
  status: "active",
};

let skills = [PENDING, ACTIVE];
/** The real one, so the stub does not outlive this file in the shared bun process. */
const originalFetch = globalThis.fetch;

beforeAll(async () => {
  GlobalRegistrator.register({ url: `${ORIGIN}/` });
  await i18n.changeLanguage("pt-BR");
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(ORIGIN, "");
    const method = init?.method ?? "GET";
    const body =
      typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ method, path, ...(body ? { body } : {}) });
    if (method === "GET" && path === "/api/plugins/skills/proposals")
      return Response.json({
        proposals: skills.filter((skill) => skill.status === "pending"),
      });
    if (method === "POST" && path.endsWith("/proposal")) {
      const slug = path.split("/").at(-2);
      // The server publishes or removes it; the answer only says which.
      skills = skills.filter((skill) => skill.slug !== slug);
      return Response.json({ ok: true, slug, status: "active" });
    }
    return new Response(null, { status: 404 });
  }) as typeof fetch;
});
afterEach(cleanup);
afterAll(async () => {
  globalThis.fetch = originalFetch;
  await i18n.changeLanguage("en");
  GlobalRegistrator.unregister();
});

function renderProposals() {
  return render(
    <QueryClientProvider client={queryClient}>
      <PendingSkillProposals />
    </QueryClientProvider>,
  );
}

test("a pending proposal is listed, with its text behind a disclosure", async () => {
  calls.length = 0;
  skills = [PENDING, ACTIVE];
  const view = renderProposals();
  await view.findByText("Relatório semanal");
  // The text is there but folded away, like the Hermes suggestions.
  expect(view.getByText("Ver o que ele propõe")).toBeTruthy();
  expect(view.getByText(/Leia os números da semana/)).toBeTruthy();
  // And a skill that is already live is not offered for a decision.
  expect(view.queryByText("Ata de reunião")).toBeNull();
});

test("approving calls the proposal route with accept", async () => {
  calls.length = 0;
  skills = [PENDING, ACTIVE];
  const view = renderProposals();
  await view.findByText("Relatório semanal");
  fireEvent.click(view.getAllByText("Aprovar")[0] as HTMLElement);
  await waitFor(() =>
    expect(
      calls.some(
        (call) =>
          call.method === "POST" &&
          call.path === "/api/plugins/skills/relatorio-semanal/proposal" &&
          (call.body as { decision?: string })?.decision === "accept",
      ),
    ).toBe(true),
  );
});

test("rejecting calls the same route with decline", async () => {
  calls.length = 0;
  skills = [PENDING, ACTIVE];
  const view = renderProposals();
  await view.findByText("Relatório semanal");
  fireEvent.click(view.getAllByText("Rejeitar")[0] as HTMLElement);
  await waitFor(() =>
    expect(
      calls.some(
        (call) =>
          call.method === "POST" &&
          (call.body as { decision?: string })?.decision === "decline",
      ),
    ).toBe(true),
  );
});

test("nothing waiting draws nothing at all", async () => {
  skills = [ACTIVE];
  const view = renderProposals();
  // The page already explains itself; an empty block would be noise.
  await waitFor(() =>
    expect(view.queryByTestId("pending-skill-proposals")).toBeNull(),
  );
});
