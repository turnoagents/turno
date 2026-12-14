import { describe, expect, test } from "bun:test";
import {
  createDraftEditLearner,
  type DraftEditMemoryRecord,
  type DraftEditMemoryStore,
  detectDraftTypeFromText,
  formatWritingPreferencesContext,
  isMeaningfulDraftEdit,
  MAX_WRITING_PREFERENCES_CHARS,
  writingPreferenceProvenance,
} from "../src/learning/draft-edits";
import { createMemoryIngestion } from "../src/memory/ingestion";
import type { MemoryStore } from "../src/memory/store";
import { createOfficeStore } from "../src/office/store";
import type { PluginStore } from "../src/plugins/store";

function createFakeMemoryStore() {
  const rows: Array<
    DraftEditMemoryRecord & {
      ownerUserId: string;
      essential: boolean;
      formedBy: "person";
      reviewState: "confirmed";
    }
  > = [];
  let seq = 0;

  const store: DraftEditMemoryStore & {
    rows: typeof rows;
    retrieve: MemoryStore["retrieve"];
    sources: MemoryStore["sources"];
  } = {
    rows,
    async list(ownerUserId: string) {
      return rows.filter((row) => row.ownerUserId === ownerUserId);
    },
    async create(ownerUserId, input) {
      seq += 1;
      const record = {
        id: `mem_${seq}`,
        ownerUserId,
        content: input.content,
        provenance: input.provenance,
        enabled: input.enabled ?? true,
        essential: input.essential ?? false,
        formedBy: "person" as const,
        reviewState: "confirmed" as const,
      };
      rows.push(record);
      return record;
    },
    async retrieve(ownerUserId, _sources, _search, _formed, options) {
      return rows
        .filter(
          (row) =>
            row.ownerUserId === ownerUserId &&
            row.enabled &&
            (options?.essential === undefined ||
              row.essential === options.essential),
        )
        .map((row) => ({
          id: row.id,
          content: row.content,
          provenance: row.provenance,
          essential: row.essential,
        }));
    },
    async sources() {
      return [];
    },
  };
  return store;
}

