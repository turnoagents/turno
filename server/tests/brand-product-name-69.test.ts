import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import {
  A2UI_CATALOG,
  buildGenerativeUiGuideNotice,
  LEGACY_UI_CATALOG_IDS,
  normalizeA2uiCatalogId,
  normalizeA2uiOperationCatalogId,
  PRODUCT_UI_CATALOG_ID,
  RENDER_UI_DESCRIPTION,
} from "../../shared/a2ui-catalog";
import {
  ALREADY_WAITING,
  OUTCOME_UNKNOWN,
  outcomeForPerson,
} from "../../shared/approval-outcomes";
import {
  CONFIGURE_GUIDANCE_LINES,
  DESTRUCTIVE_TOOL_NOTE,
  workingGuidance,
} from "../../shared/bot-prompt";
import {
  brandPrompt,
  productName,
  setProductName,
} from "../../shared/product-name";
import {
  PART_NOTE_OPENING,
  partNoteOpening,
  withoutPartNote,
} from "../../shared/read-result-part";
import {
  RECORDER_COLLECTS,
  recorderDisclosureFor,
} from "../../shared/recorder-disclosure";

const REPO_ROOT = resolve(import.meta.dir, "../..");

describe("Brand guard: Turno reaches people and models, never OpenBot (#69)", () => {
  const originalProductName = productName();
  afterEach(() => setProductName(originalProductName));

  test("runtime prompt, tool descriptions, approvals, and errors contain Turno and never OpenBot", () => {
    setProductName("Turno");
    try {
      const assembled = [
        `You are Analyst, a Bot in ${productName()}.`,
        workingGuidance({ hasTools: true, askBeforeChanges: true }),
        brandPrompt(CONFIGURE_GUIDANCE_LINES.join("\n")),
        brandPrompt(DESTRUCTIVE_TOOL_NOTE),
        RENDER_UI_DESCRIPTION,
        buildGenerativeUiGuideNotice(A2UI_CATALOG),
        ALREADY_WAITING,
        outcomeForPerson(ALREADY_WAITING),
        outcomeForPerson(OUTCOME_UNKNOWN),
        partNoteOpening(),
        recorderDisclosureFor("team"),
        recorderDisclosureFor("personal"),
        ...RECORDER_COLLECTS.map(
          (item) => `${item.title}: ${item.description}`,
        ),
      ].join("\n\n");

      expect(assembled).toContain("Turno");
      expect(assembled).not.toMatch(/\bOpenBot\b/);

      // Dynamic branding: changing productName() updates outputs without module reload
      setProductName("AcmeDesk");
      expect(partNoteOpening()).toBe("[AcmeDesk: this answer is ");
      const rebrandedGuidance = workingGuidance({
        hasTools: true,
        askBeforeChanges: true,
      }).join("\n");
      expect(rebrandedGuidance).toContain("AcmeDesk");
      expect(rebrandedGuidance).not.toMatch(/\bOpenBot\b/);
    } finally {
      setProductName(originalProductName);
    }
  });

  test("withoutPartNote strips both current Turno and legacy OpenBot notes", () => {
    setProductName("Turno");
    const turnoNote =
      "Hello world.\n\n[Turno: this answer is 12,000 characters long. This is part 1 of 3: call read_result_part.]";
    const legacyNote = `${"Hello world."}\n\n${PART_NOTE_OPENING}12,000 characters long. This is part 2 of 3: call read_result_part.]`;

    expect(withoutPartNote(turnoNote)).toEqual({
      text: "Hello world.",
      part: 1,
      parts: 3,
    });
    expect(withoutPartNote(legacyNote)).toEqual({
      text: "Hello world.",
      part: 2,
      parts: 3,
    });
  });

  test("A2UI catalog uses turno/ui@1 canonically and accepts legacy openbot/ui@1 alias", () => {
    expect(PRODUCT_UI_CATALOG_ID).toBe("turno/ui@1");
    expect(LEGACY_UI_CATALOG_IDS).toContain("openbot/ui@1");
    expect(A2UI_CATALOG.catalogId).toBe("turno/ui@1");
    expect(A2UI_CATALOG.catalogIds).toContain("turno/ui@1");
    expect(A2UI_CATALOG.catalogIds).toContain("openbot/ui@1");
    expect(RENDER_UI_DESCRIPTION).toContain('"turno/ui@1"');
    expect(RENDER_UI_DESCRIPTION).not.toContain("openbot/ui@1");

    expect(normalizeA2uiCatalogId("openbot/ui@1")).toBe("turno/ui@1");
    expect(normalizeA2uiCatalogId("turno/ui@1")).toBe("turno/ui@1");
    expect(normalizeA2uiCatalogId("custom/ui@2")).toBe("custom/ui@2");

    const normalized = normalizeA2uiOperationCatalogId({
      version: "1.0",
      createSurface: {
        surfaceId: "legacy-1",
        catalogId: "openbot/ui@1",
        dataModel: {},
      },
    });
    expect(normalized.createSurface.catalogId).toBe("turno/ui@1");
  });

  test("static scan: no unallowlisted 'OpenBot' string literals in server/src/ or shared/", () => {
    /**
     * Explicit allowlist of internal identifiers, wire headers, protocol context keys,
     * legacy read aliases, and raw template files whose outputs pass through `brandPrompt()`.
     * Every entry here is invisible to end users and models (or branded before emission).
     */
    const ALLOWLIST_BY_FILE: Record<string, readonly string[]> = {
      // Branding engine itself
      "shared/product-name.ts": ['"OpenBot"'],
      // Wire protocol headers
      "shared/client-capabilities.ts": ['"OpenBot-Capabilities"'],
      "server/src/long-poll.ts": ['"OpenBot-Long-Poll"'],
      // Internal harness catalog key
      "shared/harnesses.ts": ['"OpenBot"'],
      // Legacy read alias for stored split tool results
      "shared/read-result-part.ts": ['"[OpenBot: this answer is "'],
      // Raw prompt templates always passed through brandPrompt() at runtime
      "shared/bot-prompt.ts": ["*TEMPLATE_FILE*"],
      // Internal AG-UI / Mastra bridge context keys
      "server/src/copilot.ts": [
        '"OpenBot standing role"',
        '"OpenBot granted tools guidance"',
        '"OpenBot Bot id"',
        '"OpenBot deployment tools"',
        '"OpenBot signed run assertion"',
        '"OpenBot learned skills"',
      ],
      "server/src/learning/remote.ts": ['"OpenBot learned skills"'],
      "server/src/projects/instructions.ts": ['"OpenBot project instructions"'],
      "server/src/memory/tools.ts": ['"OpenBot personal memory"'],
      "server/src/memory/store.ts": ['"OpenBot memory"'],
      // Internal error class name
      "server/src/agents/plan-model.ts": ['"OpenBotModelAuthenticationError"'],
      "server/src/agents/provider-refusal.ts": [
        '"OpenBotModelAuthenticationError"',
      ],
      "server/src/desktop-connection-failure.ts": [
        '"OpenBotModelAuthenticationError"',
      ],
      "server/src/learning/model-endpoint.ts": [
        '"OpenBotModelAuthenticationError"',
      ],
      // Internal provider limit enum key (user-facing text on line 77 uses productName())
      "server/src/agents/tool-limit.ts": ['"OpenBot"'],
      // Upstream Composio config name matcher (keeps existing configs matched)
      "server/src/plugins/composio-client/model.ts": ['"(OpenBot)"'],
      // Exact-match upgrade table for legacy starter instructions
      "server/src/tenant-package.ts": ["*LEGACY_STARTER_MATCH*"],
      // Windows C# mutex helper class name & env var
      "server/src/provider-oauth-lock.ts": ["*WIN_LOCK_CSHARP*"],
      // Internal diagnostic reader metadata
      "server/src/import/bundle.ts": ['"OpenBot transfer/import reader"'],
    };

    const violations: string[] = [];

    for (const rootRel of ["server/src", "shared"]) {
      const rootAbs = join(REPO_ROOT, rootRel);
      for (const fileAbs of walkTsFiles(rootAbs)) {
        const rel = relative(REPO_ROOT, fileAbs).replaceAll("\\", "/");
        const allow = ALLOWLIST_BY_FILE[rel] ?? [];
        if (
          allow.includes("*TEMPLATE_FILE*") ||
          allow.includes("*LEGACY_STARTER_MATCH*") ||
          allow.includes("*WIN_LOCK_CSHARP*")
        ) {
          continue;
        }
        const source = readFileSync(fileAbs, "utf8");
        const literals = extractOpenBotLiterals(source);
        for (const hit of literals) {
          if (!allow.includes(hit.raw)) {
            violations.push(`${rel}:${hit.line}: ${hit.raw}`);
          }
        }
      }
    }

    expect(violations).toEqual([]);
  });
});

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "dist") continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...walkTsFiles(full));
    } else if (
      (entry.endsWith(".ts") || entry.endsWith(".tsx")) &&
      !entry.endsWith(".test.ts") &&
      !entry.endsWith(".test.tsx")
    ) {
      out.push(full);
    }
  }
  return out;
}

