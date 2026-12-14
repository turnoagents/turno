/**
 * Privacy scanner and cleaner for skills before sharing with other people's agents (#795).
 *
 * Inspired by OpenMausBot PR #9069 (Apache-2.0): before a skill leaves its owner, detect private
 * details (links, emails, phone numbers, @handles, person/customer names, literal conversation
 * quotes, credentials, CPF/CNPJ, CEP/addresses, bank accounts, passports, internal hosts, and
 * client IDs) and produce a cleaned preview where names become `<nome>` and structured identifiers
 * become `[CPF]`, `[CNPJ]`, `[CEP]`, `[ENDERECO]`, `[TELEFONE]`, `[CONTA]`, `[PASSAPORTE]`,
 * `[HOST]`, and `[ID]`.
 */

export type SkillPrivacyFindingType =
  | "link"
  | "email"
  | "phone"
  | "handle"
  | "name"
  | "quote"
  | "secret"
  | "cpf"
  | "cnpj"
  | "cep"
  | "address"
  | "bank_account"
  | "passport"
  | "internal_host"
  | "client_id";

export type SkillPrivacyFinding = {
  tipo: SkillPrivacyFindingType;
  trecho: string;
  linha: number;
  duvidoso?: boolean;
};

export type SkillShareMode = "clean" | "as_is";

export type SkillPrivacyPreviewResponse = {
  achados: SkillPrivacyFinding[];
  textoLimpo: string;
  temDuvidoso: boolean;
  limpoSemAchados: boolean;
};

