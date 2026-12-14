import { productName } from "@openbot/shared/product-name";
/**
 * The one package every source is read into, and the pure readers that fill it.
 *
 * WHY A PACKAGE. The screen, the CLI and the planner all need the same answer to "what would come
 * from this file?" — one object with agents, skills, routines, memories and (when the source has
 * them) conversations. The readers here never touch a database and never write: they turn bytes into
 * this shape, and `plan.ts` decides what is new, what changes and what cannot come.
 *
 * LICENSES. The Grok Bot reader is adapted from OpenMausBot's `shared/grok-import.ts` (Apache-2.0);
 * the ZIP reader from Tucano's `src/core/zip.ts` (Apache-2.0); the OpenBot transfer shape follows
 * Codync's `host/src/import/manifest.rs` (Apache-2.0). The credits are in NOTICE. No code from the
 * AGPL agentes.chat readers is used in this file; the Paperclip reader, when it arrives, will carry
 * its own header and NOTICE entry.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { inflateRawSync } from "node:zlib";
import { parse as parseYaml } from "yaml";

export const BUNDLE_FORMAT = "turno.bundle";
export const BUNDLE_VERSION = 1;
/** The package ceiling the Atlas fixed; per-item limits are below it. */
export const MAX_PACKAGE_BYTES = 32 * 1024 * 1024;
export const MAX_ENTRY_BYTES = 8 * 1024 * 1024;
export const MAX_FILES = 5_000;
export const MAX_AGENTS = 200;
export const MAX_SKILLS = 300;
export const MAX_ROUTINES = 1_000;
export const MAX_MEMORIES = 5_000;
export const MAX_INSTRUCTIONS = 20_000;
export const MAX_NAME = 80;
export const MAX_TITLE = 120;
export const MAX_DESCRIPTION = 1_000;
export const MAX_MEMORY = 2_000;
export const MAX_SUMMARY = 200;
/** Where the person reconnects an AI account and a connected app. */
export const ACCOUNTS_PATH = "/settings/ai";
export const CONNECTIONS_PATH = "/settings/connected-accounts";

export type BundleSource = {
  /** `openbot`, `openbot-transfer`, `grok-bot`, `turno`, … */
  app: string;
  /** The package's own id, never a model's guess. */
  ref: string;
  name: string;
};

export type BundleSkill = {
  key: string;
  slug: string;
  title: string;
  summary: string;
  instructions: string;
};

export type BundleRoutine = {
  key: string;
  name: string;
  instruction: string;
  cron: string | null;
  timezone: string;
  enabled: boolean;
};

export type BundleMemory = {
  key: string;
  /**
   * The memory's id in the source, when the package carries one (#563). It is what lets a
   * re-import find the row the previous import made even when the source changed the text.
   */
  sourceId?: string;
  content: string;
  createdAt: string | null;
};

export type BundleAgent = {
  key: string;
  /** The Turno id, when the source has one that is safe to keep. */
  id: string;
  name: string;
  title: string;
  roleDescription: string;
  instructions: string;
  model: string | null;
  effort: string | null;
  /** Models the source would fall back to, in its own spelling. */
  backupModels?: string[];
  skills: BundleSkill[];
  routines: BundleRoutine[];
  memories: BundleMemory[];
};

export type BundleMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string | null;
};

export type BundleChannel = {
  key: string;
  name: string;
  title: string;
  agentKeys: string[];
  messages: BundleMessage[];
};

export type BundleLeftOut = {
  kind:
    | "agent"
    | "skill"
    | "routine"
    | "memory"
    | "conversation"
    | "message"
    | "file"
    | "app";
  label: string;
  reason: string;
  code: string;
};

export type BundleAccount = {
  provider: string;
  label: string;
};

export type ImportBundle = {
  format: typeof BUNDLE_FORMAT;
  version: typeof BUNDLE_VERSION;
  source: BundleSource;
  agents: BundleAgent[];
  /** Skills of the person, not of one agent (Turno's own export); readers may also put them under an agent. */
  skills: BundleSkill[];
  channels: BundleChannel[];
  accounts: BundleAccount[];
  /** Connected apps the source used; they have nothing to connect to here. */
  connections: string[];
  leftOut: BundleLeftOut[];
  /** Which reader produced this package and under which license, for the report. */
  readers: Array<{ component: string; license: string; origin: string }>;
};

export class BundleError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "BundleError";
  }
}

const text = (value: unknown): string =>
  typeof value === "string" ? value : "";
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const first = (...values: unknown[]): string =>
  values
    .map(text)
    .find((value) => value.trim().length > 0)
    ?.trim() ?? "";
export const clip = (value: string, length: number): string =>
  Array.from(value).slice(0, length).join("");
export const slug = (value: string): string =>
  value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);

/** One stable id per source item; the same key is what `apply` excludes and what an update finds. */
export const stableId = (prefix: string, ...parts: string[]): string =>
  `${prefix}_${createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 24)}`;

export function emptyBundle(source: BundleSource): ImportBundle {
  return {
    format: BUNDLE_FORMAT,
    version: BUNDLE_VERSION,
    source,
    agents: [],
    skills: [],
    channels: [],
    accounts: [],
    connections: [],
    leftOut: [],
    readers: [],
  };
}

// ── Secrets ────────────────────────────────────────────────────────────────────

const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bsk-ant-[A-Za-z0-9_-]{10,}/,
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /\bgh[pousr]_[A-Za-z0-9._-]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  /\b(bearer)\s+[A-Za-z0-9._~+/=-]{20,}/i,
  /\b(password|senha|passwd|secret|api[_ -]?key|token)\s*[:=]\s*\S{6,}/i,
];

