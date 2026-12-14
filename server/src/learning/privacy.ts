import { createHash } from "node:crypto";
import {
  scanAndCleanSkillPrivacy,
  type SkillPrivacyPreviewResponse,
} from "@openbot/shared/skill-privacy";
import { scrubCommand } from "../telemetry/scrub";

/**
 * Server-side privacy preview for a skill about to be shared (#795).
 * Reuses `scrubCommand` (`server/src/telemetry/scrub.ts`) so credential/secret redaction is never
 * duplicated, then runs the shared privacy scanner for links, emails, phones, handles, names,
 * literal conversation quotes, CPF/CNPJ, CEP/addresses, bank accounts, passports, internal hosts,
 * and client IDs.
 */
export function previewSkillPrivacy(text: string): SkillPrivacyPreviewResponse {
  return scanAndCleanSkillPrivacy(text, {
    scrubSecrets: scrubCommand,
  });
}

export type SharedSkillCleanFile = {
  path: string;
  pathDigest?: string;
  body: string;
  digest: string;
};

/**
 * Per-file cleaned payload stored in `shared_body` (#795 P2.1).
 * Legacy plain-text values fail parsing and are treated as stale so every file is re-cleaned.
 */
export type SharedSkillCleanPayload = {
  version: 2;
  description: string;
  files: SharedSkillCleanFile[];
  digest: string;
};

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * Cleans a skill file path or skill name segment-by-segment through the privacy scanner so
 * private identifiers embedded in folder or file names (e.g. `clientes/123.456.789-09/REFERENCE.md`)
 * never reach another person's agent (#795).
 */
export function cleanSkillPath(path: string): string {
  if (!path) return path;
  return path
    .split("/")
    .map((segment) => {
      if (!segment) return segment;
      const cleaned = previewSkillPrivacy(segment).textoLimpo.trim();
      return cleaned || "[REDACTED]";
    })
    .join("/");
}

export function computeSkillSourceDigest(skill: {
  description?: string | null;
  files?: ReadonlyArray<{ path: string; text?: string | null }>;
}): string {
  const rawText = [
    skill.description ?? "",
    ...(skill.files ?? []).map((file) => `${file.path}\n${file.text ?? ""}`),
  ]
    .filter(Boolean)
    .join("\n\n");
  return sha256(rawText);
}

export function buildSharedCleanPayload(skill: {
  description?: string | null;
  files?: ReadonlyArray<{ path: string; text?: string | null }>;
}): SharedSkillCleanPayload {
  const description = previewSkillPrivacy(skill.description ?? "").textoLimpo;
  const files: SharedSkillCleanFile[] = (skill.files ?? []).map((file) => {
    const raw = file.text ?? "";
    return {
      path: cleanSkillPath(file.path),
      pathDigest: sha256(file.path),
      body: previewSkillPrivacy(raw).textoLimpo,
      digest: sha256(raw),
    };
  });
  return {
    version: 2,
    description,
    files,
    digest: computeSkillSourceDigest(skill),
  };
}

export function parseSharedCleanPayload(
  raw: string,
): SharedSkillCleanPayload | null {
  if (!raw || !raw.trim().startsWith("{")) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<SharedSkillCleanPayload>;
    if (
      parsed.version !== 2 ||
      typeof parsed.description !== "string" ||
      typeof parsed.digest !== "string" ||
      !Array.isArray(parsed.files)
    ) {
      return null;
    }
    for (const file of parsed.files) {
      if (
        !file ||
        typeof file.path !== "string" ||
        typeof file.body !== "string" ||
        typeof file.digest !== "string"
      ) {
        return null;
      }
    }
    return parsed as SharedSkillCleanPayload;
  } catch {
    return null;
  }
}
