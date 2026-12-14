/**
 * Local in-memory BM25 skill discovery and turn-level hint instrumentation (#156).
 *
 * WHY IN-MEMORY BM25 INSTEAD OF POSTGRES FTS OR A PASS-1 MODEL CALL.
 * 1. Skills come from both in-memory tenant YAML packages (`examples/empresa/skills.yaml`) and the
 *    database (`skills` table), and many built-in skills have Portuguese titles/summaries while
 *    their `instructions` (`## When to Use`) are written in English (or vice versa).
 * 2. Running a local BM25 index in memory costs zero model calls and zero database round-trips on
 *    the hot path of every turn, works identically in PostgreSQL and in-memory modes, and indexes
 *    and queries 1,000 skills in a few milliseconds.
 * 3. Bilingual tokenization (NFD accent folding, pt-BR + EN stopwords, light stemmer, and
 *    bidirectional pt-BR <-> EN task vocabulary expansion) lets a Portuguese message match skills
 *    written in either Portuguese or English without external embeddings.
 */
import { createHash } from "node:crypto";
import type { SelectableSkill } from "./selection";

export type Bm25SkillInput = Pick<
  SelectableSkill,
  "slug" | "title" | "summary" | "instructions"
> & {
  /** Optional explicit trigger phrases or keywords associated with the skill. */
  triggers?: readonly string[];
};

export type SkillBm25Match<T extends Bm25SkillInput = Bm25SkillInput> = {
  skill: T;
  slug: string;
  score: number;
  matchedTerms: string[];
};

export type SkillBm25SearchOptions = {
  /** Maximum number of candidate skills to return (default: 3). */
  maxCandidates?: number;
  /** Minimum absolute BM25 score required for any candidate (default: 1.1). */
  minScore?: number;
  /**
   * Minimum score ratio relative to the top candidate's score (0..1, default: 0.35).
   * Candidates scoring below `topScore * minRelativeScore` are dropped as tail noise.
   */
  minRelativeScore?: number;
};

export type SkillHintGuidanceOptions = SkillBm25SearchOptions & {
  /** Hard character ceiling for the rendered hint block (default: 1200). */
  maxChars?: number;
  /** Optional token budget (4 chars/token) if the caller specifies tokens instead of chars. */
  tokenBudget?: number;
  /** Optional turn/run identifier to record suggested candidates in telemetry. */
  turnId?: string;
  /** Optional bot/agent identifier for telemetry attribution. */
  agentId?: string;
  /** Optional tracker instance (defaults to `defaultSkillDiscoveryTracker`). */
  tracker?: SkillDiscoveryTracker;
};

/** Maximum candidates suggested on a turn (#156). */
export const SKILL_HINT_MAX_CANDIDATES = 3;

/** Default absolute BM25 floor so unrelated queries return silence. */
export const SKILL_HINT_MIN_SCORE = 1.1;

/** Default relative floor against the top-scoring skill on the turn. */
export const SKILL_HINT_MIN_RELATIVE_SCORE = 0.35;

/** Default character ceiling for the injected `<skill_hints>` block. */
export const SKILL_HINT_MAX_CHARS = 1_200;

/** Default token budget for `<skill_hints>` (at 4 chars per token = 1,200 chars). */
export const SKILL_HINT_TOKEN_BUDGET = 300;

const CHARS_PER_TOKEN = 4;
const BM25_K1 = 1.2;
const BM25_B = 0.75;

const FIELD_WEIGHTS = {
  slug: 3.0,
  title: 3.0,
  triggers: 2.5,
  summary: 2.0,
  whenToUse: 1.5,
} as const;

/**
 * Combined Portuguese (pt-BR) and English stopwords (after NFD accent stripping).
 */