describe("Draft edit learning (#800 / tarefa 108)", () => {
  test("1. Real edit generates a writing-preference note stored in memory", async () => {
    const store = createFakeMemoryStore();
    const prompts: string[] = [];
    const learner = createDraftEditLearner({
      store,
      complete: async (prompt) => {
        prompts.push(prompt);
        return JSON.stringify({
          notes: ["Prefere emails curtos, sem saudação formal excessiva."],
        });
      },
    });

    const result = await learner.learnFromEdit({
      ownerUserId: "user-1",
      draftType: "email",
      agentDraft:
        "Prezado senhor, venho por meio deste informar que o relatório está pronto. Atenciosamente.",
      humanFinal: "Oi! O relatório está pronto. Abs.",
    });

    expect(prompts.length).toBe(1);
    expect(result.learned).toBe(1);
    expect(store.rows.length).toBe(1);
    expect(store.rows[0]?.provenance).toBe(
      writingPreferenceProvenance("email"),
    );
    expect(store.rows[0]?.content).toContain("emails curtos");
  });

  test("2. Whitespace-only edit does not call model and creates no note", async () => {
    const store = createFakeMemoryStore();
    let called = 0;
    const learner = createDraftEditLearner({
      store,
      complete: async () => {
        called += 1;
        return JSON.stringify({ notes: ["Não deveria ser chamado."] });
      },
    });

    expect(isMeaningfulDraftEdit("Olá   mundo\n", " Olá mundo ")).toBe(false);
    const result = await learner.learnFromEdit({
      ownerUserId: "user-1",
      draftType: "message",
      agentDraft: "Olá   mundo\n",
      humanFinal: " Olá mundo ",
    });

    expect(called).toBe(0);
    expect(result.learned).toBe(0);
    expect(result.skippedReason).toBe("not_meaningful");
    expect(store.rows.length).toBe(0);
  });

  test("3. PII (CPF, phone, email) is masked before model call and never saved", async () => {
    const store = createFakeMemoryStore();
    const prompts: string[] = [];
    const learner = createDraftEditLearner({
      store,
      complete: async (prompt) => {
        prompts.push(prompt);
        return JSON.stringify({
          notes: [
            "Sempre responde de forma direta para joao@acme.com CPF 123.456.789-01 tel (11) 98765-4321.",
          ],
        });
      },
    });

    const result = await learner.learnFromEdit({
      ownerUserId: "user-1",
      draftType: "email",
      agentDraft:
        "Prezado, segue o boleto do CPF 123.456.789-01 para joao@acme.com ou (11) 98765-4321.",
      humanFinal:
        "Oi! Segue o boleto do CPF 123.456.789-01 (joao@acme.com / (11) 98765-4321).",
    });

    expect(prompts.length).toBe(1);
    const sentPrompt = prompts[0] ?? "";
    expect(sentPrompt).not.toContain("123.456.789-01");
    expect(sentPrompt).not.toContain("joao@acme.com");
    expect(sentPrompt).not.toContain("98765-4321");

    expect(result.learned).toBe(1);
    const saved = store.rows[0]?.content ?? "";
    expect(saved).not.toContain("123.456.789-01");
    expect(saved).not.toContain("joao@acme.com");
    expect(saved).not.toContain("98765-4321");
  });

  test("4. Second identical edit does not duplicate the saved note", async () => {
    const store = createFakeMemoryStore();
    const learner = createDraftEditLearner({
      store,
      complete: async () =>
        JSON.stringify({
          notes: ["Prefere listas com marcadores curtos em documentos."],
        }),
    });

    const first = await learner.learnFromEdit({
      ownerUserId: "user-1",
      draftType: "document",
      agentDraft: "Texto longo em um único parágrafo explicando tudo.",
      humanFinal: "- Ponto 1\n- Ponto 2",
    });
    const second = await learner.learnFromEdit({
      ownerUserId: "user-1",
      draftType: "document",
      agentDraft: "Outro parágrafo longo explicando os itens.",
      humanFinal: "- Item A\n- Item B",
    });

    expect(first.learned).toBe(1);
    expect(second.learned).toBe(0);
    expect(store.rows.length).toBe(1);
  });

  test("5. Next draft of same type receives note; other type does not; size is bounded", async () => {
    const store = createFakeMemoryStore();
    await store.create("user-1", {
      content: "Usar tom direto e sem rodeios nos emails.",
      provenance: writingPreferenceProvenance("email"),
      enabled: true,
      essential: false,
    });
    await store.create("user-1", {
      content: "Usar tópicos curtos em páginas.",
      provenance: writingPreferenceProvenance("page"),
      enabled: true,
      essential: false,
    });

    const fakePlugins = {
      agentOwner: async () => "user-1",
      listForAgent: async () => ({ tools: [], skills: [] }),
      listServers: async () => [],
    } as unknown as PluginStore;

    const ingestion = createMemoryIngestion({
      store: store as unknown as MemoryStore,
      plugins: fakePlugins,
    });

    expect(detectDraftTypeFromText("Escreva um email para o cliente")).toBe(
      "email",
    );
    const emailContext = await ingestion.contextFor(
      "user-1",
      "bot-1",
      "Escreva um email para o cliente",
    );
    expect(emailContext).toContain("Usar tom direto e sem rodeios nos emails.");
    expect(emailContext).not.toContain("Usar tópicos curtos em páginas.");

    const pageContext = await ingestion.contextFor(
      "user-1",
      "bot-1",
      "Atualize a página do projeto",
    );
    expect(pageContext).toContain("Usar tópicos curtos em páginas.");
    expect(pageContext).not.toContain(
      "Usar tom direto e sem rodeios nos emails.",
    );

    const genericContext = await ingestion.contextFor(
      "user-1",
      "bot-1",
      "Qual a previsão do tempo hoje?",
    );
    expect(genericContext).not.toContain("Usar tom direto");
    expect(genericContext).not.toContain("Usar tópicos curtos");

    const manyNotes = Array.from(
      { length: 40 },
      (_, index) => `Preferência de estilo número ${index + 1} bem detalhada.`,
    );
    const formatted = formatWritingPreferencesContext("email", manyNotes);
    expect(formatted.length).toBeLessThanOrEqual(MAX_WRITING_PREFERENCES_CHARS);
  });

  test("6. Office store triggers capture on human edit after agent edit", async () => {
    const captured: Array<{
      draftType: string;
      agentDraft: string;
      humanFinal: string;
    }> = [];
    const office = createOfficeStore(null, {
      onDraftEdited: (edit) => {
        captured.push({
          draftType: edit.draftType,
          agentDraft: edit.agentDraft,
          humanFinal: edit.humanFinal,
        });
      },
    });

    const doc = await office.openOrCreateFromFile({
      fileId: "file-1",
      ownerId: "user-1",
      ownerName: "Ana",
      title: "Proposta",
      fileName: "proposta.docx",
      kind: "docx",
      sizeBytes: 100,
      snapshot: { kind: "docx", html: "<p>Inicial</p>", blocks: [] },
    });

    await office.upsertShare({
      documentId: doc.id,
      actor: { id: "user-1", name: "Ana", kind: "user" },
      scopeType: "person",
      scopeId: "bot-1",
      scopeLabel: "Bot",
      role: "edit",
    });

    await office.saveSnapshot({
      documentId: doc.id,
      actor: { id: "bot-1", name: "Bot", kind: "agent" },
      snapshot: {
        kind: "docx",
        html: "<p>Prezado cliente, segue proposta detalhada.</p>",
        blocks: [],
      },
    });
    expect(captured.length).toBe(0);

    await office.saveSnapshot({
      documentId: doc.id,
      actor: { id: "user-1", name: "Ana", kind: "user" },
      snapshot: {
        kind: "docx",
        html: "<p>Oi! Segue a proposta resumida.</p>",
        blocks: [],
      },
    });
    expect(captured.length).toBe(1);
    expect(captured[0]?.draftType).toBe("document");
    expect(captured[0]?.agentDraft).toContain("Prezado cliente");
    expect(captured[0]?.humanFinal).toContain("proposta resumida");

    // Human edit after human edit does not trigger capture
    await office.saveSnapshot({
      documentId: doc.id,
      actor: { id: "user-1", name: "Ana", kind: "user" },
      snapshot: {
        kind: "docx",
        html: "<p>Oi! Segue a proposta resumida v2.</p>",
        blocks: [],
      },
    });
    expect(captured.length).toBe(1);
  });
});
