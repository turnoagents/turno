import { resolveSrv } from "node:dns/promises";

export interface EmailProviderPreset {
  id: string;
  name: string;
  domains: readonly string[];
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  autoSavesSent: boolean;
  helpUrl: string;
}

export interface EmailServerConfig {
  email: string;
  providerId: string;
  providerName: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  autoSavesSent: boolean;
  helpUrl?: string;
}

export type DiscoveryResult =
  | {
      found: true;
      source: "preset" | "srv" | "autoconfig";
      domain: string;
      config: EmailServerConfig;
    }
  | {
      found: false;
      needsManualConfig: true;
      domain: string;
    };

export interface SrvRecord {
  name: string;
  port: number;
  priority: number;
  weight: number;
}

export interface DiscoveryDeps {
  resolveSrv?: (hostname: string) => Promise<SrvRecord[]>;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
}

export const EMAIL_PROVIDER_PRESETS: readonly EmailProviderPreset[] =
  Object.freeze([
    {
      id: "gmail",
      name: "Gmail",
      domains: ["gmail.com", "googlemail.com"],
      smtpHost: "smtp.gmail.com",
      smtpPort: 465,
      smtpSecure: true,
      imapHost: "imap.gmail.com",
      imapPort: 993,
      imapSecure: true,
      autoSavesSent: true,
      helpUrl: "https://support.google.com/accounts/answer/185833",
    },
    {
      id: "outlook",
      name: "Outlook / Hotmail / Live",
      domains: [
        "outlook.com",
        "hotmail.com",
        "live.com",
        "msn.com",
        "outlook.com.br",
        "hotmail.com.br",
      ],
      smtpHost: "smtp-mail.outlook.com",
      smtpPort: 587,
      smtpSecure: false,
      imapHost: "outlook.office365.com",
      imapPort: 993,
      imapSecure: true,
      autoSavesSent: true,
      helpUrl: "https://support.microsoft.com/account-billing",
    },
    {
      id: "icloud",
      name: "iCloud",
      domains: ["icloud.com", "me.com", "mac.com"],
      smtpHost: "smtp.mail.me.com",
      smtpPort: 587,
      smtpSecure: false,
      imapHost: "imap.mail.me.com",
      imapPort: 993,
      imapSecure: true,
      autoSavesSent: true,
      helpUrl: "https://support.apple.com/102654",
    },
    {
      id: "yahoo",
      name: "Yahoo",
      domains: ["yahoo.com", "yahoo.com.br", "ymail.com", "rocketmail.com"],
      smtpHost: "smtp.mail.yahoo.com",
      smtpPort: 465,
      smtpSecure: true,
      imapHost: "imap.mail.yahoo.com",
      imapPort: 993,
      imapSecure: true,
      autoSavesSent: false,
      helpUrl: "https://help.yahoo.com/kb/SLN15241.html",
    },
    {
      id: "zoho",
      name: "Zoho",
      domains: ["zoho.com", "zohomail.com"],
      smtpHost: "smtp.zoho.com",
      smtpPort: 465,
      smtpSecure: true,
      imapHost: "imap.zoho.com",
      imapPort: 993,
      imapSecure: true,
      autoSavesSent: false,
      helpUrl:
        "https://www.zoho.com/mail/help/adminconsole/two-factor-authentication.html",
    },
    {
      id: "uol",
      name: "UOL",
      domains: ["uol.com.br"],
      smtpHost: "smtps.uol.com.br",
      smtpPort: 465,
      smtpSecure: true,
      imapHost: "imap.uol.com.br",
      imapPort: 993,
      imapSecure: true,
      autoSavesSent: false,
      helpUrl: "https://conta.uol.com.br",
    },
    {
      id: "bol",
      name: "BOL",
      domains: ["bol.com.br"],
      smtpHost: "smtps.bol.com.br",
      smtpPort: 465,
      smtpSecure: true,
      imapHost: "imap.bol.com.br",
      imapPort: 993,
      imapSecure: true,
      autoSavesSent: false,
      helpUrl: "https://conta.uol.com.br",
    },
    {
      id: "terra",
      name: "Terra",
      domains: ["terra.com.br"],
      smtpHost: "smtp.terra.com.br",
      smtpPort: 465,
      smtpSecure: true,
      imapHost: "imap.terra.com.br",
      imapPort: 993,
      imapSecure: true,
      autoSavesSent: false,
      helpUrl: "https://central.terra.com.br",
    },
  ]);

export function extractEmailDomain(email: string): string | null {
  const trimmed = email.trim().toLowerCase();
  const at = trimmed.lastIndexOf("@");
  if (at <= 0 || at === trimmed.length - 1) return null;
  const domain = trimmed.slice(at + 1).trim();
  if (!domain?.includes(".") || /\s/.test(domain)) return null;
  return domain;
}