function extractOpenBotLiterals(
  source: string,
): { line: number; raw: string }[] {
  const hits: { line: number; raw: string }[] = [];
  let i = 0;
  let line = 1;
  const n = source.length;

  while (i < n) {
    const c = source[i];
    if (c === "\n") {
      line++;
      i++;
      continue;
    }
    // Line comment
    if (c === "/" && source[i + 1] === "/") {
      const nl = source.indexOf("\n", i + 2);
      i = nl === -1 ? n : nl;
      continue;
    }
    // Block comment
    if (c === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      const stop = end === -1 ? n : end + 2;
      for (let k = i; k < stop; k++) if (source[k] === "\n") line++;
      i = stop;
      continue;
    }
    // String or template literal
    if (c === '"' || c === "'" || c === "`") {
      const quote = c;
      const start = i;
      const startLine = line;
      i++;
      let terminated = false;
      while (i < n) {
        const ch = source[i];
        if (ch === "\\") {
          if (source[i + 1] === "\n") line++;
          i += 2;
          continue;
        }
        if (ch === "\n") {
          // Single- and double-quoted strings cannot span unescaped newlines (guards against apostrophes in regex literals).
          if (quote !== "`") {
            line++;
            i++;
            break;
          }
          line++;
        }
        if (ch === quote) {
          i++;
          terminated = true;
          break;
        }
        i++;
      }
      if (terminated) {
        const raw = source.slice(start, i);
        if (/\bOpenBot\b/.test(raw)) {
          hits.push({ line: startLine, raw });
        }
      }
      continue;
    }
    i++;
  }
  return hits;
}
