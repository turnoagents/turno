import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "yaml";

/**
 * A ready-made agent a person can install in one click ("Agentes prontos" in Explorar agentes).
 *
 * Read from `agent-templates.yaml` beside the tenant package. Templates are not coworkers: they are
 * never created at startup (that is `agents.yaml`'s job), only when someone installs one.
 */
/** A skill a ready-made agent carries, written as the person's own copy when they install it. */
export interface AgentTemplateSkill {
  title: string;
  summary: string;
  instructions: string;
}

export interface AgentTemplate {
  id: string;
  name: string;
  title: string;
  roleDescription: string;
  avatarSeed: string;
  systemPrompt: string;
  /**
   * What the person may edit after install: the body appended after the base prompt.
   *
   * Separate from `systemPrompt` on purpose. A template's prompt is the role it runs on and is
   * fixed; this is the text the Bot's "Instructions" row shows and edits, which is where a
   * ready-made agent's playbook belongs if somebody may tailor it.
   */
  instructions?: string;
  /**
   * The skill the install writes as the person's own and gives to the new Bot.
   *
   * Absent on templates that are only a prompt. Present, the install refuses before creating
   * anything when the deployment cannot store skills: an agent promised with its skill and
   * installed without it is a half-install.
   */
  skill?: AgentTemplateSkill;
  /** Connector keys from the catalogue this agent uses. Checked on install, never assumed. */
  apps: readonly string[];
  /** Suggested routine, shown as text. Not scheduled until the person creates one. */
  routine: string;
  /**
   * The tab of "Agentes prontos" the card sits under (`sales`, `support`, `engineering`,
   * `marketing`, `ops`, `people`, `research`). A key, not a label: the screen words it. Absent, the
   * card is listed under "Outros", so a package written before this field still shows its agents.
   */
  area?: string;
  /**
   * What the card's "Prévia" shows: a few steps of an example run, each with the app it happens in
   * (absent for the agent's own thinking). Written by us, shown as an example; never a recording.
   */
  sample?: readonly AgentTemplateSampleStep[];
  /** The version and the day of the last change, shown on the detail page. Absent, not shown. */
  version?: number;
  updated?: string;
  /** Who made it. Absent, the screen says "Turno". */
  creator?: string;
  /**
   * The same card written for another language (`en:` in the file). Absent, every language gets the
   * text above. Read it through `localizeTemplate`, never directly: the screen and the install
   * share that one rule, so what the card promised in English is what the installed agent says.
   */
  localized?: { en?: AgentTemplateTranslation };
}

/** What a translation replaces. Everything else (apps, area, avatar, version) is language-free. */
export interface AgentTemplateTranslation {
  name: string;
  title: string;
  roleDescription: string;
  systemPrompt: string;
  routine: string;
  instructions?: string;
  skill?: AgentTemplateSkill;
  sample?: readonly AgentTemplateSampleStep[];
}

/** The languages a card is written in: the deployment's own, and English. */
export type AgentTemplateLocale = "pt-BR" | "en";

/** `?locale=` or `i18n.language` to the two we write: anything English is `en`, the rest `pt-BR`. */
export function normalizeTemplateLocale(raw: unknown): AgentTemplateLocale {
  return typeof raw === "string" && /^en(\b|[-_])/i.test(raw.trim())
    ? "en"
    : "pt-BR";
}

/**
 * The template as it reads in one language: the `en:` block over the base, or the base itself when
 * the language is Portuguese or the template has no translation.
 */
export function localizeTemplate(
  template: AgentTemplate,
  locale: AgentTemplateLocale,
): AgentTemplate {
  const translation = locale === "en" ? template.localized?.en : undefined;
  if (!translation) return template;
  const { localized: _unused, ...base } = template;
  return {
    ...base,
    name: translation.name,
    title: translation.title,
    roleDescription: translation.roleDescription,
    systemPrompt: translation.systemPrompt,
    routine: translation.routine,
    ...(translation.instructions === undefined
      ? {}
      : { instructions: translation.instructions }),
    ...(translation.skill === undefined ? {} : { skill: translation.skill }),
    ...(translation.sample === undefined ? {} : { sample: translation.sample }),
  };
}

/** One line of a template's example run. */
export interface AgentTemplateSampleStep {
  /** A key from this template's `apps`, or absent for a step the agent does by itself. */
  app?: string;
  text: string;
}

/** The areas the screen words and orders; any other key still works and lands under "Outros". */
export const AGENT_TEMPLATE_AREAS = [
  "sales",
  "support",
  "engineering",
  "marketing",
  "ops",
  "people",
  "research",
] as const;

const MAX_SAMPLE_STEPS = 5;

export const AGENT_TEMPLATES_FILE = "agent-templates.yaml";

/**
 * Reads the templates. A missing file is an empty list, so a deployment without the file shows no
 * ready-made agents rather than failing. A malformed entry throws: a half-read template would be
 * installed with missing instructions.
 */