const STOPWORDS = new Set([
  // Portuguese (accent-folded)
  "a",
  "ao",
  "aos",
  "aquela",
  "aquelas",
  "aquele",
  "aqueles",
  "aquilo",
  "as",
  "ate",
  "como",
  "com",
  "contra",
  "da",
  "das",
  "de",
  "dela",
  "delas",
  "dele",
  "deles",
  "depois",
  "desde",
  "dessa",
  "dessas",
  "desse",
  "desses",
  "desta",
  "destas",
  "deste",
  "destes",
  "disso",
  "disto",
  "do",
  "dos",
  "e",
  "ela",
  "elas",
  "ele",
  "eles",
  "em",
  "entre",
  "era",
  "eram",
  "essa",
  "essas",
  "esse",
  "esses",
  "esta",
  "estao",
  "estas",
  "estava",
  "estavam",
  "este",
  "estes",
  "estou",
  "eu",
  "faca",
  "fazer",
  "feito",
  "foi",
  "for",
  "foram",
  "fosse",
  "ha",
  "isso",
  "isto",
  "ja",
  "la",
  "lhe",
  "lhes",
  "mais",
  "mas",
  "me",
  "mesmo",
  "meu",
  "meus",
  "minha",
  "minhas",
  "muito",
  "na",
  "nao",
  "nas",
  "nem",
  "no",
  "nos",
  "nossa",
  "nossas",
  "nosso",
  "nossos",
  "num",
  "numa",
  "o",
  "onde",
  "os",
  "ou",
  "para",
  "pela",
  "pelas",
  "pelo",
  "pelos",
  "pode",
  "podem",
  "por",
  "porque",
  "pra",
  "pro",
  "pros",
  "pras",
  "qual",
  "quais",
  "quando",
  "quanto",
  "que",
  "quem",
  "quer",
  "quero",
  "se",
  "seja",
  "sem",
  "ser",
  "seu",
  "seus",
  "so",
  "sobre",
  "sua",
  "suas",
  "tal",
  "tambem",
  "te",
  "tem",
  "tendo",
  "tenho",
  "ter",
  "teu",
  "teus",
  "ti",
  "toda",
  "todas",
  "todo",
  "todos",
  "tu",
  "tua",
  "tuas",
  "tudo",
  "um",
  "uma",
  "umas",
  "uns",
  "vai",
  "vao",
  "voce",
  "voces",
  "vos",
  // English
  "about",
  "after",
  "all",
  "also",
  "am",
  "an",
  "and",
  "any",
  "are",
  "as",
  "at",
  "be",
  "because",
  "been",
  "before",
  "being",
  "between",
  "both",
  "but",
  "by",
  "can",
  "could",
  "did",
  "do",
  "does",
  "doing",
  "done",
  "down",
  "during",
  "each",
  "for",
  "from",
  "further",
  "get",
  "got",
  "had",
  "has",
  "have",
  "having",
  "he",
  "her",
  "here",
  "hers",
  "herself",
  "him",
  "himself",
  "his",
  "how",
  "i",
  "if",
  "in",
  "into",
  "is",
  "it",
  "its",
  "itself",
  "just",
  "make",
  "me",
  "more",
  "most",
  "must",
  "my",
  "myself",
  "need",
  "no",
  "nor",
  "not",
  "now",
  "of",
  "off",
  "on",
  "once",
  "only",
  "or",
  "other",
  "our",
  "ours",
  "ourselves",
  "out",
  "over",
  "own",
  "please",
  "same",
  "she",
  "should",
  "so",
  "some",
  "such",
  "than",
  "that",
  "the",
  "their",
  "theirs",
  "them",
  "themselves",
  "then",
  "there",
  "these",
  "they",
  "this",
  "those",
  "through",
  "to",
  "too",
  "under",
  "until",
  "up",
  "use",
  "using",
  "very",
  "want",
  "was",
  "we",
  "were",
  "what",
  "when",
  "where",
  "which",
  "while",
  "who",
  "whom",
  "why",
  "will",
  "with",
  "would",
  "you",
  "your",
  "yours",
  "yourself",
  "yourselves",
]);

/**
 * Bidirectional pt-BR <-> English synonym Equivalence Groups (accent-folded).
 * When a query or skill contains any term in a group, its canonical cross-lingual peers are emitted
 * so a Portuguese request finds an English-authored skill and an English request finds a Portuguese skill.
 */
