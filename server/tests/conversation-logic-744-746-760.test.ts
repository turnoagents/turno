import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Message } from "@ag-ui/core";
import {
  createFullAccessRequestService,
  createPostgresFullAccessRequestStore,
  createRequestFullAccessTool,
} from "../src/approvals/full-access-requests";
import type { AuditEventInput, AuditStore } from "../src/audit";
import {
  fitHistoryForModel,
  HIGH_WATERMARK_SHARE,
  LOW_WATERMARK_SHARE,
  MAX_SYNCHRONOUS_TOKENIZE_BUDGET,
  OMITTED_HISTORY_MESSAGE_ID,
  resolveContextBudget,
} from "../src/conversation/context-fit";
import {
  CONVERSATION_STATE_MESSAGE_ID,
  createConversationContextService,
  formatStateMarkdown,
  parseContextChatCommand,
} from "../src/conversation/context-state";
import { createConversationLogicRoutes } from "../src/conversation/routes";
import {
  buildConversationProjectTurnContext,
  createConversationProjectService,
  type DirectConversationRecord,
  formatProjectFilesList,
  MAX_PROJECT_FILE_LINES,
  MAX_PROJECT_FILES_CHARS,
  PROJECT_TOOL_READ_HINT,
  type ProjectDirectoryRecord,
} from "../src/projects/conversation-project";

function createMemoryAuditStore() {
  const events: AuditEventInput[] = [];
  const store: AuditStore = {
    async insert(event) {
      events.push(event);
    },
  };
  return { events, store };
}