export async function loadAgentTemplates(
  directory: string,
): Promise<AgentTemplate[]> {
  let contents: string;
  try {
    contents = await readFile(join(directory, AGENT_TEMPLATES_FILE), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const document = parse(contents) as { templates?: unknown } | null;
  const list = document?.templates;
  if (!Array.isArray(list)) {
    throw new Error(`${AGENT_TEMPLATES_FILE}: "templates" must be a list`);
  }
  const seen = new Set<string>();
  return list.map((raw, index) => {
    const entry = (raw ?? {}) as Record<string, unknown>;
    const field = (key: string): string => {
      const value = entry[key];
      if (typeof value !== "string" || value.trim() === "") {
        throw new Error(
          `${AGENT_TEMPLATES_FILE}: template ${index + 1} needs a non-empty "${key}"`,
        );
      }
      return value;
    };
    const id = field("id");
    if (seen.has(id)) {
      throw new Error(
        `${AGENT_TEMPLATES_FILE}: template "${id}" is declared twice`,
      );
    }
    seen.add(id);
    const apps = entry.apps ?? [];
    if (!Array.isArray(apps) || apps.some((app) => typeof app !== "string")) {
      throw new Error(
        `${AGENT_TEMPLATES_FILE}: "${id}" apps must be a list of keys`,
      );
    }
    const optional = (key: string): string | undefined => {
      const value = entry[key];
      if (value === undefined || value === null) return undefined;
      if (typeof value !== "string" || value.trim() === "") {
        throw new Error(
          `${AGENT_TEMPLATES_FILE}: "${id}" ${key} must be a non-empty string when present`,
        );
      }
      return value;
    };
    const skill = ((): AgentTemplateSkill | undefined => {
      const raw = entry.skill;
      if (raw === undefined || raw === null) return undefined;
      if (typeof raw !== "object" || Array.isArray(raw)) {
        throw new Error(
          `${AGENT_TEMPLATES_FILE}: "${id}" skill must be an object`,
        );
      }
      const values = raw as Record<string, unknown>;
      const skillField = (key: string): string => {
        const value = values[key];
        if (typeof value !== "string" || value.trim() === "") {
          throw new Error(
            `${AGENT_TEMPLATES_FILE}: "${id}" skill needs a non-empty "${key}"`,
          );
        }
        return value;
      };
      return {
        title: skillField("title"),
        summary: skillField("summary"),
        instructions: skillField("instructions"),
      };
    })();
    const instructions = optional("instructions");
    const area = optional("area");
    if (area !== undefined && !/^[a-z][a-z-]*$/.test(area)) {
      throw new Error(
        `${AGENT_TEMPLATES_FILE}: "${id}" area must be a lowercase key like "sales"`,
      );
    }
    const creator = optional("creator");
    const updated = optional("updated");
    if (updated !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(updated)) {
      throw new Error(
        `${AGENT_TEMPLATES_FILE}: "${id}" updated must be a day like 2026-11-17`,
      );
    }
    const version = entry.version;
    if (
      version !== undefined &&
      version !== null &&
      (typeof version !== "number" || !Number.isInteger(version) || version < 1)
    ) {
      throw new Error(
        `${AGENT_TEMPLATES_FILE}: "${id}" version must be a whole number from 1`,
      );
    }
    const sample = ((): AgentTemplateSampleStep[] | undefined => {
      const raw = entry.sample;
      if (raw === undefined || raw === null) return undefined;
      if (
        !Array.isArray(raw) ||
        raw.length === 0 ||
        raw.length > MAX_SAMPLE_STEPS
      ) {
        throw new Error(
          `${AGENT_TEMPLATES_FILE}: "${id}" sample must be a list of 1 to ${MAX_SAMPLE_STEPS} steps`,
        );
      }
      return raw.map((step, position) => {
        const values = (step ?? {}) as Record<string, unknown>;
        const text = values.text;
        if (typeof text !== "string" || text.trim() === "") {
          throw new Error(
            `${AGENT_TEMPLATES_FILE}: "${id}" sample step ${position + 1} needs a non-empty "text"`,
          );
        }
        const app = values.app;
        if (app !== undefined && app !== null) {
          if (typeof app !== "string" || !(apps as string[]).includes(app)) {
            throw new Error(
              `${AGENT_TEMPLATES_FILE}: "${id}" sample step ${position + 1} names an app that is not in "apps"`,
            );
          }
        }
        return {
          ...(typeof app === "string" ? { app } : {}),
          text,
        };
      });
    })();
    const localized = ((): AgentTemplate["localized"] => {
      const raw = entry.en;
      if (raw === undefined || raw === null) return undefined;
      if (typeof raw !== "object" || Array.isArray(raw)) {
        throw new Error(
          `${AGENT_TEMPLATES_FILE}: "${id}" en must be an object`,
        );
      }
      const values = raw as Record<string, unknown>;
      const text = (key: string, source: Record<string, unknown> = values) => {
        const value = source[key];
        if (typeof value !== "string" || value.trim() === "") {
          throw new Error(
            `${AGENT_TEMPLATES_FILE}: "${id}" en needs a non-empty "${key}"`,
          );
        }
        return value;
      };
      // A template that carries instructions, a skill or an example run must carry them in English
      // too: a card that is English on top and Portuguese underneath is the defect this block fixes.
      let translatedInstructions: string | undefined;
      if (instructions !== undefined) {
        translatedInstructions = text("instructions");
      } else if (values.instructions !== undefined) {
        throw new Error(
          `${AGENT_TEMPLATES_FILE}: "${id}" en has instructions the template does not`,
        );
      }
      let translatedSkill: AgentTemplateSkill | undefined;
      if (skill !== undefined) {
        const rawSkill = values.skill;
        if (
          typeof rawSkill !== "object" ||
          rawSkill === null ||
          Array.isArray(rawSkill)
        ) {
          throw new Error(
            `${AGENT_TEMPLATES_FILE}: "${id}" en needs a "skill" like the template's`,
          );
        }
        const skillValues = rawSkill as Record<string, unknown>;
        translatedSkill = {
          title: text("title", skillValues),
          summary: text("summary", skillValues),
          instructions: text("instructions", skillValues),
        };
      } else if (values.skill !== undefined) {
        throw new Error(
          `${AGENT_TEMPLATES_FILE}: "${id}" en has a skill the template does not`,
        );
      }
      let translatedSample: AgentTemplateSampleStep[] | undefined;
      if (sample !== undefined) {
        const rawSample = values.sample;
        if (!Array.isArray(rawSample) || rawSample.length !== sample.length) {
          throw new Error(
            `${AGENT_TEMPLATES_FILE}: "${id}" en sample must have the same ${sample.length} steps as the template`,
          );
        }
        translatedSample = rawSample.map((step, position) => {
          const stepValues = (step ?? {}) as Record<string, unknown>;
          const stepText = stepValues.text;
          if (typeof stepText !== "string" || stepText.trim() === "") {
            throw new Error(
              `${AGENT_TEMPLATES_FILE}: "${id}" en sample step ${position + 1} needs a non-empty "text"`,
            );
          }
          const app = sample[position]?.app;
          const translatedApp = stepValues.app;
          // The app may be left out (it is inherited) but never changed: only the words are translated.
          if (translatedApp !== undefined && translatedApp !== app) {
            throw new Error(
              `${AGENT_TEMPLATES_FILE}: "${id}" en sample step ${position + 1} must use the same app as the template`,
            );
          }
          return { ...(app === undefined ? {} : { app }), text: stepText };
        });
      } else if (values.sample !== undefined) {
        throw new Error(
          `${AGENT_TEMPLATES_FILE}: "${id}" en has a sample the template does not`,
        );
      }
      return {
        en: {
          name: text("name"),
          title: text("title"),
          roleDescription: text("role_description"),
          systemPrompt: text("system_prompt"),
          routine: text("routine"),
          ...(translatedInstructions === undefined
            ? {}
            : { instructions: translatedInstructions }),
          ...(translatedSkill === undefined ? {} : { skill: translatedSkill }),
          ...(translatedSample === undefined
            ? {}
            : { sample: translatedSample }),
        },
      };
    })();
    return {
      id,
      name: field("name"),
      title: field("title"),
      roleDescription: field("role_description"),
      avatarSeed: field("avatar_seed"),
      systemPrompt: field("system_prompt"),
      ...(instructions === undefined ? {} : { instructions }),
      ...(skill === undefined ? {} : { skill }),
      apps: apps as string[],
      routine: field("routine"),
      ...(area === undefined ? {} : { area }),
      ...(sample === undefined ? {} : { sample }),
      ...(typeof version === "number" ? { version } : {}),
      ...(updated === undefined ? {} : { updated }),
      ...(creator === undefined ? {} : { creator }),
      ...(localized === undefined ? {} : { localized }),
    };
  });
}

/**
 * The name an install or duplicate gets. The first copy keeps the template's name; each later one
 * takes the next free number: "Financeiro", then "Financeiro 2", "Financeiro 3". Installing never
 * overwrites a coworker a person already has.
 *
 * When duplicating a name that already ends with a number (e.g. `"Financeiro 2"`), the trailing
 * number is stripped only when the base name (`"Financeiro"`) already exists among the person's
 * agents, yielding `"Financeiro 3"` instead of `"Financeiro 2 2"`. When the base name does not
 * exist (e.g. `"Plano 2024"` without `"Plano"`), the number is treated as part of the name and
 * duplicating produces `"Plano 2024 2"` (#39).
 */
export function installName(name: string, taken: Iterable<string>): string {
  const names = new Set(taken);
  if (!names.has(name)) return name;
  let base = name;
  const match = /^(.*)\s+(\d+)$/.exec(name);
  if (match) {
    const candidateBase = match[1]?.trimEnd();
    if (candidateBase && names.has(candidateBase)) {
      base = candidateBase;
    }
  }
  for (let number = 2; ; number += 1) {
    const candidate = `${base} ${number}`;
    if (!names.has(candidate)) return candidate;
  }
}