const BILINGUAL_SYNONYM_GROUPS: readonly (readonly string[])[] = [
  ["relatorio", "relatorios", "report", "reports", "status"],
  ["semanal", "semanais", "weekly", "week", "semana"],
  [
    "reuniao",
    "reunioes",
    "meeting",
    "meetings",
    "pauta",
    "agenda",
    "brief",
    "prep",
  ],
  [
    "planilha",
    "planilhas",
    "spreadsheet",
    "spreadsheets",
    "excel",
    "xlsx",
    "csv",
    "tabela",
    "tabelas",
  ],
  [
    "apresentacao",
    "apresentacoes",
    "slide",
    "slides",
    "deck",
    "decks",
    "pptx",
    "powerpoint",
  ],
  [
    "email",
    "emails",
    "inbox",
    "caixa",
    "entrada",
    "triagem",
    "triage",
    "mensagem",
    "mensagens",
    "rascunho",
    "draft",
  ],
  [
    "codigo",
    "code",
    "revisao",
    "revisar",
    "review",
    "pr",
    "diff",
    "pull",
    "depuracao",
    "depurar",
    "debug",
    "debugging",
    "bug",
    "bugs",
    "erro",
    "erros",
    "falha",
    "stack",
    "trace",
  ],
  [
    "documento",
    "documentos",
    "document",
    "documents",
    "contrato",
    "contratos",
    "contract",
    "pdf",
    "docx",
    "arquivo",
    "arquivos",
  ],
  [
    "prazo",
    "prazos",
    "deadline",
    "deadlines",
    "tarefa",
    "tarefas",
    "task",
    "tasks",
    "acao",
    "acoes",
    "action",
  ],
  ["pesquisa", "pesquisar", "research", "busca", "buscar", "search", "web"],
  [
    "resumo",
    "resumir",
    "summary",
    "summarize",
    "sintese",
    "synthesis",
    "briefing",
    "digest",
  ],
  [
    "dados",
    "data",
    "analise",
    "analisar",
    "analysis",
    "analyze",
    "metricas",
    "metrics",
    "kpi",
    "kpis",
  ],
  [
    "financeiro",
    "financeira",
    "financas",
    "financial",
    "finance",
    "orcamento",
    "budget",
    "custo",
    "custos",
    "cost",
    "fatura",
    "invoice",
  ],
  [
    "nota",
    "notas",
    "note",
    "notes",
    "ata",
    "atas",
    "minutes",
    "transcricao",
    "transcript",
  ],
];

const SYNONYM_MAP = (() => {
  const map = new Map<string, readonly string[]>();
  for (const group of BILINGUAL_SYNONYM_GROUPS) {
    for (const word of group) {
      const existing = map.get(word) ?? [];
      const merged = Array.from(new Set([...existing, ...group]));
      map.set(word, merged);
    }
  }
  return map;
})();

/** Strip diacritics (NFD) and lowercase text. */
export function normalizeText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/**
 * Light bilingual stemmer for Portuguese and English tokens (accent-folded).
 * Keeps roots comparable across plurals and common verb/noun suffixes.
 */
export function stemToken(token: string): string {
  if (token.length <= 3) return token;
  const rules: readonly [RegExp, string][] = [
    [/acoes$/, "acao"],
    [/coes$/, "cao"],
    [/amentos$/, "ament"],
    [/amento$/, "ament"],
    [/imentos$/, "iment"],
    [/imento$/, "iment"],
    [/mente$/, ""],
    [/idades$/, "idad"],
    [/idade$/, "idad"],
    [/adores$/, "ador"],
    [/adoras$/, "ador"],
    [/ador$/, "ador"],
    [/ando$/, ""],
    [/endo$/, ""],
    [/indo$/, ""],
    [/aram$/, ""],
    [/eram$/, ""],
    [/iram$/, ""],
    [/ados$/, "ad"],
    [/adas$/, "ad"],
    [/idos$/, "id"],
    [/idas$/, "id"],
    [/tions$/, "tion"],
    [/ments$/, "ment"],
    [/ings$/, ""],
    [/ing$/, ""],
    [/ies$/, "y"],
    [/ied$/, "y"],
    [/ed$/, ""],
    [/es$/, ""],
    [/s$/, ""],
  ];
  for (const [pattern, replacement] of rules) {
    if (pattern.test(token)) {
      const candidate = token.replace(pattern, replacement);
      if (candidate.length >= 3) return candidate;
    }
  }
  return token;
}