/** Whether a text field looks like it carries a credential. Never returns the matched text. */
export function looksLikeSecret(value: string): boolean {
  return SECRET_PATTERNS.some((pattern) => pattern.test(value));
}

const SECRET_PATH =
  /(?:^|\/)(?:\.env(?:\..*)?|auth(?:-profiles)?\.json|credentials?(?:\.[^/]*)?|cookies?(?:\.[^/]*)?|tokens?(?:\.[^/]*)?|id_rsa|id_ed25519|.*\.(?:pem|key|p12|pfx))(?:\/|$)/i;

/** A path that holds a credential is never read, whatever its bytes say. */
export function secretPath(path: string): boolean {
  return SECRET_PATH.test(path.replaceAll("\\", "/"));
}

/** The credential-looking keys in a JSON value, by name only; values are never returned. */
export function credentialKeys(value: unknown, path = ""): string[] {
  if (Array.isArray(value))
    return value.flatMap((item, index) =>
      credentialKeys(item, `${path}[${index}]`),
    );
  if (!value || typeof value !== "object") return [];
  return Object.entries(value as Record<string, unknown>).flatMap(
    ([key, child]) => {
      const here = path ? `${path}.${key}` : key;
      const normalized = key
        .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
        .replace(/[\s-]+/g, "_")
        .toLowerCase();
      const named =
        /(?:password|passwd|passphrase|secret|api_?key|access_?key|token|authorization|bearer|cookie|private_?key|credential)/.test(
          normalized,
        ) || normalized.endsWith("_key");
      return [...(named ? [here] : []), ...credentialKeys(child, here)];
    },
  );
}

// ── ZIP (Tucano, Apache-2.0) ──────────────────────────────────────────────────

type ZipEntry = {
  name: string;
  size: number;
  compressed: number;
  method: number;
  offset: number;
};

export type ZipArchive = {
  entries: Map<string, ZipEntry>;
  read: (name: string, max?: number) => Uint8Array | undefined;
};

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

/** Reads the central directory of a .zip, stored or deflated, never ZIP64 or encrypted. */
export function readZip(bytes: Uint8Array): ZipArchive {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tail = Math.min(bytes.length, 22 + 0xffff);
  let end = -1;
  for (let i = bytes.length - 22; i >= bytes.length - tail; i -= 1)
    if (i >= 0 && view.getUint32(i, true) === EOCD) {
      end = i;
      break;
    }
  if (end < 0) throw new BundleError("invalid_zip", "The .zip is corrupt.");
  const count = view.getUint16(end + 10, true);
  const directorySize = view.getUint32(end + 12, true);
  const directoryOffset = view.getUint32(end + 16, true);
  if (
    count === 0xffff ||
    directoryOffset === 0xffffffff ||
    count > MAX_FILES ||
    directoryOffset + directorySize > bytes.length
  )
    throw new BundleError(
      "invalid_zip",
      "The .zip is too big or uses ZIP64/encryption, which this importer does not read.",
    );
  const entries = new Map<string, ZipEntry>();
  let at = directoryOffset;
  for (let index = 0; index < count; index += 1) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== CENTRAL)
      throw new BundleError(
        "invalid_zip",
        "The .zip central directory is corrupt.",
      );
    const flags = view.getUint16(at + 8, true);
    const method = view.getUint16(at + 10, true);
    const compressed = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const offset = view.getUint32(at + 42, true);
    const external = view.getUint32(at + 38, true);
    const unixMode = external >>> 16;
    if ((unixMode & 0o170000) === 0o120000)
      throw new BundleError(
        "invalid_zip",
        "The .zip contains a symbolic link, which this importer does not follow.",
      );
    const name = new TextDecoder(flags & 0x800 ? "utf-8" : "latin1").decode(
      bytes.subarray(at + 46, at + 46 + nameLength),
    );
    at += 46 + nameLength + extraLength + commentLength;
    if (flags & 1 || name.endsWith("/")) continue;
    entries.set(name, { name, size, compressed, method, offset });
  }
  return {
    entries,
    read(name, max = MAX_ENTRY_BYTES) {
      const entry = entries.get(name);
      if (!entry) return undefined;
      if (entry.size > max)
        throw new BundleError(
          "too_large",
          `"${basename(name)}" is larger than the importer reads.`,
        );
      if (entry.offset + 30 > bytes.length) return undefined;
      if (view.getUint32(entry.offset, true) !== LOCAL)
        throw new BundleError("invalid_zip", "The .zip entry is corrupt.");
      const start =
        entry.offset +
        30 +
        view.getUint16(entry.offset + 26, true) +
        view.getUint16(entry.offset + 28, true);
      if (start + entry.compressed > bytes.length)
        throw new BundleError("invalid_zip", "The .zip entry is cut off.");
      const raw = bytes.subarray(start, start + entry.compressed);
      if (entry.method === 0) return raw;
      if (entry.method !== 8)
        throw new BundleError(
          "invalid_zip",
          "The .zip uses a compression this importer does not read.",
        );
      try {
        return new Uint8Array(
          inflateRawSync(raw, { maxOutputLength: entry.size }),
        );
      } catch {
        throw new BundleError(
          "invalid_zip",
          "The .zip entry could not be read.",
        );
      }
    },
  };
}

/** Refuses a path that leaves the package, and keeps nothing with a credential in its name. */
export function safeArchivePath(name: string): boolean {
  const normalized = name.replaceAll("\\", "/");
  if (
    normalized.startsWith("/") ||
    /^[A-Za-z]:/.test(normalized) ||
    normalized.split("/").some((part) => part === ".." || part === "")
  )
    throw new BundleError(
      "invalid_path",
      "The package has a path that leaves its folder.",
    );
  return !secretPath(normalized);
}