describe("Part A (#744) — Agent requests Full Access in a conversation", () => {
  test("creates at most one open request per conversation; refuses a second request after denial until the person sends a new message", async () => {
    const audit = createMemoryAuditStore();
    const service = createFullAccessRequestService({
      auditStore: audit.store,
      getModeCap: () => "full",
      getBaseMode: () => "auto",
    });

    const first = await service.requestFullAccess({
      ownerUserId: "user-1",
      threadId: "thread-a",
      channelId: "channel-a",
      botId: "bot-alpha",
      reason: "Preciso instalar pacotes fora da pasta liberada.",
      blockedAction: "brew install jq",
    });
    expect(first.request.status).toBe("pending");
    expect(first.event.state).toBe("requested");

    // A second request while the first is still pending is refused with 409 already_pending.
    await expect(
      service.requestFullAccess({
        ownerUserId: "user-1",
        threadId: "thread-a",
        botId: "bot-alpha",
        reason: "Tentando pedir de novo.",
        blockedAction: "brew install ripgrep",
      }),
    ).rejects.toMatchObject({
      code: "already_pending",
      status: 409,
    });

    // Person clicks "Agora não" (deny).
    const denied = await service.decide({
      requestId: first.request.id,
      decision: "deny",
      caller: { userId: "user-1", viaApiToken: false, isAgentOrBot: false },
    });
    expect(denied.request.status).toBe("denied");
    expect(denied.event.state).toBe("denied");

    // Asking again in the same conversation before a new message from the person is refused.
    await expect(
      service.requestFullAccess({
        ownerUserId: "user-1",
        threadId: "thread-a",
        botId: "bot-alpha",
        reason: "Insistindo no mesmo turno.",
        blockedAction: "brew install jq",
      }),
    ).rejects.toMatchObject({
      code: "declined_until_next_user_message",
      status: 409,
    });

    // Once the person sends a new message, the agent can ask again.
    service.recordPersonMessage({
      ownerUserId: "user-1",
      threadId: "thread-a",
      botId: "bot-alpha",
    });
    const afterMessage = await service.requestFullAccess({
      ownerUserId: "user-1",
      threadId: "thread-a",
      botId: "bot-alpha",
      reason: "Agora você pediu para instalar o pacote globalmente.",
      blockedAction: "brew install jq",
    });
    expect(afterMessage.request.status).toBe("pending");
  });

  test("agent, bot, and API/OAuth bearer token receive HTTP 403 on the decision route", async () => {
    const fullAccess = createFullAccessRequestService({
      getModeCap: () => "full",
      getBaseMode: () => "auto",
    });
    const { request: pending } = await fullAccess.requestFullAccess({
      ownerUserId: "user-1",
      threadId: "thread-sec",
      botId: "bot-alpha",
      reason: "Executar script de migração no host.",
      blockedAction: "./scripts/migrate.sh",
    });

    const router = createConversationLogicRoutes({
      fullAccess,
    });

    // 1. Agent token trying to approve its own request -> 403
    const agentRes = await router.fetch(
      new Request(
        `http://localhost/api/approvals/full-access/${pending.id}/decision`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-openbot-user-id": "user-1",
            "x-openbot-agent-token": "agent-secret-token",
          },
          body: JSON.stringify({ decision: "allow" }),
        },
      ),
    );
    expect(agentRes.status).toBe(403);
    expect(await agentRes.json()).toMatchObject({
      error: "human_session_required",
    });

    // 2. API / OAuth bearer token trying to approve -> 403
    const apiTokenRes = await router.fetch(
      new Request(
        `http://localhost/api/approvals/full-access/${pending.id}/decision`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-openbot-user-id": "user-1",
            authorization: "Bearer oba_live_token_123",
          },
          body: JSON.stringify({ decision: "allow" }),
        },
      ),
    );
    expect(apiTokenRes.status).toBe(403);
    expect(await apiTokenRes.json()).toMatchObject({
      error: "human_session_required",
    });

    // 3. Bot header trying to approve -> 403
    const botRes = await router.fetch(
      new Request(
        `http://localhost/api/approvals/full-access/${pending.id}/decision`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-openbot-user-id": "user-1",
            "x-openbot-bot-id": "bot-alpha",
          },
          body: JSON.stringify({ decision: "allow" }),
        },
      ),
    );
    expect(botRes.status).toBe(403);

    // 4. Human session succeeds -> 200
    const humanRes = await router.fetch(
      new Request(
        `http://localhost/api/approvals/full-access/${pending.id}/decision`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-openbot-user-id": "user-1",
          },
          body: JSON.stringify({ decision: "allow" }),
        },
      ),
    );
    expect(humanRes.status).toBe(200);
    const body = (await humanRes.json()) as {
      request: { status: string; effectiveMode: string };
    };
    expect(body.request.status).toBe("approved");
    expect(body.request.effectiveMode).toBe("full");
  });

  test("respects admin modeCap: blocks approval when modeCap !== 'full' and names the admin who can unlock it", async () => {
    let currentCap: "manual" | "auto" | "full" = "auto";
    const service = createFullAccessRequestService({
      getModeCap: () => currentCap,
      getBaseMode: () => "auto",
      getActiveAdmin: () => ({
        name: "Marina Costa",
        email: "marina@empresa.com.br",
      }),
    });

    const tool = createRequestFullAccessTool({
      service,
      ownerUserId: "user-1",
      threadId: "thread-cap",
      botId: "bot-alpha",
    });

    const toolOut = JSON.parse(
      await tool.execute({
        reason: "Compilar binário fora do workspace.",
        blockedAction: "cargo build --release",
      }),
    ) as {
      ok: boolean;
      status: string;
      blockedByAdmin?: { adminName?: string };
      message: string;
    };
    expect(toolOut.ok).toBe(false);
    expect(toolOut.status).toBe("blocked_by_admin");
    expect(toolOut.blockedByAdmin?.adminName).toBe("Marina Costa");
    expect(toolOut.message).toContain("Marina Costa");

    // Also verify when cap drops from 'full' to 'auto' after request creation but before decision:
    currentCap = "full";
    const { request: pending } = await service.requestFullAccess({
      ownerUserId: "user-1",
      threadId: "thread-cap-2",
      botId: "bot-alpha",
      reason: "Rodar container local.",
      blockedAction: "docker compose up -d",
    });
    expect(pending.status).toBe("pending");

    currentCap = "manual";
    const router = createConversationLogicRoutes({ fullAccess: service });
    const res = await router.fetch(
      new Request(
        `http://localhost/api/approvals/full-access/${pending.id}/decision`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-openbot-user-id": "user-1",
          },
          body: JSON.stringify({ decision: "allow" }),
        },
      ),
    );
    expect(res.status).toBe(403);
    const json = (await res.json()) as {
      status: string;
      blockedByAdmin: { adminName: string; modeCap: string };
    };
    expect(json.status).toBe("blocked_by_admin");
    expect(json.blockedByAdmin.adminName).toBe("Marina Costa");
    expect(json.blockedByAdmin.modeCap).toBe("manual");
  });

  test("scopes Full Access strictly to (threadId, botId), never alters other conversations or agents, and reverts to previousMode on end", async () => {
    const audit = createMemoryAuditStore();
    const service = createFullAccessRequestService({
      auditStore: audit.store,
      getModeCap: () => "full",
      getBaseMode: () => "manual",
    });

    const { request } = await service.requestFullAccess({
      ownerUserId: "user-1",
      threadId: "thread-1",
      botId: "bot-1",
      reason: "Instalar dependências do sistema.",
      blockedAction: "apt-get update",
      previousMode: "manual",
    });
    await service.decide({
      requestId: request.id,
      decision: "allow",
      caller: { userId: "user-1" },
    });

    // Active ONLY in thread-1 for bot-1
    expect(
      service.effectiveModeFor({
        ownerUserId: "user-1",
        threadId: "thread-1",
        botId: "bot-1",
        baseMode: "manual",
      }),
    ).toBe("full");

    // Another conversation (thread-2) with the same agent stays on 'manual'
    expect(
      service.effectiveModeFor({
        ownerUserId: "user-1",
        threadId: "thread-2",
        botId: "bot-1",
        baseMode: "manual",
      }),
    ).toBe("manual");

    // Another agent (bot-2) in the same conversation stays on 'manual'
    expect(
      service.effectiveModeFor({
        ownerUserId: "user-1",
        threadId: "thread-1",
        botId: "bot-2",
        baseMode: "manual",
      }),
    ).toBe("manual");

    // Ending via "Encerrar agora" restores previousMode ('manual') and records audit
    const ended = await service.endForConversation({
      ownerUserId: "user-1",
      threadId: "thread-1",
      botId: "bot-1",
      reason: "person_ended",
      caller: { userId: "user-1" },
    });
    expect(ended.ended).toBe(true);
    expect(ended.restoredMode).toBe("manual");
    expect(ended.event?.state).toBe("ended");

    expect(
      service.effectiveModeFor({
        ownerUserId: "user-1",
        threadId: "thread-1",
        botId: "bot-1",
        baseMode: "manual",
      }),
    ).toBe("manual");

    // The state the pill reads after ending names the restored mode, not a hardcoded default.
    const stateAfterEnd = await service.stateForConversation({
      ownerUserId: "user-1",
      threadId: "thread-1",
      botId: "bot-1",
      baseMode: "manual",
    });
    expect(stateAfterEnd.active).toBe(false);
    expect(stateAfterEnd.effectiveMode).toBe("manual");
    expect(stateAfterEnd.previousMode).toBe("manual");

    // Audit recorded requested, approved, and ended
    expect(
      audit.events.map((e) => (e.payload as { kind: string }).kind),
    ).toEqual([
      "full_access.requested",
      "full_access.approved",
      "full_access.ended",
    ]);
  });
});