/**
 * Tokenize text into normalized tokens, stems, and bilingual expansions.
 */
export function tokenizeSkillText(
  text: string,
  options: { expandSynonyms?: boolean } = {},
): string[] {
  const expand = options.expandSynonyms ?? true;
  const normalized = normalizeText(text);
  const rawWords = normalized.split(/[^a-z0-9]+/).filter(Boolean);
  const tokens: string[] = [];

  for (const word of rawWords) {
    if (word.length < 2 || STOPWORDS.has(word)) continue;
    tokens.push(word);
    const stem = stemToken(word);
    if (stem !== word && stem.length >= 3 && !STOPWORDS.has(stem)) {
      tokens.push(stem);
    }
    if (expand) {
      const peers = SYNONYM_MAP.get(word) ?? SYNONYM_MAP.get(stem);
      if (peers) {
        for (const peer of peers) {
          if (peer !== word && !STOPWORDS.has(peer)) {
            tokens.push(peer);
            const peerStem = stemToken(peer);
            if (peerStem !== peer && peerStem.length >= 3) {
              tokens.push(peerStem);
            }
          }
        }
      }
    }
  }
  return tokens;
}

/**
 * Extract the first "When to Use" / "Quando usar" / "Triggers" / "Gatilhos" section
 * from a skill's markdown instructions. If no explicit heading exists, extracts the
 * opening paragraph up to the first subheading (capped at 600 chars).
 */
export function extractWhenToUse(instructions?: string): string {
  if (!instructions) return "";
  const lines = instructions.split(/\r?\n/);
  const headingPattern =
    /^#{1,4}\s*(?:when\s+to\s+use|quando\s+usar|gatilhos|triggers|use\s+when|quando\s+acionar)\b/i;
  const anyHeadingPattern = /^#{1,4}\s+\S/;

  let capturing = false;
  const collected: string[] = [];

  for (const line of lines) {
    if (!capturing) {
      if (headingPattern.test(line.trim())) {
        capturing = true;
      }
      continue;
    }
    if (anyHeadingPattern.test(line.trim())) {
      break;
    }
    collected.push(line);
  }

  if (collected.length > 0) {
    return collected.join("\n").trim().slice(0, 800);
  }

  // Fallback: take non-heading lines from the start of instructions before the 2nd heading.
  const opening: string[] = [];
  let seenFirstHeading = false;
  for (const line of lines) {
    if (anyHeadingPattern.test(line.trim())) {
      if (seenFirstHeading) break;
      seenFirstHeading = true;
      continue;
    }
    if (line.trim().length > 0) {
      opening.push(line.trim());
    }
    if (opening.join(" ").length >= 400) break;
  }
  return opening.join(" ").slice(0, 400);
}

/**
 * Extract quoted trigger examples or bullet trigger phrases from instructions
 * (e.g. `"send the weekly update"`, `"prep me for my 2pm"`).
 */
export function extractInstructionTriggers(instructions?: string): string[] {
  if (!instructions) return [];
  const whenSection = extractWhenToUse(instructions);
  if (!whenSection) return [];
  const triggers: string[] = [];
  const quoted = whenSection.matchAll(/"([^"\n]{3,80})"/g);
  for (const match of quoted) {
    if (match[1]) triggers.push(match[1]);
  }
  const singleQuoted = whenSection.matchAll(/'([^'\n]{3,80})'/g);
  for (const match of singleQuoted) {
    if (match[1]) triggers.push(match[1]);
  }
  return triggers;
}

type IndexedDocument<T extends Bm25SkillInput> = {
  skill: T;
  slug: string;
  length: number;
  termFreqs: Map<string, number>;
};