const EMAIL_RE = /\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/g;
const LINK_RE = /\b(?:https?:\/\/[^\s<>)"']+|www\.[^\s<>)"']+)\b/gi;
const INTL_PHONE_RE =
  /(?<![A-Za-z0-9])\+\d{1,3}[\s.-]?(?:\(\d{1,4}\)[\s.-]?)?(?:\d[\s.-]?){7,13}\d\b/g;
const PHONE_RE =
  /(?:\(\d{2,3}\)[\s.-]?(?:9[\s.-]?\d{4}|\d{4,5})[\s.-]?\d{4}\b|\b\d{2,3}[\s.-](?:9[\s.-]?\d{4}|\d{4,5})[\s.-]\d{4}\b|\b\d{4,5}-\d{4}\b)/g;
const UNSEPARATED_BR_PHONE_RE =
  /(?<![A-Za-z0-9/.-])(\d{2})(9\d{8}|[2-5]\d{7})(?![A-Za-z0-9/.-])/g;
const HANDLE_RE = /(^|[\s([{"'.,;:])(@[a-zA-Z0-9_][a-zA-Z0-9_.-]{1,39})\b/g;
const DOUBLE_QUOTE_RE = /(?:"([^"\n]{20,})"|“([^”\n]{20,})”)/g;

const MASKED_CPF_RE = /\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g;
const LOOSE_CPF_RE = /(?<!\d)\d{3}[\s.]?\d{3}[\s.]?\d{3}[\s.-]?\d{2}(?!\d)/g;
const UNMASKED_CPF_RE = /(?<!\d)\d{11}(?!\d)/g;
const MASKED_CNPJ_RE = /\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/g;
const LOOSE_CNPJ_RE =
  /(?<!\d)\d{2}[\s.]?\d{3}[\s.]?\d{3}[\s/.-]?\d{4}[\s.-]?\d{2}(?!\d)/g;
const UNMASKED_CNPJ_RE = /(?<!\d)\d{14}(?!\d)/g;

/** Official Brazilian area codes (DDDs) so unseparated 10/11-digit numbers do not trigger false positives. */
const VALID_BR_DDDS = new Set([
  "11",
  "12",
  "13",
  "14",
  "15",
  "16",
  "17",
  "18",
  "19",
  "21",
  "22",
  "24",
  "27",
  "28",
  "31",
  "32",
  "33",
  "34",
  "35",
  "37",
  "38",
  "41",
  "42",
  "43",
  "44",
  "45",
  "46",
  "47",
  "48",
  "49",
  "51",
  "53",
  "54",
  "55",
  "61",
  "62",
  "63",
  "64",
  "65",
  "66",
  "67",
  "68",
  "69",
  "71",
  "73",
  "74",
  "75",
  "77",
  "79",
  "81",
  "82",
  "83",
  "84",
  "85",
  "86",
  "87",
  "88",
  "89",
  "91",
  "92",
  "93",
  "94",
  "95",
  "96",
  "97",
  "98",
  "99",
]);

const CEP_RE = /\b\d{5}-\d{3}\b/g;
const STREET_ADDRESS_RE =
  /\b(?:Rua|Av\.?|Avenida|Travessa|Alameda|Rodovia|Praça|Praca|Estrada)\s+[A-ZÀ-Úa-zà-ú0-9 .'-]{2,60}?\s*,?\s*(?:n[º°.]?\s*)?\d{1,5}(?:\s*[A-Za-z0-9/-]{1,8})?\b/gi;

const BANK_ACCOUNT_RE =
  /\b(conta(?:\s+(?:banc[áa]ria|corrente|poupan[çc]a))?|c\/c|cc|ag[êe]ncia|ag\.?)\s*(?:[:#nº°.]*\s*)?(\d{3,12}(?:-\d{1,2})?)\b/gi;

const PASSPORT_RE =
  /\b(passaporte|passport)\s*(?:[:#nº°.]*\s*)?([A-Z]{1,3}\d{5,9}|\d{7,9})\b/gi;

const INTERNAL_HOST_RE =
  /\b(?:localhost(?::\d{1,5})?|(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:local|internal|lan|corp)(?:\.[a-z0-9-]+)*(?::\d{1,5})?|(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3})(?::\d{1,5})?)\b/gi;

const CLIENT_ID_RE =
  /\b(cliente_id|customer_id|user_id|account_id|client_id|cliente|customer|pedido|contrato|matr[ií]cula)\s*(?:([:=#])\s*|\s+#?)([A-Z]{0,4}[-_]?\d{3,12}|[A-Z0-9]{2,}[-_][A-Z0-9-]{3,})\b/gi;

const GREETING_NAME_RE =
  /\b(oi|olá|ola|fala|caro|cara|prezado|prezada|cliente|sr\.?|sra\.?|hi|hello|hey|dear|client|customer)\s+([A-ZÀ-Ú][a-zà-ú]{2,}(?:\s+[A-ZÀ-Ú][a-zà-ú]{2,})?)\b/gi;
const ROLE_NAME_RE =
  /\b(gerente|diretor|diretora|coordenador|coordenadora|analista|vendedor|vendedora|titular|contato|respons[áa]vel|gestor|gestora|supervisor|supervisora|assistente)\s+([a-zà-úA-ZÀ-Ú]{2,})\s+([a-zà-úA-ZÀ-Ú]{2,})\b/gi;
const POSSESSIVE_EN_RE = /\b([A-ZÀ-Ú][a-zà-ú]{2,})'s\b/g;
const FULL_NAME_RE = /\b([A-ZÀ-Ú][a-zà-ú]{2,})\s+([A-ZÀ-Ú][a-zà-ú]{2,})\b/g;

const KNOWN_NON_NAMES = new Set([
  "google",
  "gmail",
  "slack",
  "notion",
  "linear",
  "jira",
  "github",
  "gitlab",
  "stripe",
  "excel",
  "sheets",
  "drive",
  "calendar",
  "outlook",
  "teams",
  "whatsapp",
  "telegram",
  "turno",
  "openbot",
  "hermes",
  "claude",
  "openai",
  "anthropic",
  "gemini",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
  "segunda",
  "terça",
  "quarta",
  "quinta",
  "sexta",
  "sábado",
  "domingo",
  "janeiro",
  "fevereiro",
  "março",
  "abril",
  "maio",
  "junho",
  "julho",
  "agosto",
  "setembro",
  "outubro",
  "novembro",
  "dezembro",
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
  "when",
  "use",
  "steps",
  "rules",
  "notes",
  "quando",
  "usar",
  "passos",
  "regras",
  "notas",
  "pull",
  "request",
  "code",
  "review",
  "next",
  "step",
  "weekly",
  "monthly",
  "daily",
  "report",
  "summary",
  "relatório",
  "resumo",
  "semanal",
  "mensal",
  "diário",
  "brasil",
  "brazil",
  "comercial",
  "financeiro",
  "financeira",
  "jurídico",
  "juridico",
  "técnico",
  "tecnico",
  "geral",
  "regional",
  "nacional",
  "executivo",
  "executiva",
  "senior",
  "sênior",
  "pleno",
  "junior",
  "júnior",
  "conta",
  "bancaria",
  "bancária",
  "agencia",
  "agência",
  "passaporte",
  "host",
  "interno",
  "interna",
  "aprovou",
  "enviou",
  "pediu",
  "disse",
  "para",
  "pelo",
  "pela",
  "sobre",
  "entre",
  "como",
]);

function isNonNameWord(word: string): boolean {
  return KNOWN_NON_NAMES.has(word.toLowerCase());
}

/** Validates Brazilian CPF check digits (11 digits, rejecting repeated-digit sequences). */
export function isValidCpf(raw: string): boolean {
  const digits = raw.replace(/\D/g, "");
  if (digits.length !== 11 || /^(\d)\1{10}$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < 9; i += 1) {
    sum += Number(digits[i]) * (10 - i);
  }
  let rem = (sum * 10) % 11;
  if (rem === 10) rem = 0;
  if (rem !== Number(digits[9])) return false;

  sum = 0;
  for (let i = 0; i < 10; i += 1) {
    sum += Number(digits[i]) * (11 - i);
  }
  rem = (sum * 10) % 11;
  if (rem === 10) rem = 0;
  return rem === Number(digits[10]);
}

/** Validates Brazilian CNPJ check digits (14 digits, rejecting repeated-digit sequences). */
export function isValidCnpj(raw: string): boolean {
  const digits = raw.replace(/\D/g, "");
  if (digits.length !== 14 || /^(\d)\1{13}$/.test(digits)) return false;
  const w1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  const w2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  let sum = 0;
  for (let i = 0; i < 12; i += 1) sum += Number(digits[i]) * (w1[i] ?? 0);
  let rem = sum % 11;
  const d1 = rem < 2 ? 0 : 11 - rem;
  if (d1 !== Number(digits[12])) return false;

  sum = 0;
  for (let i = 0; i < 13; i += 1) sum += Number(digits[i]) * (w2[i] ?? 0);
  rem = sum % 11;
  const d2 = rem < 2 ? 0 : 11 - rem;
  return d2 === Number(digits[13]);
}

function collapseSpaces(line: string): string {
  return line
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .trimEnd();
}

/**
 * Scans a skill's text line-by-line for private details and returns both the findings and a
 * cleaned version where names become `<nome>`, structured PII becomes `[CPF]`/`[CNPJ]`/etc.,
 * and links, emails, handles, and quotes are removed. Accepts an optional `scrubSecrets` hook
 * (reusing `scrubCommand` on the server).
 */
export function scanAndCleanSkillPrivacy(
  text: string,
  options?: { scrubSecrets?: (line: string) => string },
): SkillPrivacyPreviewResponse {
  const achados: SkillPrivacyFinding[] = [];
  const rawLines = text.split("\n");
  const cleanLines: string[] = [];

  for (let i = 0; i < rawLines.length; i += 1) {
    const lineNumber = i + 1;
    const original = rawLines[i] ?? "";
    let cleaned = original;

    // 1. Reuse existing secret scrubber when supplied.
    if (options?.scrubSecrets) {
      const scrubbed = options.scrubSecrets(cleaned);
      if (scrubbed !== cleaned) {
        achados.push({
          tipo: "secret",
          trecho: "[REDACTED]",
          linha: lineNumber,
        });
        cleaned = scrubbed;
      }
    }

    // 2. Blockquote lines (> ...) treated as literal conversation quotes.
    if (/^\s*>\s*\S/.test(cleaned)) {
      const snippet = cleaned.replace(/^\s*>\s*/, "").trim();
      achados.push({
        tipo: "quote",
        trecho: snippet.slice(0, 120),
        linha: lineNumber,
      });
      cleanLines.push("");
      continue;
    }

    // 3. Long inline quotes ("..." or “...”).
    cleaned = cleaned.replace(DOUBLE_QUOTE_RE, (match) => {
      achados.push({
        tipo: "quote",
        trecho: match.slice(0, 120),
        linha: lineNumber,
      });
      return "";
    });

    // 4. Emails (before handles and internal hosts).
    cleaned = cleaned.replace(EMAIL_RE, (match) => {
      achados.push({ tipo: "email", trecho: match, linha: lineNumber });
      return "";
    });

    // 5. Links (http(s)://... or www....).
    cleaned = cleaned.replace(LINK_RE, (match) => {
      achados.push({ tipo: "link", trecho: match, linha: lineNumber });
      return "";
    });

    // 6. Internal hosts & private IPs (localhost, .local, .internal, .lan, .corp, 10.x/172.16-31.x/192.168.x).
    cleaned = cleaned.replace(INTERNAL_HOST_RE, (match) => {
      achados.push({ tipo: "internal_host", trecho: match, linha: lineNumber });
      return "[HOST]";
    });

    // 7. CNPJ (masked always detected; loose/unmasked require valid check digits).
    cleaned = cleaned.replace(MASKED_CNPJ_RE, (match) => {
      const valid = isValidCnpj(match);
      achados.push({
        tipo: "cnpj",
        trecho: match,
        linha: lineNumber,
        ...(valid ? {} : { duvidoso: true }),
      });
      return "[CNPJ]";
    });
    cleaned = cleaned.replace(LOOSE_CNPJ_RE, (match) => {
      if (!isValidCnpj(match)) return match;
      achados.push({ tipo: "cnpj", trecho: match.trim(), linha: lineNumber });
      return "[CNPJ]";
    });
    cleaned = cleaned.replace(UNMASKED_CNPJ_RE, (match) => {
      if (!isValidCnpj(match)) return match;
      achados.push({ tipo: "cnpj", trecho: match, linha: lineNumber });
      return "[CNPJ]";
    });

    // 8. CPF (masked always detected; loose/unmasked require valid check digits).
    cleaned = cleaned.replace(MASKED_CPF_RE, (match) => {
      const valid = isValidCpf(match);
      achados.push({
        tipo: "cpf",
        trecho: match,
        linha: lineNumber,
        ...(valid ? {} : { duvidoso: true }),
      });
      return "[CPF]";
    });
    cleaned = cleaned.replace(LOOSE_CPF_RE, (match) => {
      if (!isValidCpf(match)) return match;
      achados.push({ tipo: "cpf", trecho: match.trim(), linha: lineNumber });
      return "[CPF]";
    });
    cleaned = cleaned.replace(UNMASKED_CPF_RE, (match) => {
      if (!isValidCpf(match)) return match;
      achados.push({ tipo: "cpf", trecho: match, linha: lineNumber });
      return "[CPF]";
    });

    // 9. Bank accounts (agência / conta) before phone/CEP so digits aren't misclassified.
    cleaned = cleaned.replace(
      BANK_ACCOUNT_RE,
      (full, label: string, digits: string) => {
        achados.push({
          tipo: "bank_account",
          trecho: full.trim(),
          linha: lineNumber,
        });
        return `${label} [CONTA]`;
      },
    );

    // 10. Passport (label + code, marked duvidoso).
    cleaned = cleaned.replace(PASSPORT_RE, (full, label: string) => {
      achados.push({
        tipo: "passport",
        trecho: full.trim(),
        linha: lineNumber,
        duvidoso: true,
      });
      return `${label} [PASSAPORTE]`;
    });

    // 11. Street address & CEP.
    cleaned = cleaned.replace(STREET_ADDRESS_RE, (match) => {
      achados.push({
        tipo: "address",
        trecho: match.trim(),
        linha: lineNumber,
      });
      return "[ENDERECO]";
    });
    cleaned = cleaned.replace(CEP_RE, (match) => {
      achados.push({ tipo: "cep", trecho: match, linha: lineNumber });
      return "[CEP]";
    });

    // 12. International E.164/spaced phones, local phones, and unseparated Brazilian DDD+number
    // (runs after CPF/CNPJ so valid 11-digit CPFs are already replaced).
    cleaned = cleaned.replace(INTL_PHONE_RE, (match) => {
      achados.push({ tipo: "phone", trecho: match.trim(), linha: lineNumber });
      return "[TELEFONE]";
    });
    cleaned = cleaned.replace(PHONE_RE, (match) => {
      achados.push({ tipo: "phone", trecho: match.trim(), linha: lineNumber });
      return "[TELEFONE]";
    });
    cleaned = cleaned.replace(UNSEPARATED_BR_PHONE_RE, (match, ddd: string) => {
      if (!VALID_BR_DDDS.has(ddd)) return match;
      achados.push({ tipo: "phone", trecho: match.trim(), linha: lineNumber });
      return "[TELEFONE]";
    });

    // 13. Client/customer/order/contract IDs in label+value pairs.
    cleaned = cleaned.replace(
      CLIENT_ID_RE,
      (full, label: string, sep: string | undefined) => {
        achados.push({
          tipo: "client_id",
          trecho: full.trim(),
          linha: lineNumber,
        });
        return sep ? `${label}${sep} [ID]` : `${label} [ID]`;
      },
    );

    // 14. @handles.
    cleaned = cleaned.replace(
      HANDLE_RE,
      (_full, lead: string, handle: string) => {
        achados.push({ tipo: "handle", trecho: handle, linha: lineNumber });
        return lead;
      },
    );

    // 15. Names in greetings / customer phrases (pt-BR & EN).
    cleaned = cleaned.replace(
      GREETING_NAME_RE,
      (full, prefix: string, candidate: string) => {
        const words = candidate.split(/\s+/);
        if (words.every(isNonNameWord)) return full;
        achados.push({
          tipo: "name",
          trecho: candidate,
          linha: lineNumber,
          duvidoso: words.length === 1,
        });
        return `${prefix} <nome>`;
      },
    );

    // 16. Lowercase or capitalized full names after role/title ("gerente mariana costa").
    cleaned = cleaned.replace(
      ROLE_NAME_RE,
      (full, role: string, first: string, second: string) => {
        if (isNonNameWord(first) || isNonNameWord(second)) return full;
        achados.push({
          tipo: "name",
          trecho: `${first} ${second}`,
          linha: lineNumber,
          duvidoso: true,
        });
        return `${role} <nome>`;
      },
    );

    // 17. English possessives ("Maria's report").
    cleaned = cleaned.replace(POSSESSIVE_EN_RE, (full, candidate: string) => {
      if (isNonNameWord(candidate)) return full;
      achados.push({
        tipo: "name",
        trecho: candidate,
        linha: lineNumber,
        duvidoso: true,
      });
      return "<nome>'s";
    });

    // 18. Two-word capitalized proper names (skip markdown headings starting with #).
    if (!/^\s*#{1,6}\s/.test(original)) {
      cleaned = cleaned.replace(
        FULL_NAME_RE,
        (full, first: string, second: string) => {
          if (isNonNameWord(first) || isNonNameWord(second)) return full;
          achados.push({
            tipo: "name",
            trecho: full,
            linha: lineNumber,
            duvidoso: true,
          });
          return "<nome>";
        },
      );
    }

    cleanLines.push(collapseSpaces(cleaned));
  }

  const textoLimpo =
    achados.length === 0
      ? text
      : cleanLines
          .join("\n")
          .replace(/\n{3,}/g, "\n\n")
          .trim();

  return {
    achados,
    textoLimpo,
    temDuvidoso: achados.some((a) => a.duvidoso === true),
    limpoSemAchados: achados.length === 0,
  };
}
