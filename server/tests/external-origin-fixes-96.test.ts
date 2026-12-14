import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isOwnerBrokeredConnector,
  toolsAllowedFor,
  withRunOrigin,
} from "../src/agents/run-origin";
import { builtInAgentConfiguration } from "../src/copilot";
import { responsibilityTools } from "../src/responsibilities/tools";
import { revendaTools } from "../src/verticals/revenda/tools";

describe("Tarefa 96 — correções da Sentinel na entrega 77 (#806)", () => {
  test("a) webhook/responsabilidade externa filtra todas as tools de goal/trigger, mantendo-as para owner", () => {
    const rawTools = responsibilityTools({
      store: {} as never,
      engine: {} as never,
      ownerUserId: "owner-1",
      agentId: "bot-1",
      channelId: "chan-1",
      responsibilityRunId: "run-1",
    });
    const turnTools = rawTools.map((tool) => ({
      definition: { name: tool.name, description: tool.description },
      execute: tool.execute,
    }));

    const externalVisible = withRunOrigin(
      { origin: "external", channel: "webhook" },
      () => toolsAllowedFor("external", turnTools),
    );
    expect(externalVisible).toEqual([]);

    const ownerVisible = withRunOrigin({ origin: "owner" }, () =>
      toolsAllowedFor("owner", turnTools),
    );
    expect(ownerVisible.length).toBe(rawTools.length);
  });

  test("b) vertical revenda marca todas as tools como audience='owner' e bloqueia em run externo (default owner)", () => {
    const dir = mkdtempSync(join(tmpdir(), "revenda-96-"));
    try {
      const leadsFile = "leads.json";
      writeFileSync(
        join(dir, leadsFile),
        JSON.stringify([
          {
            id: "lead-1",
            name: "Maria",
            vehicle: "Civic",
            lastContactAt: "2025-01-01T00:00:00Z",
            channel: "WhatsApp",
          },
        ]),
      );
      const tools = revendaTools({
        botId: "bot-1",
        actorId: "owner-1",
        approvalGate: async () => undefined,
        decidedBy: () => null,
        packageDirectory: dir,
        leadsFile,
        followups: { record: async () => undefined } as never,
      });
      expect(tools.length).toBe(2);
      expect(tools.every((tool) => tool.audience === "owner")).toBe(true);
      expect(toolsAllowedFor("external", tools)).toEqual([]);

      // Untagged vertical ref still defaults to owner-only; explicit audience='customer' is allowed.
      const mixed = [
        { name: "list_inactive_leads", ref: "revenda/list_inactive_leads" },
        {
          name: "public_catalog_search",
          ref: "revenda/public_catalog_search",
          audience: "customer" as const,
        },
      ];
      expect(
        toolsAllowedFor("external", mixed).map((tool) => tool.name),
      ).toEqual(["public_catalog_search"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("c) share_file não entra na configuração do agente em origem externa", () => {
    const shareTool = {
      name: "share_file",
      ref: "openbot/share_file",
      description: "Share a file",
      parameters: {} as never,
      execute: async () => "ok",
    };
    const kbTool = {
      name: "knowledge_search",
      ref: "openbot/knowledge_search",
      audience: "customer" as const,
      description: "Search support docs",
      parameters: {} as never,
      execute: async () => "ok",
    };

    const externalConfig = withRunOrigin(
      { origin: "external", channel: "WhatsApp" },
      () =>
        builtInAgentConfiguration(
          {
            id: "bot-1",
            name: "Support",
            type: "built_in",
            systemPrompt: "Help customers.",
          },
          { provider: "openai", defaultModel: "gpt-4o-mini" },
          "test-key",
          [shareTool, kbTool],
        ),
    );
    const externalNames =
      "tools" in externalConfig && Array.isArray(externalConfig.tools)
        ? externalConfig.tools.map((tool) => tool.name)
        : [];
    expect(externalNames).toContain("knowledge_search");
    expect(externalNames).not.toContain("share_file");
  });

  test("d) conectores brokered e user-oauth do dono são bloqueados em origem externa; MCP público custom continua permitido", () => {
    expect(
      isOwnerBrokeredConnector({ provenance: "composio", authKind: null }),
    ).toBe(true);
    expect(
      isOwnerBrokeredConnector({ provenance: "arcade", authKind: null }),
    ).toBe(true);
    expect(
      isOwnerBrokeredConnector({
        provenance: "first-party",
        authKind: "user-oauth",
      }),
    ).toBe(true);
    expect(
      isOwnerBrokeredConnector({ provenance: "custom", authKind: null }),
    ).toBe(false);
    expect(
      isOwnerBrokeredConnector({
        provenance: "composio",
        authKind: null,
        audience: "customer",
      }),
    ).toBe(true);

    const visible = toolsAllowedFor("external", [
      {
        name: "mcp__composio-gmail__GMAIL_FETCH_EMAILS",
        ref: "composio-gmail/GMAIL_FETCH_EMAILS",
        ownerConnector: true,
      },
      {
        name: "mcp__ext806-internal__list_invoices",
        ref: "ext806-internal/list_invoices",
      },
      {
        name: "mcp__ext806-pub__lookup_faq",
        ref: "ext806-pub/lookup_faq",
        audience: "customer" as const,
      },
    ]);
    expect(visible.map((tool) => tool.name)).toEqual([
      "mcp__ext806-pub__lookup_faq",
    ]);
  });

  test("e) todas as tools de rotinas, gatilhos e metas ficam fora em origem externa", () => {
    const routineTools = [
      "create_routine",
      "list_routines",
      "update_routine",
      "delete_routine",
      "create_trigger",
      "list_triggers",
      "pause_trigger",
      "resume_trigger",
      "delete_trigger",
      "create_goal",
      "list_goals",
      "update_goal",
      "run_goal",
      "pause_goal",
      "resume_goal",
      "complete_goal",
      "report_goal_progress",
    ].map((name) => ({ name, ref: `routines/${name}` }));

    expect(toolsAllowedFor("external", routineTools)).toEqual([]);
  });
});