export function readZipFile(path: string): ZipArchive {
  return readZip(readFileSync(path));
}

/** The JSON documents a chat reply may carry: bare, fenced, or surrounded by prose. */
export function documentsIn(textValue: string): unknown[] {
  const repaired = textValue.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
  for (const candidate of repaired === textValue
    ? [textValue]
    : [textValue, repaired]) {
    const whole = looseJson(candidate.trim());
    if (whole !== undefined) return [whole];
    const documents = bracedObjects(candidate)
      .map(looseJson)
      .filter((value) => value !== undefined);
    if (documents.length) return documents;
  }
  return [];
}

function looseJson(value: string): unknown {
  for (const attempt of [value, dropTrailingCommas(value)]) {
    try {
      return JSON.parse(attempt) as unknown;
    } catch {
      // Try the repaired text.
    }
  }
  return undefined;
}

function dropTrailingCommas(value: string): string {
  let out = "";
  let quoted = false;
  let escaped = false;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index] as string;
    if (quoted) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') quoted = false;
    } else if (character === '"') quoted = true;
    else if (character === "," && /^\s*[}\]]/.test(value.slice(index + 1)))
      continue;
    out += character;
  }
  return out;
}

function bracedObjects(value: string): string[] {
  const found: string[] = [];
  let at = value.indexOf("{");
  while (at >= 0) {
    let depth = 0;
    let quoted = false;
    let end = -1;
    for (let index = at; index < value.length && end < 0; index += 1) {
      const character = value[index];
      if (quoted) {
        if (character === "\\") index += 1;
        else if (character === '"') quoted = false;
      } else if (character === '"') quoted = true;
      else if (character === "{") depth += 1;
      else if (character === "}" && --depth === 0) end = index;
    }
    if (end < 0) break;
    found.push(value.slice(at, end + 1));
    at = value.indexOf("{", end + 1);
  }
  return found;
}

// ── Grok Bot (adapted from OpenMausBot, Apache-2.0) ───────────────────────────

const GROK_FORMATS = new Set([
  "grok-bot-export",
  "openmaus.grok/1",
  "grokbot-bundle/v1",
]);
const GROK_MAX_CHARS = 4 * 1024 * 1024;

export const GROK_EXPORT_PROMPT = `I'm moving to Turno and need a complete, machine-readable copy of your setup. Do not change, pause or delete anything.

Write one JSON document with exactly this shape, then save it as turno-export-<your name>.json (your name in lowercase, spaces as hyphens): in my Downloads folder if you can write to my computer, otherwise in your workspace, and attach it to your reply. If you cannot attach files, put the whole document in a single \`\`\`json code block instead.

{
  "format": "turno.bundle",
  "version": 1,
  "source": { "app": "grok-bot", "ref": "grok-bot", "name": "Grok Bot" },
  "agents": [
    {
      "key": "your name as lowercase-hyphens",
      "name": "your name",
      "title": "your label/job title, or empty",
      "instructions": "your full role, job description and lasting rules, verbatim where you can",
      "skills": [
        { "slug": "skill-name", "title": "skill name", "summary": "when to use it", "instructions": "the COMPLETE skill text, verbatim" }
      ],
      "routines": [
        { "key": "routine-key", "name": "routine name", "instruction": "the COMPLETE instruction, verbatim", "cron": "5-field cron in the routine's time zone, or null", "timezone": "IANA time zone", "enabled": true }
      ],
      "memories": [
        { "key": "memory-key", "content": "one short fact you remember about the work", "createdAt": null }
      ]
    }
  ]
}

Include EVERY agent you own, not only the one in this conversation, with every skill and routine enabled for it, full text rather than summaries. A routine with an event trigger (Slack, GitHub, email, webhook) has "cron": null; say in your reply what starts it. Never include passwords, API keys, tokens, webhook keys, cookies or card numbers. If you cannot read something, leave it out and tell me what you left out; never guess. Output valid JSON only.`;

type GrokBot = {
  name: string;
  title: string;
  description: string;
  instructions: string;
  memories: string[];
  userFacts: string[];
  skills: { name: string; description: string; instructions: string }[];
  routines: {
    name: string;
    instruction: string;
    trigger: string;
    cron: string;
    when: string;
    timeZone: string;
    paused: boolean;
    details: string;
  }[];
  apps: string[];
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const oneLine = (value: string): string => value.replace(/\s+/g, " ").trim();
const strings = (value: unknown): string[] =>
  list(value)
    .map((item) =>
      isRecord(item) ? first(item.text, item.content, item.name) : text(item),
    )
    .filter(Boolean);

function looksLikeBot(value: unknown): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    Boolean(text(value.name)) &&
    ["instructions", "memories", "user_facts", "skills", "routines"].some(
      (key) => key in value,
    )
  );
}

function grokDocuments(value: string): Record<string, unknown>[] {
  const repaired = value.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
  for (const candidate of repaired === value ? [value] : [value, repaired]) {
    const whole = looseJson(candidate.trim());
    if (
      isRecord(whole) &&
      (GROK_FORMATS.has(text(whole.format)) || whole.format === BUNDLE_FORMAT)
    )
      return [whole];
    if (isRecord(whole) && Array.isArray(whole.bots)) return [whole];
    if (looksLikeBot(whole)) return [{ bots: [whole] }];
    if (Array.isArray(whole) && whole.length > 0 && whole.every(looksLikeBot))
      return [{ bots: whole }];
    const documents = bracedObjects(candidate)
      .map(looseJson)
      .filter(
        (item): item is Record<string, unknown> =>
          isRecord(item) &&
          (GROK_FORMATS.has(text(item.format)) ||
            item.format === BUNDLE_FORMAT ||
            item.format === "agenteschat.bundle" ||
            text(item.format).startsWith("openbot-") ||
            Array.isArray(item.bots)),
      );
    if (documents.length) return documents;
  }
  return [];
}