export function lookupEmailProvider(email: string): EmailProviderPreset | null {
  const domain = extractEmailDomain(email);
  if (!domain) return null;
  return (
    EMAIL_PROVIDER_PRESETS.find((preset) => preset.domains.includes(domain)) ??
    null
  );
}

export function lookupEmailProviderById(
  id: string | undefined,
): EmailProviderPreset | null {
  if (!id) return null;
  return EMAIL_PROVIDER_PRESETS.find((preset) => preset.id === id) ?? null;
}

function pickBestSrv(records: SrvRecord[]): SrvRecord | null {
  const valid = records.filter(
    (r) => r.name && r.name !== "." && r.port > 0 && r.port <= 65535,
  );
  if (valid.length === 0) return null;
  valid.sort((a, b) => a.priority - b.priority || b.weight - a.weight);
  return valid[0] ?? null;
}

function parseAutoconfigXml(
  xml: string,
  email: string,
  domain: string,
): EmailServerConfig | null {
  const readBlock = (tag: string, type: string): string | null => {
    const regex = new RegExp(
      `<${tag}[^>]*type=["']${type}["'][^>]*>([\\s\\S]*?)<\\/${tag}>`,
      "gi",
    );
    const blocks: string[] = [];
    let match = regex.exec(xml);
    while (match !== null) {
      blocks.push(match[1] ?? "");
      match = regex.exec(xml);
    }
    const ssl = blocks.find((b) =>
      /<socketType>\s*SSL\s*<\/socketType>/i.test(b),
    );
    if (ssl) return ssl;
    const starttls = blocks.find((b) =>
      /<socketType>\s*STARTTLS\s*<\/socketType>/i.test(b),
    );
    return starttls ?? null;
  };

  const readField = (block: string, field: string): string | null => {
    const m = new RegExp(`<${field}>\\s*([^<]+?)\\s*<\\/${field}>`, "i").exec(
      block,
    );
    return m?.[1]?.trim() || null;
  };

  const imapBlock = readBlock("incomingServer", "imap");
  const smtpBlock = readBlock("outgoingServer", "smtp");
  if (!imapBlock || !smtpBlock) return null;

  const imapHost = readField(imapBlock, "hostname");
  const imapPort = Number(readField(imapBlock, "port") ?? "0");
  const imapSocket = (readField(imapBlock, "socketType") ?? "").toUpperCase();
  const smtpHost = readField(smtpBlock, "hostname");
  const smtpPort = Number(readField(smtpBlock, "port") ?? "0");
  const smtpSocket = (readField(smtpBlock, "socketType") ?? "").toUpperCase();

  if (
    !imapHost ||
    !smtpHost ||
    !Number.isInteger(imapPort) ||
    imapPort <= 0 ||
    !Number.isInteger(smtpPort) ||
    smtpPort <= 0
  ) {
    return null;
  }

  return {
    email,
    providerId: "autoconfig",
    providerName: domain,
    smtpHost,
    smtpPort,
    smtpSecure: smtpSocket === "SSL",
    imapHost,
    imapPort,
    imapSecure: imapSocket === "SSL",
    autoSavesSent: false,
  };
}

