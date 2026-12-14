import { describe, expect, test } from "bun:test";
import {
  createKnowledgeScopeResolver,
  type KnowledgeScopeReader,
} from "../src/knowledge/scope";

const PERSONAL = "00000000-0000-4000-8000-000000000001";
const COMPANY_A = "00000000-0000-4000-8000-000000000002";
const COMPANY_B = "00000000-0000-4000-8000-000000000003";
const COMPANY_BOUND = "00000000-0000-4000-8000-000000000004";

function reader(overrides: Partial<KnowledgeScopeReader> = {}) {
  return createKnowledgeScopeResolver({
    isMember: async (id) => id === "person-1" || id === "person-2",
    personalBaseIds: async (id) =>
      id === "person-1" ? [PERSONAL] : id === "person-2" ? [] : [],
    companyBaseIds: async () => [COMPANY_B, COMPANY_A],
    boundCompanyBaseIds: async (agentId) =>
      agentId === "bot-1" ? [COMPANY_BOUND] : [],
    ...overrides,
  });
}

describe("resolveKnowledgeScope", () => {
  test("a member reaches their own bases and every company base", async () => {
    const scope = await reader()({ actorId: "person-1", agentId: "bot-1" });
    expect(scope.memberUserId).toBe("person-1");
    expect(scope.personalBaseIds).toEqual([PERSONAL]);
    expect(scope.companyBaseIds).toEqual([COMPANY_A, COMPANY_B]);
    expect(scope.baseIds).toEqual([PERSONAL, COMPANY_A, COMPANY_B]);
  });

  test("a member with no personal base still reaches the company's", async () => {
    const scope = await reader()({ actorId: "person-2", agentId: "bot-1" });
    expect(scope.personalBaseIds).toEqual([]);
    expect(scope.companyBaseIds).toEqual([COMPANY_A, COMPANY_B]);
  });

  test("a member's run does not narrow to the Bot's bindings", async () => {
    const scope = await reader()({ actorId: "person-1", agentId: "bot-1" });
    expect(scope.companyBaseIds).not.toContain(COMPANY_BOUND);
    expect(scope.companyBaseIds).toEqual([COMPANY_A, COMPANY_B]);
  });

  test("a run with no member reaches only the company bases bound to the Bot", async () => {
    const scope = await reader()({ actorId: null, agentId: "bot-1" });
    expect(scope.memberUserId).toBeNull();
    expect(scope.personalBaseIds).toEqual([]);
    expect(scope.companyBaseIds).toEqual([COMPANY_BOUND]);
    expect(scope.baseIds).toEqual([COMPANY_BOUND]);
  });

  test("a visitor id that is not a member gets no personal base", async () => {
    const scope = await reader()({
      actorId: "visitor-abc",
      agentId: "bot-1",
    });
    expect(scope.memberUserId).toBeNull();
    expect(scope.personalBaseIds).toEqual([]);
    expect(scope.baseIds).toEqual([COMPANY_BOUND]);
  });

  test("a non-member with no Bot gets nothing", async () => {
    const scope = await reader()({ actorId: "visitor-abc", agentId: null });
    expect(scope.baseIds).toEqual([]);
  });

  test("nobody and no Bot gets nothing", async () => {
    const scope = await reader()({});
    expect(scope.baseIds).toEqual([]);
  });

  test("blank ids are treated as absent", async () => {
    const scope = await reader()({ actorId: "   ", agentId: "" });
    expect(scope.baseIds).toEqual([]);
  });

  test("duplicate ids are removed and sorted", async () => {
    const scope = await reader({
      personalBaseIds: async () => [PERSONAL, PERSONAL],
      companyBaseIds: async () => [COMPANY_A, COMPANY_A],
    })({ actorId: "person-1" });
    expect(scope.baseIds).toEqual([PERSONAL, COMPANY_A]);
  });
});
