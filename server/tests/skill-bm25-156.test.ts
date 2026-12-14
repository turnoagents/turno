import { describe, expect, test } from "bun:test";
import { builtInAgentConfiguration } from "../src/copilot";
import {
  type Bm25SkillInput,
  createSkillBm25Index,
  defaultSkillDiscoveryTracker,
  extractInstructionTriggers,
  extractWhenToUse,
  SKILL_HINT_MAX_CANDIDATES,
  SKILL_HINT_MAX_CHARS,
  SkillDiscoveryTracker,
  searchSkillsBm25,
  skillHintGuidance,
} from "../src/plugins/skill-bm25";
import { skillIndexGuidance } from "../src/plugins/skill-index";

const BILINGUAL_CATALOGUE: readonly Bm25SkillInput[] = [
  // Portuguese title & summary + English instructions (matches examples/empresa/skills.yaml)
  {
    slug: "relatorio-semanal-de-status",
    title: "Relatório Semanal de Status",
    summary:
      "Compile realizações semanais, progresso, bloqueios e prioridades futuras em uma atualização de status estruturada.",
    instructions: [
      "# Weekly Status Report",
      "",
      "## When to Use",
      '- The user says "write my weekly update", "status report", "what did we ship this week", or "send the weekly digest".',
      "- A recurring friday or monday routine needs a structured summary of completed work, in-progress items, and blockers.",
      "",
      "## Procedure",
      "1. Gather evidence from commits and tasks.",
    ].join("\n"),
  },
  // Purely English skill (English slug, English title, English summary, English instructions)
  {
    slug: "spreadsheet-financial-model",
    title: "Spreadsheet Modeling & XLSX Builder",
    summary:
      "Build, audit, and format Excel workbooks, financial models, and tabular data with live formulas.",
    instructions: [
      "# Spreadsheet Modeling",
      "",
      "## When to Use",
      "- Use when the user asks to create a spreadsheet, build an Excel table, or analyze financial sheet formulas.",
      '- Triggers: "build an xlsx", "create a budget sheet", "format this table in excel".',
      "",
      "## Procedure",
      "1. Design the tab layout.",
    ].join("\n"),
  },
  // Purely Portuguese skill (Portuguese slug, title, summary, and instructions)
  {
    slug: "extrator-de-acoes-e-prazos",
    title: "Extrator de Ações e Prazos de Documentos",
    summary:
      "Extraia itens de ação, obrigações, datas de vencimento e responsáveis de contratos longos, PDFs e atas.",
    triggers: ["extrair prazos do contrato", "listar tarefas do pdf"],
    instructions: [
      "# Extrator de Ações e Prazos",
      "",
      "## Quando usar",
      '- Quando a pessoa pedir para "extrair tarefas deste contrato", "quais os prazos deste PDF" ou "listar obrigações do documento".',
      "",
      "## Procedimento",
      "1. Leia o documento completo.",
    ].join("\n"),
  },
  // Another purely English skill
  {
    slug: "inbox-email-triage",
    title: "Inbox Triage & Email Prioritization",
    summary:
      "Categorize incoming messages into urgent replies, action needed, and archive candidates with draft responses.",
    instructions: [
      "# Inbox Triage",
      "",
      "## When to Use",
      '- The user asks to "triage my inbox", "check my unread emails", or "draft replies to urgent messages".',
    ].join("\n"),
  },
  // Purely English code debugging skill
  {
    slug: "systematic-code-debugging",
    title: "Systematic Code Debugging",
    summary:
      "Reproduce, isolate, and fix software bugs and stack traces using root-cause analysis.",
    instructions: [
      "# Systematic Debugging",
      "",
      "## When to Use",
      "- When investigating a failing test, stack trace, or production bug.",
    ].join("\n"),
  },
  // English slide deck skill
  {
    slug: "executive-slide-deck",
    title: "Executive Slide Deck & Presentation Creator",
    summary:
      "Design clear slide presentations and PPTX decks with structured narrative arcs.",
    instructions: [
      "# Slide Deck Creator",
      "",
      "## When to Use",
      "- The user wants to build a presentation, pitch deck, or PowerPoint slides.",
    ].join("\n"),
  },
];