export async function discoverEmailConfig(
  email: string,
  deps: DiscoveryDeps = {},
): Promise<DiscoveryResult> {
  const normalized = email.trim().toLowerCase();
  const domain = extractEmailDomain(normalized);
  if (!domain) {
    return { found: false, needsManualConfig: true, domain: "" };
  }

  const preset = lookupEmailProvider(normalized);
  if (preset) {
    return {
      found: true,
      source: "preset",
      domain,
      config: {
        email: normalized,
        providerId: preset.id,
        providerName: preset.name,
        smtpHost: preset.smtpHost,
        smtpPort: preset.smtpPort,
        smtpSecure: preset.smtpSecure,
        imapHost: preset.imapHost,
        imapPort: preset.imapPort,
        imapSecure: preset.imapSecure,
        autoSavesSent: preset.autoSavesSent,
        helpUrl: preset.helpUrl,
      },
    };
  }

  // 1. Try DNS SRV (RFC 6186).
  const srvLookup = deps.resolveSrv ?? resolveSrv;
  try {
    const [imapsRes, submissionsRes, submissionRes] = await Promise.allSettled([
      srvLookup(`_imaps._tcp.${domain}`),
      srvLookup(`_submissions._tcp.${domain}`),
      srvLookup(`_submission._tcp.${domain}`),
    ]);
    const imapSrv =
      imapsRes.status === "fulfilled" ? pickBestSrv(imapsRes.value) : null;
    const smtpsSrv =
      submissionsRes.status === "fulfilled"
        ? pickBestSrv(submissionsRes.value)
        : null;
    const smtpStartTlsSrv =
      submissionRes.status === "fulfilled"
        ? pickBestSrv(submissionRes.value)
        : null;
    const smtpSrv = smtpsSrv ?? smtpStartTlsSrv;
    if (imapSrv && smtpSrv) {
      return {
        found: true,
        source: "srv",
        domain,
        config: {
          email: normalized,
          providerId: "srv",
          providerName: domain,
          smtpHost: smtpSrv.name,
          smtpPort: smtpSrv.port,
          smtpSecure: smtpsSrv !== null,
          imapHost: imapSrv.name,
          imapPort: imapSrv.port,
          imapSecure: true,
          autoSavesSent: false,
        },
      };
    }
  } catch {
    // Fall through to autoconfig.
  }

  // 2. Try Thunderbird / ISPDB Autoconfig XML over HTTPS.
  const fetcher = deps.fetch ?? fetch;
  const urls = [
    `https://autoconfig.${domain}/mail/config-v1.1.xml?emailaddress=${encodeURIComponent(normalized)}`,
    `https://autoconfig.thunderbird.net/v1.1/${encodeURIComponent(domain)}`,
  ];
  for (const url of urls) {
    try {
      const response = await fetcher(url, {
        signal: AbortSignal.timeout(4_000),
      });
      if (!response.ok) continue;
      const xml = await response.text();
      const parsed = parseAutoconfigXml(xml, normalized, domain);
      if (parsed) {
        return {
          found: true,
          source: "autoconfig",
          domain,
          config: parsed,
        };
      }
    } catch {
      // Try next autoconfig URL.
    }
  }

  return {
    found: false,
    needsManualConfig: true,
    domain,
  };
}

export function scrubSecret(text: string, secret: string | undefined): string {
  if (!secret || secret.length === 0) return text;
  return text.split(secret).join("[REDACTED]");
}

export function toFriendlyEmailError(
  err: unknown,
  context: {
    password?: string;
    provider?: EmailProviderPreset | null;
    stage: "smtp" | "imap" | "send" | "read";
  },
): { message: string; helpUrl?: string } {
  const raw =
    err instanceof Error
      ? `${err.name}: ${err.message} ${"response" in err ? String((err as { response?: unknown }).response ?? "") : ""} ${"code" in err ? String((err as { code?: unknown }).code ?? "") : ""}`
      : String(err ?? "");
  const clean = scrubSecret(raw, context.password).toLowerCase();
  const helpUrl = context.provider?.helpUrl;

  if (
    /eauth|535|534|authentication failed|invalid credentials|login failed|application-specific|badcredentials|invalid login|not accepted|command failed.*login/i.test(
      clean,
    )
  ) {
    const providerHint = context.provider
      ? ` Make sure you are using an app password created in your ${context.provider.name} security settings (not your regular account password).`
      : " Make sure you are using an app password from your email provider's security settings (not your regular account password).";
    return {
      message: `Email or app password was rejected by the server.${providerHint}`,
      ...(helpUrl ? { helpUrl } : {}),
    };
  }

  if (
    /cert|tls|ssl|self[- ]signed|unable to verify|untrusted|hostname|altnames|handshake|wrong version number|starttls|upgrade/i.test(
      clean,
    )
  ) {
    return {
      message:
        "Could not establish a verified TLS connection to the mail server. Check the server address, port, and TLS settings.",
      ...(helpUrl ? { helpUrl } : {}),
    };
  }

  if (/enotfound|eai_again|getaddrinfo/i.test(clean)) {
    return {
      message:
        "Could not find the mail server address. Double-check the SMTP and IMAP hostnames.",
      ...(helpUrl ? { helpUrl } : {}),
    };
  }

  if (/etimedout|timeout|econnrefused|econnreset|ehostunreach/i.test(clean)) {
    return {
      message:
        "Could not reach the mail server. Verify the server hostname, port, and that IMAP/SMTP access is enabled for your account.",
      ...(helpUrl ? { helpUrl } : {}),
    };
  }

  const stageLabel =
    context.stage === "smtp"
      ? "SMTP"
      : context.stage === "imap"
        ? "IMAP"
        : context.stage === "send"
          ? "sending email"
          : "reading email";
  return {
    message: `Could not complete ${stageLabel}. Verify your email address, app password, and server settings.`,
    ...(helpUrl ? { helpUrl } : {}),
  };
}