function readGrokBot(bot: Record<string, unknown>): GrokBot {
  return {
    name: oneLine(first(bot.name)),
    title: oneLine(first(bot.title)),
    description: text(bot.description),
    instructions: first(bot.instructions, bot.soul, bot.systemPrompt),
    memories: strings(bot.memories),
    userFacts: strings(bot.user_facts ?? bot.userFacts),
    skills: list(bot.skills).flatMap((skill) => {
      if (typeof skill === "string")
        return [{ name: skill.trim(), description: "", instructions: "" }];
      if (!isRecord(skill)) return [];
      return [
        {
          name: first(skill.name, skill.title),
          description: first(skill.description, skill.summary),
          instructions: first(
            skill.instructions,
            skill.body,
            skill.content,
            skill.text,
          ),
        },
      ];
    }),
    routines: list(bot.routines).flatMap((routine) => {
      if (!isRecord(routine)) return [];
      return [
        {
          name: first(routine.name, routine.title),
          instruction: first(
            routine.instruction,
            routine.prompt,
            routine.instructions,
            routine.task,
          ),
          trigger: first(routine.trigger).toLowerCase(),
          cron: first(
            routine.schedule_cron,
            routine.cron,
            routine.cronExpression,
          ),
          when: first(routine.schedule_text, routine.schedule, routine.when),
          timeZone: first(routine.timezone, routine.timeZone, routine.tz),
          paused: routine.paused === true,
          details: first(routine.trigger_details, routine.details),
        },
      ];
    }),
    apps: list(bot.apps ?? bot.plugins ?? bot.integrations)
      .map((app) =>
        typeof app === "string"
          ? app.trim()
          : first(record(app).name, record(app).label, record(app).id),
      )
      .filter(Boolean),
  };
}

function mergeGrokBots(bots: readonly GrokBot[]): GrokBot[] {
  const merged = new Map<string, GrokBot>();
  for (const bot of bots) {
    const key = bot.name.toLowerCase();
    const into = merged.get(key);
    if (!into) {
      merged.set(key, structuredClone(bot));
      continue;
    }
    const union = <T>(mine: T[], theirs: T[]): T[] => [
      ...new Map(
        [...mine, ...theirs].map((item) => [JSON.stringify(item), item]),
      ).values(),
    ];
    merged.set(key, {
      name: into.name,
      title: bot.title || into.title,
      description: bot.description || into.description,
      instructions: bot.instructions || into.instructions,
      memories: union(into.memories, bot.memories),
      userFacts: union(into.userFacts, bot.userFacts),
      skills: union(into.skills, bot.skills),
      routines: union(into.routines, bot.routines),
      apps: union(into.apps, bot.apps),
    });
  }
  return [...merged.values()];
}