describe("BM25 bilingual skill discovery (#156)", () => {
  test("query in Portuguese finds both Portuguese-authored and English-authored skills", () => {
    // 1. Portuguese query matching a pt-BR skill AND an English skill when both are relevant,
    //    or finding an English-only skill from a Portuguese prompt!
    const ptToEnSpreadsheet = searchSkillsBm25(
      BILINGUAL_CATALOGUE,
      "preciso montar uma planilha de orçamento com tabela no excel",
    );
    expect(ptToEnSpreadsheet.length).toBeGreaterThan(0);
    expect(ptToEnSpreadsheet[0]?.slug).toBe("spreadsheet-financial-model");

    const ptToEnEmail = searchSkillsBm25(
      BILINGUAL_CATALOGUE,
      "faça uma triagem da minha caixa de entrada de e-mails e prepare rascunhos",
    );
    expect(ptToEnEmail.length).toBeGreaterThan(0);
    expect(ptToEnEmail[0]?.slug).toBe("inbox-email-triage");

    const ptToPtContract = searchSkillsBm25(
      BILINGUAL_CATALOGUE,
      "extrair tarefas e prazos deste contrato em PDF",
    );
    expect(ptToPtContract.length).toBeGreaterThan(0);
    expect(ptToPtContract[0]?.slug).toBe("extrator-de-acoes-e-prazos");

    // Mixed catalogue where one skill is in pt-BR and one is in English on the same topic:
    // a single query in Portuguese finds both!
    const mixedReportSkills: readonly Bm25SkillInput[] = [
      ...BILINGUAL_CATALOGUE,
      {
        slug: "weekly-engineering-report-en",
        title: "Weekly Engineering Status Report",
        summary:
          "Summarize weekly engineering reports and team status updates.",
        instructions: "## When to Use\nUse for weekly status report requests.",
      },
    ];
    const bothFound = searchSkillsBm25(
      mixedReportSkills,
      "manda o relatório semanal de status pro time",
    );
    const slugs = bothFound.map((item) => item.slug);
    expect(slugs).toContain("relatorio-semanal-de-status");
    expect(slugs).toContain("weekly-engineering-report-en");
  });

  test("returns empty / undefined without breaking when no skill matches or query is empty", () => {
    expect(
      searchSkillsBm25(BILINGUAL_CATALOGUE, "qual é a capital da Mongólia?"),
    ).toEqual([]);
    expect(searchSkillsBm25(BILINGUAL_CATALOGUE, "quanto é 2 + 2?")).toEqual(
      [],
    );
    expect(searchSkillsBm25(BILINGUAL_CATALOGUE, "   ")).toEqual([]);
    expect(searchSkillsBm25([], "relatório semanal")).toEqual([]);

    expect(
      skillHintGuidance(BILINGUAL_CATALOGUE, "qual é a capital da Mongólia?"),
    ).toBeUndefined();
    expect(skillHintGuidance(BILINGUAL_CATALOGUE, "")).toBeUndefined();
    expect(
      skillIndexGuidance(BILINGUAL_CATALOGUE, {
        query: "qual é a capital da Mongólia?",
      }),
    ).toBeUndefined();
  });

  test("respects maxCandidates = 3, dual score thresholds, and size ceiling (maxChars / tokenBudget)", () => {
    const manyMatchingSkills: Bm25SkillInput[] = Array.from(
      { length: 10 },
      (_, idx) => ({
        slug: `relatorio-semanal-${idx + 1}`,
        title: `Relatório Semanal ${idx + 1}`,
        summary:
          "Compile realizações semanais e status do time em um relatório executivo detalhado.",
        instructions: "## Quando usar\nPara enviar o relatório semanal.",
      }),
    );

    const matches = searchSkillsBm25(
      manyMatchingSkills,
      "preparar relatório semanal de status",
    );
    expect(matches.length).toBeLessThanOrEqual(SKILL_HINT_MAX_CANDIDATES);
    expect(matches.length).toBe(3);

    // Relative floor drops a weak tail candidate when a strong candidate dominates
    const strongAndWeak: Bm25SkillInput[] = [
      {
        slug: "relatorio-semanal-completo",
        title: "Relatório Semanal de Status e Bloqueios",
        summary: "Gera o relatório semanal de status com bloqueios e entregas.",
        triggers: ["relatório semanal de status", "status da semana"],
        instructions:
          "## Quando usar\nUse sempre que pedirem relatório semanal de status e bloqueios.",
      },
      {
        slug: "weak-side-skill",
        title: "Gerenciador de Arquivos Locais",
        summary: "Organiza pastas e arquivos temporários no disco.",
        instructions:
          "## Quando usar\nPara limpar pastas no computador ao final da semana.",
      },
      ...BILINGUAL_CATALOGUE,
    ];
    const filtered = searchSkillsBm25(
      strongAndWeak,
      "gere o relatório semanal de status com bloqueios",
    );
    expect(filtered[0]?.slug).toBe("relatorio-semanal-completo");
    expect(filtered.map((item) => item.slug)).not.toContain("weak-side-skill");

    // Hard character ceiling is strictly respected by skillHintGuidance
    const tightCeiling = 360;
    const hintBlock = skillHintGuidance(
      manyMatchingSkills,
      "preparar relatório semanal de status",
      { maxChars: tightCeiling },
    );
    expect(hintBlock).toBeDefined();
    expect((hintBlock as string).length).toBeLessThanOrEqual(tightCeiling);
    expect(hintBlock).toContain("heuristic and may be wrong");
    expect(hintBlock).toContain("skills_read");

    // Default ceiling is also respected
    const defaultBlock = skillHintGuidance(
      manyMatchingSkills,
      "preparar relatório semanal de status",
    );
    expect(defaultBlock).toBeDefined();
    expect((defaultBlock as string).length).toBeLessThanOrEqual(
      SKILL_HINT_MAX_CHARS,
    );

    // skillIndexGuidance with query + maxChars also respects the ceiling and returns only relevant skills
    const queryIndex = skillIndexGuidance(BILINGUAL_CATALOGUE, {
      query: "montar apresentação de slides executiva em powerpoint",
      maxChars: 550,
    });
    expect(queryIndex).toBeDefined();
    expect((queryIndex as string).length).toBeLessThanOrEqual(550);
    expect(queryIndex).toContain("executive-slide-deck");
    expect(queryIndex).not.toContain("systematic-code-debugging");
  });

  test("extracts When to Use / Quando usar section and quoted triggers from instructions", () => {
    const instructions = [
      "# Meeting Prep",
      "",
      "## When to Use",
      '- The user says "prep me for my 2pm" or "brief me on my next meeting".',
      "- Calendar review before a customer call.",
      "",
      "## Procedure",
      "1. Never index this procedure paragraph.",
    ].join("\n");

    const section = extractWhenToUse(instructions);
    expect(section).toContain("prep me for my 2pm");
    expect(section).not.toContain("Never index this procedure paragraph");

    const triggers = extractInstructionTriggers(instructions);
    expect(triggers).toContain("prep me for my 2pm");
    expect(triggers).toContain("brief me on my next meeting");
  });

  test("instrumentation tracks hits (acertos) vs noise (ruído) when skills_read is called", () => {
    const tracker = new SkillDiscoveryTracker();

    // Turn 1: 2 skills suggested, 1 opened -> 1 hit, 1 noise
    skillHintGuidance(
      BILINGUAL_CATALOGUE,
      "triagem de email na caixa de entrada e relatório semanal",
      {
        turnId: "turn-1",
        agentId: "bot-ops",
        tracker,
      },
    );
    const turn1Hit = tracker.recordOpened("inbox-email-triage", "turn-1");
    expect(turn1Hit).toBe(true);

    // Turn 2: 1 skill suggested, 0 opened -> 0 hits, 1 noise; plus 1 unhinted read
    tracker.recordSuggested("turn-2", ["systematic-code-debugging"], "bot-dev");
    const turn2Unhinted = tracker.recordOpened(
      "executive-slide-deck",
      "turn-2",
    );
    expect(turn2Unhinted).toBe(false);

    const stats = tracker.getStats();
    expect(stats.turnsWithHints).toBe(2);
    expect(stats.hits).toBe(1);
    expect(stats.noise).toBe(stats.totalSuggested - 1);
    expect(stats.unhintedReads).toBe(1);
    expect(stats.hitRate).toBeCloseTo(1 / stats.totalSuggested, 5);

    const emailSkillStats = tracker.statsForSkill("inbox-email-triage");
    expect(emailSkillStats.suggested).toBe(1);
    expect(emailSkillStats.hits).toBe(1);
    expect(emailSkillStats.noise).toBe(0);

    // Default tracker also works and resets cleanly
    defaultSkillDiscoveryTracker.reset();
    defaultSkillDiscoveryTracker.recordSuggested("run-99", [
      "relatorio-semanal-de-status",
    ]);
    expect(
      defaultSkillDiscoveryTracker.recordOpened("relatorio-semanal-de-status"),
    ).toBe(true);
    expect(defaultSkillDiscoveryTracker.getStats().hits).toBe(1);
    defaultSkillDiscoveryTracker.reset();
  });

  test("indexes and queries 1,000 skills in memory in a few milliseconds", () => {
    const thousandSkills: Bm25SkillInput[] = Array.from(
      { length: 1_000 },
      (_, i) => ({
        slug: `skill-custom-${i}`,
        title: `Custom Skill ${i}`,
        summary: `Handles specialized workflow number ${i} for internal operations.`,
        instructions: `## When to Use\nUse when task ${i} is requested.`,
      }),
    );
    thousandSkills[777] = {
      slug: "auditoria-faturas-fornecedores",
      title: "Auditoria de Faturas e Orçamento Financeiro",
      summary:
        "Confira faturas de fornecedores contra o orçamento aprovado e aponte divergências.",
      instructions:
        '## Quando usar\n- Quando pedirem para "auditar faturas" ou "revisar custos do orçamento".',
    };

    const startMs = performance.now();
    const index = createSkillBm25Index(thousandSkills);
    const matches = index.search(
      "preciso auditar as faturas e revisar o orçamento financeiro",
    );
    const elapsedMs = performance.now() - startMs;

    expect(index.size).toBe(1_000);
    expect(matches[0]?.slug).toBe("auditoria-faturas-fornecedores");
    expect(elapsedMs).toBeLessThan(200);
  });
});

