import { expect, test } from "bun:test";
import { routineDetails } from "../src/components/approvals/approval-details";

/*
 * CEO, 15/11: the approval for a routine a leader hands to a member showed "Assignee bot ID:
 * agent_23abc…" and a raw cron. A person must read who runs it, by name, and when, as words.
 */

const names: Record<string, string> = {
  member: "Membro Teste",
  leader: "Líder Teste",
};
const nameOf = (id: string) => names[id];

test("a delegated routine names the member who runs it, never the ID, and says when in words", () => {
  const rows = routineDetails(
    {
      title: "Resumo semanal de vendas",
      instruction: "Preparar o resumo semanal de vendas",
      assigneeBotId: "member",
      cron: "0 9 * * 1",
      timezone: "America/Sao_Paulo",
    },
    "leader",
    nameOf,
  );
  expect(rows).toEqual([
    { label: "Title", value: "Resumo semanal de vendas" },
    { label: "Instruction", value: "Preparar o resumo semanal de vendas" },
    { label: "Responsible", value: "Membro Teste" },
    { label: "When", value: "Mondays at 09:00 (America/Sao Paulo)" },
  ]);
  expect(JSON.stringify(rows)).not.toContain('member"');
});

test("without a member, the agent asking is the one responsible", () => {
  const rows = routineDetails(
    { title: "Lembrete", cron: "30 18 * * *" },
    "leader",
    nameOf,
  );
  expect(rows).toContainEqual({ label: "Responsible", value: "Líder Teste" });
  expect(rows).toContainEqual({ label: "When", value: "Every day at 18:30" });
});

test("an unknown agent is left out rather than shown as an ID", () => {
  const rows = routineDetails(
    { assigneeBotId: "agent_unknown" },
    undefined,
    nameOf,
  );
  expect(rows.some((row) => row.label === "Responsible")).toBe(false);
});