/** A Grok Bot reply or file as a bundle. `source.ref` is always `grok-bot`, never the model's ref. */
export function readGrok(textValue: string): ImportBundle {
  if (textValue.length > GROK_MAX_CHARS)
    throw new BundleError("too_large", "The Grok Bot reply is too large.");
  const documents = grokDocuments(textValue.replace(/^\uFEFF/, ""));
  if (!documents.length)
    throw new BundleError(
      "unrecognized",
      "No Turno agent export was found in the reply.",
    );
  const refused = documents.flatMap((document) => credentialKeys(document));
  if (refused.length)
    throw new BundleError(
      "secret_like",
      "The reply carries credential-looking keys and was not read.",
    );
  const agentsChat = documents.find(
    (document) => document.format === "agenteschat.bundle",
  );
  if (agentsChat) return readAgenteschat(agentsChat);
  const openbot = documents.find((document) =>
    text(document.format).startsWith("openbot-"),
  );
  if (openbot)
    return readOpenBotManifest(
      new Map([
        [
          "openbot-import.json",
          new TextEncoder().encode(JSON.stringify(openbot)),
        ],
      ]),
    );
  const own = documents.find((document) => document.format === BUNDLE_FORMAT);
  if (own) {
    const bundle = readTurnoBundle(own);
    bundle.source = { app: "grok-bot", ref: "grok-bot", name: "Grok Bot" };
    for (const agent of bundle.agents) {
      const old = agent.id;
      agent.id = `agent_grok_${agent.key}`;
      for (const channel of bundle.channels)
        channel.agentKeys = channel.agentKeys.map((key) =>
          key === old ? agent.id : key,
        );
    }
    return bundle;
  }
  const bots = mergeGrokBots(
    documents
      .flatMap((document) =>
        Array.isArray(document.bots)
          ? document.bots.filter(isRecord)
          : [document],
      )
      .map(readGrokBot)
      .filter((bot) => bot.name),
  );
  if (!bots.length)
    throw new BundleError("unrecognized", "The reply has no agents.");
  const bundle = emptyBundle({
    app: "grok-bot",
    ref: "grok-bot",
    name: "Grok Bot",
  });
  bundle.readers.push(
    {
      component: "Grok Bot reply reader",
      license: "Apache-2.0 (adapted from OpenMausBot)",
      origin:
        "https://github.com/milind-soni/OpenMausBot/blob/main/shared/grok-import.ts",
    },
    {
      component: "ZIP reader",
      license: "Apache-2.0 (adapted from Tucano)",
      origin: "https://github.com/eduwxyz/tucano/blob/main/src/core/zip.ts",
    },
  );
  const used = new Set<string>();
  for (const bot of bots) {
    let key = slug(bot.name) || "agent";
    while (used.has(key)) key = `${key}-2`;
    used.add(key);
    const skills = bot.skills
      .filter((skill) => skill.name)
      .map((skill) => ({
        key: `${key}:${slug(skill.name) || "skill"}`,
        slug: slug(skill.name) || "skill",
        title: clip(skill.name, MAX_TITLE),
        summary: clip(
          skill.description || "Importada do Grok Bot.",
          MAX_SUMMARY,
        ),
        instructions: skill.instructions,
      }));
    const routines = bot.routines.flatMap((routine, index) => {
      if (
        !routine.cron ||
        !/^\s*\S+\s+\S+\s+\S+\s+\S+\s+\S+\s*$/.test(routine.cron)
      ) {
        bundle.leftOut.push({
          kind: "routine",
          label: routine.name || `routine-${index + 1}`,
          reason:
            routine.details ||
            routine.when ||
            "A rotina não tem um cron de cinco campos.",
          code: routine.cron ? "schedule_unsupported" : "schedule_paused",
        });
        return [];
      }
      return [
        {
          key: `${key}:${slug(routine.name) || `routine-${index + 1}`}`,
          name: clip(routine.name || `Rotina ${index + 1}`, MAX_TITLE),
          instruction: routine.instruction,
          cron: routine.cron.trim(),
          timezone: routine.timeZone || "UTC",
          enabled: !routine.paused,
        },
      ];
    });
    const memories = [
      ...bot.memories.map((content, index) => ({
        key: `${key}:memory-${index + 1}`,
        content,
        createdAt: null,
      })),
      ...bot.userFacts.map((content, index) => ({
        key: `${key}:user-fact-${index + 1}`,
        content,
        createdAt: null,
      })),
    ];
    bundle.agents.push({
      key,
      id: `agent_grok_${key}`,
      name: clip(bot.name, MAX_NAME),
      title: clip(bot.title || "Importado do Grok Bot", MAX_TITLE),
      roleDescription: clip(bot.description || bot.title, MAX_DESCRIPTION),
      instructions: bot.instructions,
      model: null,
      effort: null,
      skills,
      routines,
      memories,
    });
    for (const app of bot.apps)
      if (!bundle.connections.includes(app)) bundle.connections.push(app);
  }
  return bundle;
}

// ── OpenBot transfer/import (shape from Codync, Apache-2.0) ───────────────────

function skillFromMarkdown(slugValue: string, markdown: string) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(markdown);
  let fields: Record<string, unknown> = {};
  let body = markdown.trim();
  if (match) {
    try {
      fields = record(parseYaml(match[1] ?? ""));
      body = markdown.slice(match[0].length).trim();
    } catch {
      // Keep the whole file as instructions.
    }
  }
  return {
    key: `${slugValue}`,
    slug: slugValue,
    title: clip(first(fields.name) || slugValue, MAX_TITLE),
    summary: clip(
      first(fields.description) || `Importada do ${productName()}.`,
      MAX_SUMMARY,
    ),
    instructions: body,
  };
}

function cronOf(schedule: unknown): string | null {
  const value = record(schedule);
  if (text(value.cron)) return text(value.cron).trim();
  const kind = text(value.kind) || text(value.type);
  const time = /^(\d{1,2}):(\d{2})$/.exec(text(value.time));
  if (!time) return null;
  const hour = Number(time[1]);
  const minute = Number(time[2]);
  if (hour > 23 || minute > 59) return null;
  if (kind === "daily") return `${minute} ${hour} * * *`;
  if (kind === "weekdays") return `${minute} ${hour} * * 1-5`;
  if (kind === "weekly") {
    const days = [
      "sunday",
      "monday",
      "tuesday",
      "wednesday",
      "thursday",
      "friday",
      "saturday",
    ];
    const weekday =
      typeof value.weekday === "number" &&
      value.weekday >= 0 &&
      value.weekday <= 6
        ? value.weekday
        : days.indexOf(text(value.weekday).toLowerCase());
    if (weekday >= 0) return `${minute} ${hour} * * ${weekday}`;
  }
  if (kind === "monthly") {
    const day = Number(value.day ?? value.dayOfMonth);
    if (day >= 1 && day <= 31) return `${minute} ${hour} ${day} * *`;
  }
  return null;
}

