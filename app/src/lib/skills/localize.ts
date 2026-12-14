import i18n from "@/i18n";

/**
 * The demo package's skills, in the reader's language (#376, D15).
 *
 * `examples/empresa` ships one Portuguese package: the Bot's title ("Trabalho do dia a dia") and
 * each skill's title and summary are stored text, not catalogue keys, so an English screen showed
 * them in Portuguese. The server keeps what the package wrote — a person's own edit must never be
 * overwritten — and this localizes the exact strings the package shipped, on read, the way
 * `localizeAgent` already does for the starter's subtitle.
 *
 * Only the package's own text is translated. A skill somebody wrote or edited keeps its words.
 */
type Copy = { title: string; summary: string };

/** The package's 24 skills, by slug: the English a person reading in English should see. */
const ENGLISH: Record<string, Copy> = {
  docx: {
    title: "Word documents (.docx)",
    summary: "Creates, reads, edits and reviews Word .docx files.",
  },
  pdf: {
    title: "PDF",
    summary: "Creates, reads, merges, fills and runs OCR on PDFs.",
  },
  xlsx: {
    title: "Spreadsheets (.xlsx and CSV)",
    summary: "Creates, reads and edits .xlsx and CSV spreadsheets.",
  },
  powerpoint: {
    title: "Presentations (.pptx)",
    summary: "Creates, reads and edits .pptx presentations.",
  },
  "document-to-action-items": {
    title: "Tasks from a document",
    summary: "Pulls the obligations, deadlines and tasks a document mentions.",
  },
  "meeting-action-items": {
    title: "Meeting tasks",
    summary:
      "Turns meeting notes into decisions, owners and the tasks mentioned.",
  },
  "weekly-review-planning": {
    title: "Weekly review",
    summary:
      "Closes the week: commitments, stalled work and the plan for the next one.",
  },
  "google-workspace": {
    title: "Google Workspace",
    summary:
      "Uses Gmail, Calendar, Drive, Docs and Sheets through a connector.",
  },
  notion: {
    title: "Notion",
    summary: "Reads, creates and edits pages and databases in Notion.",
  },
  "email-inbox-triage": {
    title: "Email triage",
    summary: "Inbox triage: ranks conversations and drafts replies safely.",
  },
  "grounded-citations": {
    title: "Citations with sources",
    summary: "Answers and writes with cited, verifiable sources.",
  },
  "competitor-news-monitor": {
    title: "Competitor monitor",
    summary:
      "Follows chosen companies and writes cited summaries of what changed.",
  },
  arxiv: {
    title: "arXiv",
    summary: "Searches arXiv by topic, author, category or ID.",
  },
  github: {
    title: "GitHub",
    summary: "Works with PRs, issues, reviews and repositories on GitHub.",
  },
  "requesting-code-review": {
    title: "Code review",
    summary: "Pre-commit review: security, quality and automatic fixes.",
  },
  "systematic-debugging": {
    title: "Systematic debugging",
    summary: "Debugging in four phases: find the cause before fixing anything.",
  },
  "test-driven-development": {
    title: "Test-driven development",
    summary: "A RED-GREEN-REFACTOR cycle with tests before the code.",
  },
  "codebase-inspection": {
    title: "Codebase inspection",
    summary:
      "Measures the size, languages and proportions of a codebase with pygount.",
  },
  humanizer: {
    title: "Human-sounding text",
    summary:
      "Removes AI writing tics and gives it a human voice without inventing facts.",
  },
  "architecture-diagram": {
    title: "Architecture diagram",
    summary: "Draws architecture and cloud diagrams as dark SVG.",
  },
  "claude-design": {
    title: "Page and deck design",
    summary: "Builds landing pages, decks and standalone HTML prototypes.",
  },
  "blocked-page-recovery": {
    title: "Recover a blocked page",
    summary:
      "Gets around 403/429, paywalls, WAF and bot blocking when looking something up.",
  },
  "data-dashboards": {
    title: "Data dashboards",
    summary:
      "Builds dashboards and data pages to see in the conversation or publish.",
  },
  "create-verification-skill": {
    title: "Verification skill",
    summary:
      "Creates a verification skill for an app or project, with approval.",
  },
};