describe("Part B (#746) — Project linked to a 1:1 conversation", () => {
  test("lists linkable projects with search, enforces project view permission on link, and records audit", async () => {
    const audit = createMemoryAuditStore();
    const projects = new Map<string, ProjectDirectoryRecord>([
      [
        "proj-alpha",
        {
          id: "proj-alpha",
          name: "Lançamento Outono",
          description: "Campanha Q2",
          instructions: "Responda sempre com referências ao guia de marca.",
          memberUserIds: ["user-1"],
          files: [
            {
              name: "guia-marca.pdf",
              path: "/api/channels/ch-1/attachments/att-1",
              sizeBytes: 245_760,
              content: "ESTE CONTEÚDO NUNCA DEVE ENTRAR NO PROMPT",
            },
          ],
        },
      ],
      [
        "proj-secret",
        {
          id: "proj-secret",
          name: "Projeto Confidencial Diretoria",
          description: "Apenas user-2",
          instructions: "Segredo.",
          memberUserIds: ["user-2"],
          files: [],
        },
      ],
    ]);

    const conversations = new Map<string, DirectConversationRecord>([
      [
        "ch-direct",
        {
          channelId: "ch-direct",
          threadId: "th-direct",
          ownerUserId: "user-1",
          agentIds: ["bot-1"],
          projectId: null,
        },
      ],
      [
        "ch-group",
        {
          channelId: "ch-group",
          threadId: "th-group",
          ownerUserId: "user-1",
          agentIds: ["bot-1", "bot-2"],
          projectId: null,
        },
      ],
    ]);

    const projectService = createConversationProjectService({
      projects,
      conversations,
      auditStore: audit.store,
    });
    const router = createConversationLogicRoutes({
      projects: projectService,
    });

    // 1. List linkable projects for user-1 (only sees proj-alpha, not proj-secret)
    const listRes = await router.fetch(
      new Request("http://localhost/api/channels/linkable-projects?q=outono", {
        headers: { "x-openbot-user-id": "user-1" },
      }),
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      projects: Array<{ id: string; name: string }>;
    };
    expect(listJson.projects).toHaveLength(1);
    expect(listJson.projects[0]?.id).toBe("proj-alpha");

    // 2. Trying to link a project the user does not have permission to view -> 403
    const forbiddenRes = await router.fetch(
      new Request("http://localhost/api/channels/ch-direct/project", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          "x-openbot-user-id": "user-1",
        },
        body: JSON.stringify({ projectId: "proj-secret" }),
      }),
    );
    expect(forbiddenRes.status).toBe(403);
    expect(await forbiddenRes.json()).toMatchObject({
      error: "project_access_denied",
    });

    // 3. Trying to link on a non-1:1 conversation -> 400
    const groupRes = await router.fetch(
      new Request("http://localhost/api/channels/ch-group/project", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          "x-openbot-user-id": "user-1",
        },
        body: JSON.stringify({ projectId: "proj-alpha" }),
      }),
    );
    expect(groupRes.status).toBe(400);

    // 4. Linking proj-alpha to 1:1 conversation succeeds -> 200
    const linkRes = await router.fetch(
      new Request("http://localhost/api/channels/ch-direct/project", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          "x-openbot-user-id": "user-1",
        },
        body: JSON.stringify({ projectId: "proj-alpha" }),
      }),
    );
    expect(linkRes.status).toBe(200);

    // 5. Turn context receives project instructions + file metadata (name, path, size) + tool hint, NEVER file contents
    const turnContext = await projectService.loadTurnContext(
      { id: "user-1", role: "user" },
      "th-direct",
    );
    expect(turnContext).not.toBeNull();
    expect(turnContext?.formattedPromptBlock).toContain(
      "<project_instructions>",
    );
    expect(turnContext?.formattedPromptBlock).toContain(
      "Responda sempre com referências ao guia de marca.",
    );
    expect(turnContext?.formattedPromptBlock).toContain("<project_files>");
    expect(turnContext?.formattedPromptBlock).toContain("guia-marca.pdf");
    expect(turnContext?.formattedPromptBlock).toContain(
      "/api/channels/ch-1/attachments/att-1",
    );
    expect(turnContext?.formattedPromptBlock).toContain(PROJECT_TOOL_READ_HINT);
    expect(turnContext?.formattedPromptBlock).not.toContain(
      "ESTE CONTEÚDO NUNCA DEVE ENTRAR NO PROMPT",
    );

    // 6. Unlinking removes project context immediately on the very next turn
    const unlinkRes = await router.fetch(
      new Request("http://localhost/api/channels/ch-direct/project", {
        method: "DELETE",
        headers: { "x-openbot-user-id": "user-1" },
      }),
    );
    expect(unlinkRes.status).toBe(200);
    const nextTurnContext = await projectService.loadTurnContext(
      { id: "user-1", role: "user" },
      "th-direct",
    );
    expect(nextTurnContext).toBeNull();
    expect(audit.events).toHaveLength(2);
  });

  test("enforces line and character ceilings on the project file list and never leaks file content", () => {
    const manyFiles = Array.from({ length: 100 }, (_, index) => ({
      name: `documento-${index + 1}.md`,
      path: `/files/projeto/documento-${index + 1}.md`,
      sizeBytes: (index + 1) * 1024,
      content: `SEGREDO_INTERNO_DO_ARQUIVO_${index + 1}`,
    }));

    const formatted = formatProjectFilesList(manyFiles, {
      maxLines: MAX_PROJECT_FILE_LINES,
      maxChars: MAX_PROJECT_FILES_CHARS,
    });

    expect(formatted.files.length).toBeLessThanOrEqual(MAX_PROJECT_FILE_LINES);
    expect(formatted.truncated).toBe(true);
    expect(formatted.linesText.length).toBeLessThanOrEqual(
      MAX_PROJECT_FILES_CHARS + 80,
    );
    expect(formatted.linesText).not.toContain("SEGREDO_INTERNO_DO_ARQUIVO_");

    const built = buildConversationProjectTurnContext({
      projectId: "proj-1",
      projectName: "Projeto Grande",
      instructions: "Use apenas dados verificados.",
      files: manyFiles,
    });
    expect(built?.truncatedFiles).toBe(true);
    expect(built?.formattedPromptBlock).toContain("omitted by limit");
  });
});