/** `openbot-transfer.json` or `openbot-import.json`, from a ZIP or a bare JSON file. */
export function readOpenBotManifest(
  files: Map<string, Uint8Array>,
  bundleName = productName(),
): ImportBundle {
  const manifestName = [...files.keys()].find((name) =>
    /(?:^|\/)(openbot-transfer|openbot-import)\.json$/i.test(name),
  );
  if (!manifestName)
    throw new BundleError(
      "unrecognized",
      "No openbot-transfer.json or openbot-import.json was found.",
    );
  let document: Record<string, unknown>;
  try {
    document = record(
      JSON.parse(new TextDecoder().decode(files.get(manifestName))),
    );
  } catch {
    throw new BundleError(
      "invalid",
      `The ${productName()} manifest is not valid JSON.`,
    );
  }
  const format = text(document.format);
  if (
    format !== "openbot-instance-transfer" &&
    format !== "openbot-agent-import"
  )
    throw new BundleError(
      "unrecognized",
      `The ${productName()} manifest has an unknown format.`,
    );
  if (document.version !== 1)
    throw new BundleError(
      "newer_version",
      `This ${productName()} manifest is newer than this importer.`,
    );
  const source = record(document.source);
  const app =
    text(source.app) ||
    (format === "openbot-instance-transfer" ? "openbot" : "openbot");
  const bundle = emptyBundle({
    app,
    ref: app === "grok-bot" ? "grok-bot" : "openbot",
    name: bundleName,
  });
  bundle.readers.push(
    {
      component: "OpenBot transfer/import reader",
      license: "Apache-2.0 (format from Codync)",
      origin:
        "https://github.com/leepokai/Codync/blob/main/host/src/import/manifest.rs",
    },
    {
      component: "ZIP reader",
      license: "Apache-2.0 (adapted from Tucano)",
      origin: "https://github.com/eduwxyz/tucano/blob/main/src/core/zip.ts",
    },
  );
  const used = new Set<string>();
  for (const raw of list(document.agents)) {
    const agent = record(raw);
    const key = text(agent.key);
    if (!/^[a-z0-9](?:[a-z0-9_-]*[a-z0-9])?$/.test(key)) {
      bundle.leftOut.push({
        kind: "agent",
        label: text(agent.name) || key,
        reason: "O id do agente no arquivo não é um id válido.",
        code: "invalid_id",
      });
      continue;
    }
    if (used.has(key)) continue;
    used.add(key);
    const skills: BundleSkill[] = [];
    for (const value of list(agent.skills)) {
      if (typeof value === "string") {
        const folder = value.replace(/\/+$/, "");
        const file = files.get(`${folder}/SKILL.md`);
        if (file)
          skills.push(
            skillFromMarkdown(basename(folder), new TextDecoder().decode(file)),
          );
        else
          bundle.leftOut.push({
            kind: "skill",
            label: basename(folder),
            reason: "O arquivo SKILL.md não veio no pacote.",
            code: "missing_file",
          });
        continue;
      }
      const skill = record(value);
      const name = first(skill.name, skill.title);
      if (!name) continue;
      skills.push({
        key: `${key}:${slug(name)}`,
        slug: slug(name),
        title: clip(name, MAX_TITLE),
        summary: clip(
          first(skill.description, skill.summary) ||
            `Importada do ${productName()}.`,
          MAX_SUMMARY,
        ),
        instructions: first(skill.instructions, skill.body, skill.content),
      });
    }
    const routines: BundleRoutine[] = [];
    for (const value of [
      ...list(agent.routines),
      ...list(agent.oneTimeRoutines),
    ]) {
      const routine = record(value);
      const cron = cronOf(routine.schedule ?? routine.trigger ?? routine);
      const name = first(routine.name, routine.title) || "Rotina";
      if (!cron) {
        bundle.leftOut.push({
          kind: "routine",
          label: name,
          reason:
            text(routine.when) || "A agenda não é um cron de cinco campos.",
          code: "schedule_unsupported",
        });
        continue;
      }
      routines.push({
        key: `${key}:${slug(name)}`,
        name: clip(name, MAX_TITLE),
        instruction: first(routine.instruction, routine.prompt),
        cron,
        timezone: first(routine.timezone, routine.timeZone) || "UTC",
        enabled: routine.active !== false && routine.paused !== true,
      });
    }
    const memories = list(agent.memories).flatMap((value, index) => {
      const memory = record(value);
      const content =
        typeof value === "string" ? value : first(memory.text, memory.content);
      if (!content) return [];
      /*
       * THE SOURCE ID IS THE STABLE KEY (#563). An OpenBot package can carry the memory's own id,
       * and the old import wrote `openbot:<id>` as the destination's external id. Keeping that id
       * means a re-import finds the row instead of making a second one. Packages that carry no id
       * fall back to the position key; the planner then matches the old row by content.
       */
      const raw = first(
        memory.id,
        memory.externalId,
        memory.external_id,
        memory.sourceId,
      );
      const prefix = `${bundle.source.app}:`;
      const sourceId = raw.startsWith(prefix) ? raw.slice(prefix.length) : raw;
      return [
        {
          key: sourceId || `${key}:memory-${index + 1}`,
          ...(sourceId ? { sourceId } : {}),
          content,
          createdAt: text(memory.created_at) || null,
        },
      ];
    });
    const modelValue =
      format === "openbot-instance-transfer"
        ? [first(agent.provider), first(agent.model)].filter(Boolean).join("/")
        : first(agent.model) || null;
    const provider = modelValue?.split("/")[0]?.trim().toLowerCase();
    if (
      provider &&
      !bundle.accounts.some((account) => account.provider === provider)
    )
      bundle.accounts.push({
        provider,
        label:
          {
            anthropic: "Claude",
            "claude-code": "Claude Code",
            openai: "OpenAI",
            "openai-codex": "ChatGPT / OpenAI",
            "opencode-go": "OpenCode Go",
          }[provider] ?? provider,
      });
    const backupModels = [
      ...list(agent.backupModels),
      ...list(agent.backup_models),
    ].flatMap((value) => {
      if (typeof value === "string") return [value];
      const entry = record(value);
      const model = first(entry.model);
      const provider = first(entry.provider);
      if (!model) return [];
      return [
        provider && !model.includes("/") ? `${provider}/${model}` : model,
      ];
    });
    bundle.agents.push({
      key,
      id: /^[A-Za-z0-9_-]{1,200}$/.test(key) ? key : `agent_${key}`,
      name: clip(first(agent.name) || key, MAX_NAME),
      title: clip(
        first(agent.title) || `Importado do ${productName()}`,
        MAX_TITLE,
      ),
      roleDescription: clip(
        first(agent.description, agent.title),
        MAX_DESCRIPTION,
      ),
      instructions: first(agent.instructions, agent.description),
      model: modelValue,
      effort: first(agent.reasoningEffort, agent.reasoning_effort) || null,
      backupModels,
      skills,
      routines,
      memories,
    });
  }
  for (const raw of list(document.channels)) {
    const channel = record(raw);
    const members = list(channel.members)
      .map(text)
      .filter((member) => used.has(member));
    if (!text(channel.key) || members.length === 0 || channel.archived === true)
      continue;
    bundle.channels.push({
      key: text(channel.key),
      name: clip(first(channel.name) || "Conversa importada", MAX_TITLE),
      title: clip(first(channel.title) || first(channel.name), MAX_TITLE),
      agentKeys: members,
      messages: [],
    });
    bundle.leftOut.push({
      kind: "conversation",
      label: first(channel.name) || text(channel.key),
      reason: `O arquivo de transferência do ${productName()} não leva as mensagens; a conversa é criada vazia.`,
      code: "history_absent",
    });
  }
  for (const value of list(document.sharedSkills)) {
    const skill = record(value);
    bundle.leftOut.push({
      kind: "skill",
      label: first(skill.slug, skill.path) || "skill compartilhada",
      reason:
        "Skill compartilhada do servidor; não é de um agente e fica para depois.",
      code: "shared_skill",
    });
  }
  return bundle;
}