/** The Portuguese the package ships, by slug — what identifies a row as the package's own. */
const PORTUGUESE: Record<string, Copy> = {
  docx: {
    title: "Documentos Word (.docx)",
    summary: "Cria, lê, edita e revisa arquivos Word .docx.",
  },
  pdf: {
    title: "PDF",
    summary: "Cria, lê, mescla, preenche e faz OCR de PDFs.",
  },
  xlsx: {
    title: "Planilhas (.xlsx e CSV)",
    summary: "Cria, lê e edita planilhas .xlsx e CSV.",
  },
  powerpoint: {
    title: "Apresentações (.pptx)",
    summary: "Cria, lê e edita apresentações .pptx.",
  },
  "document-to-action-items": {
    title: "Tarefas a partir de documento",
    summary: "Extrai obrigações, prazos e tarefas citados num documento.",
  },
  "meeting-action-items": {
    title: "Tarefas de reunião",
    summary:
      "Transforma notas de reunião em decisões, responsáveis e tarefas citadas.",
  },
  "weekly-review-planning": {
    title: "Revisão semanal",
    summary:
      "Faz o fechamento semanal: compromissos, trabalho parado e plano da semana.",
  },
  "google-workspace": {
    title: "Google Workspace",
    summary: "Usa Gmail, Agenda, Drive, Docs e Sheets por conector/CLI.",
  },
  notion: {
    title: "Notion",
    summary: "Lê, cria e edita páginas e bases no Notion.",
  },
  "email-inbox-triage": {
    title: "Triagem de e-mail",
    summary:
      "Triagem de caixa de entrada: prioriza conversas e rascunha respostas com segurança.",
  },
  "grounded-citations": {
    title: "Citações com fontes",
    summary: "Responde e redige com fontes citadas e verificáveis.",
  },
  "competitor-news-monitor": {
    title: "Monitor de concorrentes",
    summary:
      "Acompanha empresas escolhidas e produz resumos citados do que mudou.",
  },
  arxiv: {
    title: "arXiv",
    summary: "Busca artigos no arXiv por tema, autor, categoria ou ID.",
  },
  github: {
    title: "GitHub",
    summary: "Trabalha com PRs, issues, revisões e repositórios pelo GitHub.",
  },
  "requesting-code-review": {
    title: "Revisão de código",
    summary:
      "Revisão pré-commit: segurança, qualidade e correções automáticas.",
  },
  "systematic-debugging": {
    title: "Depuração sistemática",
    summary: "Depuração em quatro fases: entender a causa antes de corrigir.",
  },
  "test-driven-development": {
    title: "Desenvolvimento guiado por testes",
    summary: "Ciclo RED-GREEN-REFACTOR com testes antes do código.",
  },
  "codebase-inspection": {
    title: "Inspeção de código",
    summary: "Mede tamanho, linguagens e proporções de um código com pygount.",
  },
  humanizer: {
    title: "Texto com voz humana",
    summary: "Tira vícios de texto de IA e dá voz humana sem inventar fatos.",
  },
  "architecture-diagram": {
    title: "Diagrama de arquitetura",
    summary: "Desenha diagramas de arquitetura/cloud em SVG escuro.",
  },
  "claude-design": {
    title: "Design de páginas e decks",
    summary: "Cria landing pages, decks e protótipos HTML avulsos.",
  },
  "blocked-page-recovery": {
    title: "Recuperar página bloqueada",
    summary:
      "Contorna 403/429, paywall, WAF e bloqueio de bot ao buscar uma página.",
  },
  "data-dashboards": {
    title: "Dashboards de dados",
    summary:
      "Monta dashboards e páginas de dados para ver na conversa ou publicar.",
  },
  "create-verification-skill": {
    title: "Skill de verificação",
    summary:
      "Cria uma skill de verificação para um app/projeto, com aprovação.",
  },
};

/** The package's category names, as it writes them, and what an English screen should say. */
const CATEGORIES: Record<string, string> = {
  Documentos: "Documents",
  Reuniões: "Meetings",
  Comunicação: "Communication",
  Pesquisa: "Research",
  Desenvolvimento: "Development",
  Conteúdo: "Content",
  Dados: "Data",
  QA: "QA",
  Web: "Web",
};

/** The language the app is reading in, as i18n resolved it. */
function readingEnglish(): boolean {
  return (i18n.resolvedLanguage ?? i18n.language ?? "en")
    .toLowerCase()
    .startsWith("en");
}

/**
 * One skill with the package's own copy in the reader's language. A title or summary the person
 * edited is not the package's text any more, so it is left exactly as it is.
 */
export function localizePackageSkill<
  T extends { slug: string; title: string; summary?: string },
>(skill: T): T {
  const english = ENGLISH[skill.slug];
  const portuguese = PORTUGUESE[skill.slug];
  if (!english || !portuguese) return skill;
  const fromPackage =
    skill.title === portuguese.title &&
    (skill.summary ?? "") === portuguese.summary;
  if (!fromPackage) return skill;
  if (!readingEnglish()) return skill;
  return {
    ...skill,
    title: english.title,
    summary: english.summary,
    ...("category" in skill
      ? {
          category: localizePackageCategory(
            (skill as { category?: string | null }).category,
          ),
        }
      : {}),
  };
}

/**
 * A skill's category in the reader's language. The category is the package's wording, not a
 * catalogue key, so an English Skills page listed "Conteúdo" and "Dados" among English cards.
 */
export function localizePackageCategory(
  category: string | null | undefined,
): string | null | undefined {
  if (!category) return category;
  if (!readingEnglish()) return category;
  return CATEGORIES[category] ?? category;
}