describe("Part C (#760) — Context window, hysteresis, and STATE.md before compaction", () => {
  test("removes fixed 80k cap: respects 400k Claude Opus default and 1M Gemini default while keeping synchronous tokenize budget cheap", () => {
    // 1. Verify Claude Opus default is 400_000 in resolveContextBudget / model-catalogue
    const opusBudget = resolveContextBudget("anthropic", "claude-opus-4-6");
    expect(opusBudget.contextWindow).toBe(400_000);
    expect(opusBudget.maxOutputTokens).toBe(64_000);

    // 2. Verify a 150k-token conversation is NOT cut on a 400k window (previously cut at 80k)
    const msgChunk = "The quick brown fox jumps over the lazy dog. ".repeat(
      220,
    ); // ~2,200 tokens per message
    const messages: Message[] = Array.from({ length: 60 }, (_, idx) => ({
      id: `m-${idx + 1}`,
      role: idx % 2 === 0 ? ("user" as const) : ("assistant" as const),
      content: msgChunk,
    }));

    const fit400k = fitHistoryForModel(messages, {
      contextWindow: 400_000,
      conversationLimitTokens: 400_000,
      maxOutputTokens: 64_000,
    });
    expect(fit400k.omittedMessages).toBe(0);
    expect(fit400k.highWatermarkTokens).toBe(
      Math.floor((400_000 - 64_000) * HIGH_WATERMARK_SHARE),
    );
    expect(fit400k.lowWatermarkTokens).toBe(
      Math.floor((400_000 - 64_000) * LOW_WATERMARK_SHARE),
    );
    expect(fit400k.encodedTokens).toBeLessThanOrEqual(
      Math.ceil(MAX_SYNCHRONOUS_TOKENIZE_BUDGET * 1.25),
    );
  });

  test("custom per-conversation limit via route and /context command, plus usage breakdown by type", async () => {
    const contextService = createConversationContextService();
    const router = createConversationLogicRoutes({
      context: contextService,
      resolveConversationMessages: async () => ({
        botId: "bot-alpha",
        provider: "anthropic",
        model: "claude-opus-4-6",
        instructionsText: "Você é um engenheiro de software sênior.",
        toolsText: "computer_bash, computer_read_file, request_full_access",
        memoryText: "O cliente prefere respostas em português.",
        filesText: "README.md (4 KB), schema.ts (12 KB)",
        messages: [
          {
            id: "u1",
            role: "user",
            content: "Analise a arquitetura do servidor.",
          },
          {
            id: "a1",
            role: "assistant",
            content: "A arquitetura separa rotas, serviços e banco de dados.",
          },
        ],
      }),
    });

    // 1. Default window for Claude Opus is 400,000
    const usageRes1 = await router.fetch(
      new Request(
        "http://localhost/api/conversations/thread-ctx/context-usage",
        {
          headers: { "x-openbot-user-id": "user-1" },
        },
      ),
    );
    expect(usageRes1.status).toBe(200);
    const usage1 = (await usageRes1.json()) as {
      totalTokens: number;
      windowTokens: number;
      modelDefaultWindowTokens: number;
      customLimitTokens: number | null;
      freeTokens: number;
      usageByType: {
        instructions: number;
        tools: number;
        memory: number;
        messages: number;
        files: number;
      };
    };
    expect(usage1.windowTokens).toBe(200_000);
    expect(usage1.modelDefaultWindowTokens).toBe(400_000);
    expect(usage1.customLimitTokens).toBeNull();
    expect(usage1.usageByType.instructions).toBeGreaterThan(0);
    expect(usage1.usageByType.tools).toBeGreaterThan(0);
    expect(usage1.usageByType.memory).toBeGreaterThan(0);
    expect(usage1.usageByType.messages).toBeGreaterThan(0);
    expect(usage1.usageByType.files).toBeGreaterThan(0);
    expect(usage1.totalTokens).toBe(
      usage1.usageByType.instructions +
        usage1.usageByType.tools +
        usage1.usageByType.memory +
        usage1.usageByType.messages +
        usage1.usageByType.files,
    );
    expect(usage1.freeTokens).toBe(usage1.windowTokens - usage1.totalTokens);

    // 2. Limit via chat command `/context 120k`
    expect(parseContextChatCommand("/context 120k")).toEqual({
      kind: "set",
      tokens: 120_000,
    });
    const setRes = await router.fetch(
      new Request(
        "http://localhost/api/conversations/thread-ctx/context-limit",
        {
          method: "PUT",
          headers: {
            "content-type": "application/json",
            "x-openbot-user-id": "user-1",
          },
          body: JSON.stringify({ command: "/context 120k" }),
        },
      ),
    );
    expect(setRes.status).toBe(200);
    expect(await setRes.json()).toMatchObject({
      windowTokens: 120_000,
      customLimitTokens: 120_000,
    });

    // 2b. The numeric body uses the screen contract's `customLimitTokens`.
    const numericRes = await router.fetch(
      new Request(
        "http://localhost/api/conversations/thread-ctx/context-limit",
        {
          method: "PUT",
          headers: {
            "content-type": "application/json",
            "x-openbot-user-id": "user-1",
          },
          body: JSON.stringify({
            customLimitTokens: 90_000,
            modelDefaultWindowTokens: 400_000,
          }),
        },
      ),
    );
    expect(numericRes.status).toBe(200);
    expect(await numericRes.json()).toMatchObject({
      windowTokens: 90_000,
      customLimitTokens: 90_000,
      modelDefaultWindowTokens: 400_000,
    });

    // 3. Reset via `/context reset`
    const resetRes = await router.fetch(
      new Request(
        "http://localhost/api/conversations/thread-ctx/context-limit",
        {
          method: "PUT",
          headers: {
            "content-type": "application/json",
            "x-openbot-user-id": "user-1",
          },
          body: JSON.stringify({ command: "/context reset" }),
        },
      ),
    );
    expect(resetRes.status).toBe(200);
    expect(await resetRes.json()).toMatchObject({
      windowTokens: 200_000,
      customLimitTokens: null,
      modelDefaultWindowTokens: 400_000,
    });
  });

  test("CEO Decision (07/12): before automatic or manual compaction, updates STATE.md (4 sections), emits saving_state -> compacting -> compacted, and reinjects STATE.md right after the summary", async () => {
    const emitted: string[] = [];
    const contextService = createConversationContextService({
      onCompactionEvent: (event) => {
        emitted.push(event.state);
      },
    });

    const longText =
      "Detailed discussion about database migrations and indexes. ".repeat(80);
    const messages: Message[] = [
      { id: "sys-1", role: "system", content: "System instructions." },
      ...Array.from({ length: 30 }, (_, index) => ({
        id: `msg-${index + 1}`,
        role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
        content: `Turn ${index + 1}: ${longText}`,
      })),
    ];

    const compacted = await contextService.compactNow({
      threadId: "thread-compact-1",
      botId: "bot-alpha",
      messages,
      modelDefaultWindowTokens: 32_000,
      maxOutputTokens: 4_000,
      stateInput: {
        objetivo: "Concluir as tarefas #744, #746 e #760 no servidor.",
        decisoes: "Usar STATE.md por conversa com 4 seções fixas.",
        falta: "Gerar relatório final com Contrato para a tela.",
        arquivosEmUso: [
          "server/src/conversation/context-fit.ts",
          "server/src/conversation/context-state.ts",
        ],
      },
    });

    // 1. UI events emitted in exact order: saving_state -> compacting -> compacted
    expect(emitted).toEqual(["saving_state", "compacting", "compacted"]);

    // 2. STATE.md is saved per conversation in the 4-section format
    expect(compacted.state.markdown).toContain("## Objetivo");
    expect(compacted.state.markdown).toContain("## Decisões");
    expect(compacted.state.markdown).toContain("## Falta");
    expect(compacted.state.markdown).toContain("## Arquivos em uso");
    expect(compacted.state.path).toContain(
      "bot-alpha/conversations/thread-compact-1/STATE.md",
    );

    // 3. STATE.md returns into the conversation context right after the summary/omission marker
    const omissionIdx = compacted.messages.findIndex(
      (m) => m.id === OMITTED_HISTORY_MESSAGE_ID,
    );
    const stateIdx = compacted.messages.findIndex(
      (m) => m.id === CONVERSATION_STATE_MESSAGE_ID,
    );
    expect(omissionIdx).toBeGreaterThanOrEqual(0);
    expect(stateIdx).toBe(omissionIdx + 1);
    expect(String(compacted.messages[stateIdx]?.content)).toContain(
      "<conversation_state>",
    );
    expect(String(compacted.messages[stateIdx]?.content)).toContain(
      "Concluir as tarefas #744, #746 e #760 no servidor.",
    );
  });

  test("engines with native compaction (claude-code, codex) receive STATE.md save instruction first and native /compact command second, and report readOnlyWindow", async () => {
    const contextService = createConversationContextService();

    const usage = contextService.getContextUsage({
      threadId: "thread-cc",
      botId: "bot-claude-code",
      engine: "claude-code",
      messages: [{ id: "u1", role: "user", content: "Olá" }],
    });
    expect(usage.readOnlyWindow).toBe(true);
    expect(usage.readOnlyReason).toContain("resume automaticamente");

    // Trying to customize the context window on a native-compacting engine is refused with 409
    expect(() =>
      contextService.setCustomLimit({
        threadId: "thread-cc",
        customLimitTokens: 50_000,
        engine: "claude-code",
      }),
    ).toThrow();

    // Compacting on claude-code dispatches first save_state_instruction, second native_compact (/compact)
    const compactOut = await contextService.compactNow({
      threadId: "thread-cc",
      botId: "bot-claude-code",
      engine: "claude-code",
      messages: [
        { id: "u1", role: "user", content: "Refatore o módulo de contexto." },
        {
          id: "a1",
          role: "assistant",
          content: "Vou atualizar context-fit.ts.",
        },
      ],
    });

    expect(compactOut.nativeEngineSequence).toHaveLength(2);
    expect(compactOut.nativeEngineSequence?.[0]?.step).toBe(
      "save_state_instruction",
    );
    expect(compactOut.nativeEngineSequence?.[0]?.payload).toContain("STATE.md");
    expect(compactOut.nativeEngineSequence?.[1]?.step).toBe("native_compact");
    expect(compactOut.nativeEngineSequence?.[1]?.payload).toBe("/compact");
    expect(
      formatStateMarkdown({
        objetivo: "Teste",
        decisoes: "OK",
        falta: "Nada",
        arquivosEmUso: ["a.ts"],
      }),
    ).toContain("# STATE.md");
  });

  test("16b production integration: Postgres stores, disk STATE.md persistence, decideAction with fullAccessGranted, ChannelEventHub delivery, and fitHistoryInTurn automatic compaction", async () => {
    const savedFullAccessRows = new Map<string, Record<string, unknown>>();
    const deliveredChannelEvents: Array<Record<string, unknown>> = [];
    const mockChannelEvents = {
      deliver(event: Record<string, unknown>) {
        deliveredChannelEvents.push(event);
      },
      subscribe: () => () => {},
    };
    const pgStore = createPostgresFullAccessRequestStore({
      execute: async (query: { text: string; values: unknown[] }) => {
        if (query.text.includes("INSERT INTO approval_full_access_requests")) {
          const [
            id,
            owner_user_id,
            thread_id,
            channel_id,
            bot_id,
            reason,
            blocked_action,
            status,
            previous_mode,
            effective_mode,
            decided_by_user_id,
            decided_at,
            ended_at,
            ended_reason,
            blocked_by_admin,
            user_turns_at_request,
            user_turns_at_decision,
            created_at,
          ] = query.values;
          savedFullAccessRows.set(String(id), {
            id,
            owner_user_id,
            thread_id,
            channel_id,
            bot_id,
            reason,
            blocked_action,
            status,
            previous_mode,
            effective_mode,
            decided_by_user_id,
            decided_at,
            ended_at,
            ended_reason,
            blocked_by_admin,
            user_turns_at_request,
            user_turns_at_decision,
            created_at,
          });
          return [];
        }
        if (query.text.includes("WHERE id = $1")) {
          const row = savedFullAccessRows.get(String(query.values[0]));
          return row ? [row] : [];
        }
        return [...savedFullAccessRows.values()];
      },
    });

    const fullAccess1 = createFullAccessRequestService({
      store: pgStore,
      channelEvents: mockChannelEvents as never,
      getModeCap: () => "full",
      getBaseMode: () => "manual",
    });
    const reqOut = await fullAccess1.requestFullAccess({
      ownerUserId: "user-prod",
      threadId: "thread-prod",
      channelId: "ch-prod",
      botId: "bot-prod",
      reason: "Executar comando fora da pasta em produção.",
      blockedAction: "npm install -g typescript",
    });
    await fullAccess1.decide({
      requestId: reqOut.request.id,
      decision: "allow",
      caller: { userId: "user-prod" },
    });

    const fullAccessHydrated = createFullAccessRequestService({
      store: pgStore,
      getModeCap: () => "full",
      getBaseMode: () => "manual",
    });
    await fullAccessHydrated.hydrate();
    expect(
      fullAccessHydrated.isConversationFullAccessActive({
        ownerUserId: "user-prod",
        threadId: "thread-prod",
        botId: "bot-prod",
      }),
    ).toBe(true);
    expect(
      fullAccessHydrated.effectiveModeFor({
        ownerUserId: "user-prod",
        threadId: "thread-prod",
        botId: "bot-prod",
        baseMode: "manual",
        modeCap: "full",
      }),
    ).toBe("full");

    // Postgres-backed conversationProjectService (#746)
    let channelProjectIdInDb: string | null = null;
    const projectProd = createConversationProjectService({
      database: {
        execute: async (query: { text: string; values: unknown[] }) => {
          if (query.text.includes("FROM projects")) {
            return [
              {
                id: "proj-pg-1",
                name: "Projeto Produção Postgres",
                description: "Persistido no banco",
                instructions: "Use SQL parametrizado sempre.",
              },
            ];
          }
          if (query.text.includes("FROM project_members")) {
            return [{ project_id: "proj-pg-1", user_id: "user-prod" }];
          }
          if (query.text.includes("FROM attachments")) {
            return [
              {
                project_id: "proj-pg-1",
                file_name: "arquitetura.pdf",
                storage_key: "/api/channels/ch-prod/attachments/att-pg-1",
                size_bytes: 128_000,
              },
            ];
          }
          if (query.text.includes("FROM channels c")) {
            return [
              {
                channel_id: "ch-prod",
                thread_id: "thread-prod",
                owner_user_id: "user-prod",
                project_id: channelProjectIdInDb,
                agent_ids: ["bot-prod"],
              },
            ];
          }
          if (query.text.includes("UPDATE channels SET project_id")) {
            channelProjectIdInDb = (query.values[0] as string | null) ?? null;
            return [];
          }
          return [];
        },
      },
    });
    const linkedPg = await projectProd.linkProject(
      { id: "user-prod", role: "user" },
      { channelId: "ch-prod", projectId: "proj-pg-1" },
    );
    expect(linkedPg.project.id).toBe("proj-pg-1");
    expect(channelProjectIdInDb).toBe("proj-pg-1");
    const pgTurnCtx = await projectProd.loadTurnContext(
      { id: "user-prod", role: "user" },
      "thread-prod",
    );
    expect(pgTurnCtx?.formattedPromptBlock).toContain(
      "Use SQL parametrizado sempre.",
    );
    expect(pgTurnCtx?.formattedPromptBlock).toContain("arquitetura.pdf");

    const workspaceRoot = mkdtempSync(join(tmpdir(), "openbot-state-16b-"));
    const savedContextRows = new Map<string, Record<string, unknown>>();
    const contextProd = createConversationContextService({
      workspaceRoot,
      channelEvents: mockChannelEvents as never,
      database: {
        execute: async (query: { text: string; values: unknown[] }) => {
          if (
            query.text.includes("INSERT INTO conversation_context_settings")
          ) {
            const [
              thread_id,
              agent_id,
              custom_limit_tokens,
              state_path,
              state_markdown,
              hysteresis_anchor_id,
              updated_at,
            ] = query.values;
            savedContextRows.set(String(thread_id), {
              thread_id,
              agent_id,
              custom_limit_tokens,
              state_path,
              state_markdown,
              hysteresis_anchor_id,
              updated_at,
            });
            return [];
          }
          return [...savedContextRows.values()];
        },
      },
    });

    contextProd.setCustomLimit({
      threadId: "thread-prod",
      agentId: "bot-prod",
      customLimitTokens: 16_384,
    });

    const heavyMessages: Message[] = Array.from({ length: 40 }, (_, idx) => ({
      id: `turn-msg-${idx + 1}`,
      role: idx % 2 === 0 ? ("user" as const) : ("assistant" as const),
      content: `Mensagem longa de produção ${idx + 1} sobre server/src/copilot.ts e server/src/app.ts: ${"x".repeat(900)}`,
    }));

    const fitted = contextProd.fitHistoryInTurn({
      threadId: "thread-prod",
      agentId: "bot-prod",
      messages: heavyMessages,
      provider: "anthropic",
      model: "claude-opus-4-6",
      channelId: "ch-prod",
      memberIds: ["user-prod"],
      reservedTokens: 4_000,
    });

    const expectedDiskPath = join(
      workspaceRoot,
      "agents",
      "bot-prod",
      "conversations",
      "thread-prod",
      "STATE.md",
    );
    expect(existsSync(expectedDiskPath)).toBe(true);
    const diskMarkdown = readFileSync(expectedDiskPath, "utf8");
    expect(diskMarkdown).toContain("## Objetivo");
    expect(diskMarkdown).toContain("## Decisões");
    expect(diskMarkdown).toContain("## Falta");
    expect(diskMarkdown).toContain("## Arquivos em uso");

    const omittedIdx = fitted.findIndex(
      (m) => m.id === OMITTED_HISTORY_MESSAGE_ID,
    );
    const stateIdx = fitted.findIndex(
      (m) => m.id === CONVERSATION_STATE_MESSAGE_ID,
    );
    expect(omittedIdx).toBeGreaterThanOrEqual(0);
    expect(stateIdx).toBe(omittedIdx + 1);
    expect(savedContextRows.get("thread-prod")?.custom_limit_tokens).toBe(
      "16384",
    );

    expect(deliveredChannelEvents.some((e) => Boolean(e.fullAccess))).toBe(
      true,
    );
    const compactionPhases = deliveredChannelEvents
      .filter((e) => Boolean(e.compaction))
      .map((e) => (e.compaction as { phase: string }).phase);
    expect(compactionPhases).toEqual([
      "saving_state",
      "compacting",
      "compacted",
    ]);

    rmSync(workspaceRoot, { recursive: true, force: true });
  });

  test("a second turn after a cut keeps the same prefix and does not compact again", () => {
    const service = createConversationContextService();
    const messages: Message[] = Array.from({ length: 30 }, (_, idx) => ({
      id: `hyst-msg-${idx + 1}`,
      role: idx % 2 === 0 ? ("user" as const) : ("assistant" as const),
      content: `Conversa com histerese ${idx + 1}: ${"x".repeat(900)}`,
    }));

    const first = service.fitHistoryInTurn({
      threadId: "thread-hyst",
      agentId: "bot-hyst",
      messages,
      provider: "anthropic",
      model: "claude-opus-4-6",
      contextWindow: 5_000,
      maxOutputTokens: 1_250,
    });
    expect(service.events().map((event) => event.phase)).toEqual([
      "saving_state",
      "compacting",
      "compacted",
    ]);
    const firstIds = first.map((message) => message.id);

    const second = service.fitHistoryInTurn({
      threadId: "thread-hyst",
      agentId: "bot-hyst",
      messages,
      provider: "anthropic",
      model: "claude-opus-4-6",
      contextWindow: 5_000,
      maxOutputTokens: 1_250,
    });

    // The provider never saw the omitted prefix, so the same cut is reused: same ids, same order,
    // and no second round of state/compaction events.
    expect(second.map((message) => message.id)).toEqual(firstIds);
    expect(service.events()).toHaveLength(3);
    expect(
      second.findIndex(
        (message) => message.id === CONVERSATION_STATE_MESSAGE_ID,
      ),
    ).toBe(
      second.findIndex((message) => message.id === OMITTED_HISTORY_MESSAGE_ID) +
        1,
    );
  });

  test("automatic compaction finds the channel and members when the run carries only its thread", async () => {
    const delivered: Array<Record<string, unknown>> = [];
    const service = createConversationContextService({
      channelEvents: {
        deliver(event: Record<string, unknown>) {
          delivered.push(event);
        },
      } as never,
      resolveChannelForThread: (threadId) =>
        threadId === "thread-run"
          ? { channelId: "ch-run", memberIds: ["person-run"] }
          : null,
    });
    await service.setCustomLimit({
      threadId: "thread-run",
      agentId: "bot-run",
      customLimitTokens: 16_384,
    });

    service.fitHistoryInTurn({
      threadId: "thread-run",
      agentId: "bot-run",
      messages: Array.from({ length: 40 }, (_, idx) => ({
        id: `run-msg-${idx + 1}`,
        role: idx % 2 === 0 ? ("user" as const) : ("assistant" as const),
        content: `Conversa longa ${idx + 1}: ${"x".repeat(900)}`,
      })),
      provider: "anthropic",
      model: "claude-opus-4-6",
      reservedTokens: 4_000,
    });
    // The channel lookup is asynchronous; the phases are delivered in order once it answers.
    await new Promise((resolve) => setTimeout(resolve, 0));

    const phases = delivered
      .filter((event) => Boolean(event.compaction))
      .map((event) => (event.compaction as { phase: string }).phase);
    expect(phases).toEqual(["saving_state", "compacting", "compacted"]);
    expect(delivered.every((event) => event.channelId === "ch-run")).toBe(true);
    expect(
      delivered.every(
        (event) =>
          Array.isArray(event.memberIds) && event.memberIds[0] === "person-run",
      ),
    ).toBe(true);
  });

  test("manual compaction refuses a second cut of the same messages", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "openbot-loop-760-"));
    const service = createConversationContextService({
      workspaceRoot: workspace,
    });
    const messages: Message[] = Array.from({ length: 10 }, (_, idx) => ({
      id: `loop-${idx + 1}`,
      role: idx % 2 === 0 ? ("user" as const) : ("assistant" as const),
      content: `Mensagem ${idx + 1}`,
    }));
    const input = {
      threadId: "thread-loop",
      agentId: "bot-loop",
      messages,
    };
    const first = await service.compactNow(input);
    expect(first.loopStopped).toBe(false);

    const second = await service.compactNow(input);
    expect(second.loopStopped).toBe(true);
    expect((second as { notice?: string }).notice).toContain("nova mensagem");

    const third = await service.compactNow({
      ...input,
      messages: [
        ...messages,
        { id: "loop-11", role: "user" as const, content: "Nova mensagem" },
      ],
    });
    expect(third.loopStopped).toBe(false);
  });
});