export class SkillBm25Index<T extends Bm25SkillInput = Bm25SkillInput> {
  private readonly docs: IndexedDocument<T>[] = [];
  private readonly docFreqs = new Map<string, number>();
  private readonly avgDocLength: number;

  constructor(skills: readonly T[]) {
    let totalLength = 0;

    for (const skill of skills) {
      const slug = skill.slug.trim();
      if (!slug) continue;

      const whenToUse = extractWhenToUse(skill.instructions);
      const extractedTriggers = extractInstructionTriggers(skill.instructions);
      const allTriggers = [
        ...(skill.triggers ?? []),
        ...extractedTriggers,
      ].join(" ");

      const fieldTokens: readonly [tokens: string[], weight: number][] = [
        [
          tokenizeSkillText(slug.replace(/[-_]+/g, " "), {
            expandSynonyms: true,
          }),
          FIELD_WEIGHTS.slug,
        ],
        [
          tokenizeSkillText(skill.title ?? "", { expandSynonyms: true }),
          FIELD_WEIGHTS.title,
        ],
        [
          tokenizeSkillText(allTriggers, { expandSynonyms: true }),
          FIELD_WEIGHTS.triggers,
        ],
        [
          tokenizeSkillText(skill.summary ?? "", { expandSynonyms: true }),
          FIELD_WEIGHTS.summary,
        ],
        [
          tokenizeSkillText(whenToUse, { expandSynonyms: true }),
          FIELD_WEIGHTS.whenToUse,
        ],
      ];

      const termFreqs = new Map<string, number>();
      let docLength = 0;

      for (const [tokens, weight] of fieldTokens) {
        for (const token of tokens) {
          termFreqs.set(token, (termFreqs.get(token) ?? 0) + weight);
          docLength += weight;
        }
      }

      for (const term of termFreqs.keys()) {
        this.docFreqs.set(term, (this.docFreqs.get(term) ?? 0) + 1);
      }

      this.docs.push({
        skill,
        slug,
        length: Math.max(1, docLength),
        termFreqs,
      });
      totalLength += Math.max(1, docLength);
    }

    this.avgDocLength =
      this.docs.length > 0 ? totalLength / this.docs.length : 1;
  }

  /** Number of indexed skills. */
  get size(): number {
    return this.docs.length;
  }

  /**
   * Query the in-memory BM25 index with a user message.
   * Applies both an absolute score floor (`minScore`) and a relative floor (`minRelativeScore`)
   * against the top candidate, returning at most `maxCandidates` skills (default 3).
   */
  search(
    query: string,
    options: SkillBm25SearchOptions = {},
  ): SkillBm25Match<T>[] {
    if (this.docs.length === 0 || !query.trim()) return [];

    // Tokenize query without synonym expansion first so direct hits weight full,
    // and collect expanded terms with a slightly softer query weight (0.75).
    const directTokens = new Set(
      tokenizeSkillText(query, { expandSynonyms: false }),
    );
    const allQueryTokens = Array.from(
      new Set(tokenizeSkillText(query, { expandSynonyms: true })),
    );
    if (allQueryTokens.length === 0) return [];

    const maxCandidates = Math.max(
      1,
      options.maxCandidates ?? SKILL_HINT_MAX_CANDIDATES,
    );
    const minScore = options.minScore ?? SKILL_HINT_MIN_SCORE;
    const minRelativeScore =
      options.minRelativeScore ?? SKILL_HINT_MIN_RELATIVE_SCORE;

    const totalDocs = this.docs.length;
    const scored: SkillBm25Match<T>[] = [];

    for (const doc of this.docs) {
      let score = 0;
      const matchedTerms: string[] = [];

      for (const term of allQueryTokens) {
        const tf = doc.termFreqs.get(term);
        if (!tf) continue;

        const df = this.docFreqs.get(term) ?? 0;
        // Robertson-Sparck Jones smooth IDF with a small-corpus floor so a bot
        // holding only 1-10 skills on the same topic still scores exact term hits.
        const idf = Math.max(
          0.4,
          Math.log(1 + (totalDocs - df + 0.5) / (df + 0.5)),
        );
        const norm =
          tf +
          BM25_K1 * (1 - BM25_B + BM25_B * (doc.length / this.avgDocLength));
        const termScore = idf * ((tf * (BM25_K1 + 1)) / norm);
        const queryWeight = directTokens.has(term) ? 1.0 : 0.8;

        score += termScore * queryWeight;
        matchedTerms.push(term);
      }

      if (score >= minScore) {
        scored.push({
          skill: doc.skill,
          slug: doc.slug,
          score,
          matchedTerms,
        });
      }
    }

    if (scored.length === 0) return [];

    scored.sort((left, right) =>
      right.score !== left.score
        ? right.score - left.score
        : left.slug < right.slug
          ? -1
          : left.slug > right.slug
            ? 1
            : 0,
    );

    const topScore = scored[0]?.score ?? 0;
    const relativeFloor = topScore * minRelativeScore;

    return scored
      .filter((item) => item.score >= minScore && item.score >= relativeFloor)
      .slice(0, maxCandidates);
  }
}