/** Reads a `.zip` or a bare JSON manifest into a bundle. */
export function readOpenBotFile(path: string): ImportBundle {
  if (path.toLowerCase().endsWith(".zip")) {
    const archive = readZipFile(path);
    const files = new Map<string, Uint8Array>();
    for (const name of archive.entries.keys()) {
      if (!safeArchivePath(name)) continue;
      const bytes = archive.read(name);
      if (bytes) files.set(name, bytes);
    }
    return readOpenBotManifest(files);
  }
  const bytes = readFileSync(path);
  return readOpenBotManifest(
    new Map([
      ["openbot-transfer.json", bytes],
      ["openbot-import.json", bytes],
    ]),
  );
}

/** The bundle agentes.chat exports and another product writes; read from its documented schema. */
export function readAgenteschat(value: unknown): ImportBundle {
  const document = record(value);
  if (document.format !== "agenteschat.bundle")
    throw new BundleError(
      "unrecognized",
      "This is not an agentes.chat package.",
    );
  const source = record(document.source);
  const bundle = emptyBundle({
    app: "agentes-chat",
    ref: first(source.ref) || "agenteschat",
    name: first(source.name) || "agentes.chat",
  });
  bundle.readers.push({
    component: "agentes.chat bundle reader",
    license: "AGPL-3.0-only format; implementation ours",
    origin:
      "https://github.com/agentes-chat/agentes-chat/blob/main/docs/adr/0055-imports-and-export.md",
  });
  const skillByKey = new Map<string, BundleSkill>();
  for (const raw of list(document.skills)) {
    const skill = record(raw);
    const key = first(skill.key);
    const markdown = first(skill.markdown);
    if (!key || !markdown) continue;
    const parsed = skillFromMarkdown(slug(key) || "skill", markdown);
    skillByKey.set(key, {
      key,
      slug: parsed.slug,
      title: parsed.title,
      summary: parsed.summary,
      instructions: parsed.instructions,
    });
  }
  const agentByKey = new Map<string, BundleAgent>();
  for (const raw of list(document.agents)) {
    const agent = record(raw);
    const key = first(agent.key);
    if (!key) continue;
    const skills = list(agent.skills).flatMap((skillKey) => {
      const skill = skillByKey.get(text(skillKey));
      return skill ? [skill] : [];
    });
    const built: BundleAgent = {
      key,
      id: first(agent.key),
      name: clip(first(agent.name) || key, MAX_NAME),
      title: clip(first(agent.title) || "Importado do agentes.chat", MAX_TITLE),
      roleDescription: clip(
        first(agent.role, agent.description),
        MAX_DESCRIPTION,
      ),
      instructions: first(agent.instructions),
      model: first(agent.model) || null,
      effort: null,
      skills,
      routines: [],
      memories: [],
    };
    agentByKey.set(key, built);
    bundle.agents.push(built);
  }
  for (const raw of list(document.routines)) {
    const routine = record(raw);
    const agent = agentByKey.get(first(routine.agent));
    if (!agent) continue;
    const trigger = record(routine.trigger);
    const cron = first(trigger.cron);
    if (!cron) {
      bundle.leftOut.push({
        kind: "routine",
        label: first(routine.name) || "Rotina",
        reason: "A rotina do agentes.chat não tem cron; fica para recriar.",
        code: "schedule_unsupported",
      });
      continue;
    }
    agent.routines.push({
      key: first(routine.key) || slug(first(routine.name)) || "routine",
      name: clip(first(routine.name) || "Rotina", MAX_TITLE),
      instruction: first(routine.prompt, routine.instruction),
      cron,
      timezone: first(trigger.timezone) || "UTC",
      enabled: routine.active !== false,
    });
  }
  for (const raw of list(document.notes)) {
    const note = record(raw);
    const agent = agentByKey.get(first(note.agent));
    const content = first(note.content);
    if (!agent || !content) {
      if (content)
        bundle.leftOut.push({
          kind: "memory",
          label: content.slice(0, 60),
          reason: "Nota sem agente; fica para revisão.",
          code: "unscoped_memory",
        });
      continue;
    }
    agent.memories.push({
      key: first(note.key) || `note-${agent.memories.length + 1}`,
      content,
      createdAt: null,
    });
  }
  for (const raw of list(document.channels)) {
    const channel = record(raw);
    const key = first(channel.key);
    if (!key) continue;
    const members = list(channel.agents)
      .map((member) =>
        typeof member === "string" ? member : first(record(member).key),
      )
      .filter((member) => agentByKey.has(member));
    bundle.channels.push({
      key,
      name: clip(first(channel.name) || "Conversa importada", MAX_TITLE),
      title: clip(first(channel.name) || "Conversa importada", MAX_TITLE),
      agentKeys: members,
      messages: [],
    });
  }
  for (const raw of list(document.leftOut)) {
    const item = record(raw);
    bundle.leftOut.push({
      kind: (text(item.kind) as BundleLeftOut["kind"]) || "file",
      label: first(item.label),
      reason: first(item.reason) || "Ficou de fora.",
      code: first(item.code) || "left_out",
    });
  }
  return bundle;
}