describe("prompt cache and index cost (#156)", () => {
  test("two turns with different messages keep everything before <skill_hints> identical", () => {
    const promptFor = (hints: string) =>
      builtInAgentConfiguration(
        {
          id: "bot",
          name: "Bot",
          type: "built_in",
          systemPrompt: "Answer.",
        },
        { provider: "openai", defaultModel: "gpt-5.5" },
        "key",
        [],
        undefined,
        [],
        undefined,
        undefined,
        undefined,
        new Set(),
        new Date("2026-12-07T12:00:00.000Z"),
        "UTC",
        "picked skill text",
        [],
        { mode: "attended" },
        undefined,
        "STATIC SKILLS INDEX",
        hints,
      ).prompt ?? "";

    const first = promptFor(
      skillHintGuidance(
        BILINGUAL_CATALOGUE,
        "preciso montar uma planilha de orçamento no excel",
      )!,
    );
    const second = promptFor(
      skillHintGuidance(
        BILINGUAL_CATALOGUE,
        "faça a triagem da minha caixa de entrada de e-mails",
      )!,
    );
    const beforeHints = (prompt: string) => {
      const at = prompt.indexOf("<skill_hints>");
      expect(at).toBeGreaterThan(-1);
      return prompt.slice(0, at);
    };
    expect(beforeHints(first)).toBe(beforeHints(second));
    expect(first).toContain("spreadsheet-financial-model");
    expect(second).toContain("inbox-email-triage");
    expect(first.indexOf("<skills_index>")).toBeLessThan(
      first.indexOf("<skill_hints>"),
    );
    expect(first.indexOf("<picked_skill>")).toBeLessThan(
      first.indexOf("<skill_hints>"),
    );
  });

  test("the index is cached per agent and rebuilt when the granted skills change", () => {
    const skills: Bm25SkillInput[] = Array.from({ length: 1_000 }, (_, i) => ({
      slug: `cached-skill-${i}`,
      title: `Cached Skill ${i}`,
      summary: `Handles routine ${i}.`,
      instructions: `## When to Use\nUse for routine ${i}.`,
    }));
    skills[777] = {
      slug: "auditoria-faturas-cache",
      title: "Auditoria de Faturas e Orçamento",
      summary: "Confira faturas de fornecedores contra o orçamento.",
      instructions: "## Quando usar\n- Quando pedirem para auditar faturas.",
    };
    const query = "auditar faturas e revisar o orçamento financeiro";
    const agentId = `cache-test-${crypto.randomUUID()}`;

    const firstStart = performance.now();
    const first = skillHintGuidance(skills, query, { agentId });
    const firstMs = performance.now() - firstStart;
    const secondStart = performance.now();
    const second = skillHintGuidance(skills, query, { agentId });
    const secondMs = performance.now() - secondStart;

    expect(first).toContain("auditoria-faturas-cache");
    expect(second).toBe(first);
    expect(secondMs).toBeLessThan(15);
    expect(secondMs).toBeLessThan(firstMs);

    // A changed grant changes the signature and the new skill is visible on the next call.
    const changed = [
      ...skills,
      {
        slug: "nova-habilidade-exclusiva",
        title: "Nova Habilidade Exclusiva",
        summary: "Faz uma coisa que nenhuma outra faz.",
        instructions: "## Quando usar\n- Quando pedirem a coisa exclusiva.",
      },
    ];
    expect(
      skillHintGuidance(changed, "coisa exclusiva", { agentId }),
    ).toContain("nova-habilidade-exclusiva");
  });
});