export function createSkillBm25Index<T extends Bm25SkillInput>(
  skills: readonly T[],
): SkillBm25Index<T> {
  return new SkillBm25Index(skills);
}

/**
 * A per-agent cache of the last BM25 index built for a skill set. Indexing every turn is wasted
 * work: the granted skills change rarely, while the message changes every turn. The signature
 * covers every field the index reads, so an approved/edited skill invalidates it; the map is
 * bounded so a deployment with many Bots cannot grow it without limit.
 */
const INDEX_CACHE_MAX = 64;
const INDEX_CACHE = new Map<
  string,
  { signature: string; index: SkillBm25Index<Bm25SkillInput> }
>();

function skillsSignature(skills: readonly Bm25SkillInput[]): string {
  const hash = createHash("sha256");
  for (const skill of skills) {
    hash.update(skill.slug);
    hash.update("\0");
    hash.update(skill.title ?? "");
    hash.update("\0");
    hash.update(skill.summary ?? "");
    hash.update("\0");
    hash.update(skill.instructions ?? "");
    hash.update("\0");
    hash.update((skill.triggers ?? []).join("\u0001"));
    hash.update("\u0002");
  }
  return hash.digest("hex");
}

function cachedSkillBm25Index<T extends Bm25SkillInput>(
  skills: readonly T[],
  agentId?: string,
): SkillBm25Index<T> {
  const signature = skillsSignature(skills);
  const key = `${agentId ?? ""}\0${signature}`;
  const hit = INDEX_CACHE.get(key);
  if (hit) return hit.index as unknown as SkillBm25Index<T>;
  const index = new SkillBm25Index(skills);
  if (INDEX_CACHE.size >= INDEX_CACHE_MAX) {
    const oldest = INDEX_CACHE.keys().next().value;
    if (oldest !== undefined) INDEX_CACHE.delete(oldest);
  }
  INDEX_CACHE.set(key, {
    signature,
    index: index as unknown as SkillBm25Index<Bm25SkillInput>,
  });
  return index;
}

export function searchSkillsBm25<T extends Bm25SkillInput>(
  skills: readonly T[],
  query: string,
  options: SkillBm25SearchOptions = {},
): SkillBm25Match<T>[] {
  return new SkillBm25Index(skills).search(query, options);
}

/**
 * Escape only the angle brackets of a skill-authored field before it goes inside a prompt section
 * (#156, Sentinel P1/r2). The prompt is not HTML: an `&` is data and must stay exactly as written,
 * so `R&D` and an existing `&amp;` do not become `R&amp;amp;D`. The `<`/`>` replacement follows the
 * repository's `bot-prompt.ts` pattern.
 */