/** Our own export, read back. */
export function readTurnoBundle(value: unknown): ImportBundle {
  const document = record(value);
  if (document.format !== BUNDLE_FORMAT)
    throw new BundleError("unrecognized", "This is not a Turno package.");
  if (document.version !== BUNDLE_VERSION)
    throw new BundleError(
      "newer_version",
      "This Turno package is newer than this importer.",
    );
  const source = record(document.source);
  const bundle = emptyBundle({
    app: text(source.app) || "turno",
    ref: text(source.ref) || "turno",
    name: text(source.name) || "Turno",
  });
  bundle.readers.push({
    component: "Turno bundle reader",
    license: "AGPL-3.0-only (this repository)",
    origin: "own",
  });
  for (const raw of list(document.agents)) {
    const agent = record(raw);
    const key = first(agent.key, agent.id);
    if (!key) continue;
    const skills = list(agent.skills).flatMap((value) => {
      const skill = record(value);
      const slugValue = first(skill.slug, skill.key);
      if (!slugValue) return [];
      return [
        {
          key: `${key}:${slugValue}`,
          slug: slugValue,
          title: clip(first(skill.title, skill.name) || slugValue, MAX_TITLE),
          summary: clip(first(skill.summary, skill.description), MAX_SUMMARY),
          instructions: first(skill.instructions),
        },
      ];
    });
    const routines = list(agent.routines).flatMap((value) => {
      const routine = record(value);
      const cron = first(routine.cron);
      if (!cron) return [];
      return [
        {
          key: `${key}:${first(routine.key) || slug(first(routine.name))}`,
          name: clip(first(routine.name) || "Rotina", MAX_TITLE),
          instruction: first(routine.instruction),
          cron,
          timezone: first(routine.timezone) || "UTC",
          enabled: routine.enabled !== false,
        },
      ];
    });
    const memories = list(agent.memories).flatMap((value, index) => {
      const memory = record(value);
      const content = first(memory.content, memory.text);
      if (!content) return [];
      return [
        {
          key: `${key}:${first(memory.key) || `memory-${index + 1}`}`,
          content,
          createdAt: text(memory.createdAt) || null,
        },
      ];
    });
    bundle.agents.push({
      key,
      id: first(agent.id) || key,
      name: clip(first(agent.name) || key, MAX_NAME),
      title: clip(first(agent.title) || "Importado do Turno", MAX_TITLE),
      roleDescription: clip(
        first(agent.roleDescription, agent.description),
        MAX_DESCRIPTION,
      ),
      instructions: first(agent.instructions),
      model: first(agent.model) || null,
      effort: first(agent.effort) || null,
      backupModels: list(agent.backupModels).map(text).filter(Boolean),
      skills,
      routines,
      memories,
    });
  }
  for (const raw of list(document.skills)) {
    const skill = record(raw);
    const slugValue = first(skill.slug, skill.key);
    if (!slugValue) continue;
    bundle.skills.push({
      key: first(skill.key) || slugValue,
      slug: slugValue,
      title: clip(first(skill.title, skill.name) || slugValue, MAX_TITLE),
      summary: clip(first(skill.summary, skill.description), MAX_SUMMARY),
      instructions: first(skill.instructions),
    });
  }
  for (const raw of list(document.channels)) {
    const channel = record(raw);
    const key = first(channel.key);
    if (!key) continue;
    bundle.channels.push({
      key,
      name: clip(first(channel.name) || "Conversa importada", MAX_TITLE),
      title: clip(first(channel.title) || first(channel.name), MAX_TITLE),
      agentKeys: list(channel.agentKeys).map(text).filter(Boolean),
      messages: list(channel.messages).flatMap((value) => {
        const message = record(value);
        const role = text(message.role);
        if (role !== "user" && role !== "assistant") return [];
        return [
          {
            id: first(message.id) || stableId("m", key, first(message.content)),
            role,
            content: text(message.content),
            createdAt: text(message.createdAt) || null,
          },
        ];
      }),
    });
  }
  for (const raw of list(document.leftOut)) {
    const item = record(raw);
    bundle.leftOut.push({
      kind: (text(item.kind) as BundleLeftOut["kind"]) || "file",
      label: first(item.label),
      reason: first(item.reason) || "Ficou de fora.",
      code: first(item.code) || "left_out",
    });
  }
  for (const raw of list(document.accounts)) {
    const account = record(raw);
    const provider = text(account.provider).trim();
    if (!provider) continue;
    if (!bundle.accounts.some((entry) => entry.provider === provider))
      bundle.accounts.push({
        provider,
        label: first(account.label) || provider,
      });
  }
  for (const value of list(document.connections))
    if (typeof value === "string" && !bundle.connections.includes(value))
      bundle.connections.push(value);
  return bundle;
}