export function escapeSkillPromptText(text: string): string {
  return text.replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

const HINT_INTRO = [
  "Local keyword search (BM25) matched the candidate skill(s) below to the person's latest message.",
  "This match is heuristic and may be wrong: call `skills_read` with a candidate's slug only if it",
  "genuinely fits the task, and ignore it otherwise.",
].join(" ");

function formatHintRow(skill: Bm25SkillInput, maxSummaryChars = 180): string {
  const title = escapeSkillPromptText(
    (skill.title ?? "").replace(/\s+/g, " ").trim(),
  );
  const summaryRaw = escapeSkillPromptText(
    (skill.summary ?? "").replace(/\s+/g, " ").trim(),
  );
  const summary =
    summaryRaw.length > maxSummaryChars
      ? `${summaryRaw.slice(0, maxSummaryChars - 1).trimEnd()}…`
      : summaryRaw;
  return [
    `- \`${escapeSkillPromptText(skill.slug.trim())}\``,
    title ? ` — ${title}` : "",
    summary ? `: ${summary}` : "",
  ].join("");
}

/**
 * Build the per-turn `<skill_hints>` guidance block from the user's latest message.
 *
 * - Runs once per turn outside the tool loop, with zero model calls.
 * - Returns `undefined` when nothing matches above the absolute and relative floors ("silence is part
 *   of the design").
 * - Injects at most 3 candidates (`maxCandidates = 3`) and respects the size ceiling (`maxChars`).
 * - Records suggested slugs in `SkillDiscoveryTracker` when `turnId` or `tracker` is provided.
 */
export function skillHintGuidance(
  skills: readonly Bm25SkillInput[],
  query: string,
  options: SkillHintGuidanceOptions = {},
): string | undefined {
  const matches = cachedSkillBm25Index(skills, options.agentId).search(
    query,
    options,
  );
  if (matches.length === 0) return undefined;

  const maxChars =
    options.maxChars ??
    (options.tokenBudget !== undefined
      ? Math.max(1, options.tokenBudget) * CHARS_PER_TOKEN
      : SKILL_HINT_MAX_CHARS);

  if (HINT_INTRO.length >= maxChars) return undefined;

  const rows = matches.map((match) => ({
    slug: match.slug,
    row: formatHintRow(match.skill),
  }));

  const keptSlugs: string[] = [];
  const keptRows: string[] = [];

  for (const item of rows) {
    const candidateBody = [HINT_INTRO, "", ...keptRows, item.row].join("\n");
    if (candidateBody.length <= maxChars) {
      keptRows.push(item.row);
      keptSlugs.push(item.slug);
    } else if (keptRows.length === 0) {
      // Truncate the single row so at least the top match fits under a very tight ceiling.
      const available = maxChars - HINT_INTRO.length - 2;
      if (available >= 16) {
        keptRows.push(`${item.row.slice(0, available - 1).trimEnd()}…`);
        keptSlugs.push(item.slug);
      }
      break;
    } else {
      break;
    }
  }

  if (keptRows.length === 0) return undefined;

  const tracker = options.tracker ?? defaultSkillDiscoveryTracker;
  const turnKey = options.turnId ?? "latest";
  tracker.recordSuggested(turnKey, keptSlugs, options.agentId);

  return [HINT_INTRO, "", ...keptRows].join("\n");
}

/**
 * Instrumentation for local skill discovery (#156, feeding #2 and #115):
 * tracks how often suggested candidate skills are actually opened via `skills_read` (hits / acertos)
 * versus ignored (noise / ruído).
 */
export type SkillTurnRecord = {
  turnId: string;
  agentId?: string;
  suggested: string[];
  opened: Set<string>;
};

export type SkillDiscoveryStats = {
  /** Number of turns where at least one skill hint was suggested. */
  turnsWithHints: number;
  /** Total candidate skill suggestions injected across turns. */
  totalSuggested: number;
  /** Suggested candidates that the agent actually opened with `skills_read` (acertos). */
  hits: number;
  /** Suggested candidates that the agent did not open with `skills_read` (ruído). */
  noise: number;
  /** `skills_read` calls for skills that were not in the turn's suggested hints. */
  unhintedReads: number;
  /** Ratio `hits / totalSuggested` (0 when `totalSuggested === 0`). */
  hitRate: number;
};

export type PerSkillDiscoveryStats = {
  slug: string;
  suggested: number;
  hits: number;
  noise: number;
  unhintedReads: number;
};

export class SkillDiscoveryTracker {
  private readonly turns = new Map<string, SkillTurnRecord>();
  private latestTurnId: string | undefined;
  private readonly maxTurns: number;

  constructor(options: { maxTurns?: number } = {}) {
    this.maxTurns = Math.max(10, options.maxTurns ?? 500);
  }

  /**
   * Record the candidate skill slugs suggested at the start of a turn.
   */
  recordSuggested(
    turnId: string,
    slugs: readonly string[],
    agentId?: string,
  ): void {
    const normalized = Array.from(
      new Set(slugs.map((slug) => slug.trim()).filter(Boolean)),
    );
    if (normalized.length === 0) return;

    const existing = this.turns.get(turnId);
    if (existing) {
      for (const slug of normalized) {
        if (!existing.suggested.includes(slug)) {
          existing.suggested.push(slug);
        }
      }
      if (agentId) existing.agentId = agentId;
    } else {
      if (this.turns.size >= this.maxTurns) {
        const oldestKey = this.turns.keys().next().value;
        if (oldestKey !== undefined) this.turns.delete(oldestKey);
      }
      this.turns.set(turnId, {
        turnId,
        ...(agentId ? { agentId } : {}),
        suggested: normalized,
        opened: new Set(),
      });
    }
    this.latestTurnId = turnId;
  }

  /**
   * Record that the agent called `skills_read` for `slug`.
   * If `turnId` is omitted, attributes the read to the most recent turn with hints.
   */
  recordOpened(slug: string, turnId?: string): boolean {
    const normalized = slug.trim();
    if (!normalized) return false;
    const key = turnId ?? this.latestTurnId;
    if (!key) return false;
    let record = this.turns.get(key);
    if (!record) {
      if (this.turns.size >= this.maxTurns) {
        const oldestKey = this.turns.keys().next().value;
        if (oldestKey !== undefined) this.turns.delete(oldestKey);
      }
      record = {
        turnId: key,
        suggested: [],
        opened: new Set(),
      };
      this.turns.set(key, record);
    }
    record.opened.add(normalized);
    return record.suggested.includes(normalized);
  }

  /**
   * Compute aggregate hit (`acertos`) vs. noise (`ruído`) statistics across recorded turns.
   */
  getStats(): SkillDiscoveryStats {
    let turnsWithHints = 0;
    let totalSuggested = 0;
    let hits = 0;
    let noise = 0;
    let unhintedReads = 0;

    for (const record of this.turns.values()) {
      if (record.suggested.length > 0) {
        turnsWithHints += 1;
      }
      const suggestedSet = new Set(record.suggested);
      for (const slug of record.suggested) {
        totalSuggested += 1;
        if (record.opened.has(slug)) {
          hits += 1;
        } else {
          noise += 1;
        }
      }
      for (const openedSlug of record.opened) {
        if (!suggestedSet.has(openedSlug)) {
          unhintedReads += 1;
        }
      }
    }

    return {
      turnsWithHints,
      totalSuggested,
      hits,
      noise,
      unhintedReads,
      hitRate: totalSuggested > 0 ? hits / totalSuggested : 0,
    };
  }

  /**
   * Compute hit vs. noise statistics for a single skill slug.
   */
  statsForSkill(slug: string): PerSkillDiscoveryStats {
    const target = slug.trim();
    let suggested = 0;
    let hits = 0;
    let noise = 0;
    let unhintedReads = 0;

    for (const record of this.turns.values()) {
      const wasSuggested = record.suggested.includes(target);
      const wasOpened = record.opened.has(target);
      if (wasSuggested) {
        suggested += 1;
        if (wasOpened) hits += 1;
        else noise += 1;
      } else if (wasOpened) {
        unhintedReads += 1;
      }
    }

    return { slug: target, suggested, hits, noise, unhintedReads };
  }

  reset(): void {
    this.turns.clear();
    this.latestTurnId = undefined;
  }
}

export const defaultSkillDiscoveryTracker = new SkillDiscoveryTracker();
