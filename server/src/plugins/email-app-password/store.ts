import {
  type CredentialSecretReader,
  type CredentialStatusReader,
  type CredentialStore,
  decryptSecret,
  encryptSecret,
} from "../../credentials";
import {
  type InternalTlsTestOptions,
  type ReadEmailInput,
  type ReadEmailResult,
  readEmail,
  type SearchEmailsInput,
  type SearchEmailsResult,
  type SendEmailInput,
  type SendEmailResult,
  searchEmails,
  sendEmailMessage,
  testEmailConnection,
} from "./client";
import {
  type DiscoveryDeps,
  type DiscoveryResult,
  discoverEmailConfig,
  type EmailServerConfig,
  extractEmailDomain,
  lookupEmailProvider,
  lookupEmailProviderById,
  scrubSecret,
} from "./providers";

const EMAIL_APP_PASSWORD_PROVIDER = "email-app-password";
const DEFAULT_MAX_SENDS_PER_HOUR = 20;
const ONE_HOUR_MS = 60 * 60 * 1000;

export interface EmailAppPasswordStatus {
  connected: boolean;
  email?: string;
  providerId?: string;
  providerName?: string;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  imapHost?: string;
  imapPort?: number;
  imapSecure?: boolean;
  autoSavesSent?: boolean;
  helpUrl?: string;
  maxSendsPerHour: number;
  sendsInLastHour: number;
}

export interface ConnectEmailInput {
  email: string;
  password: string;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  imapHost?: string;
  imapPort?: number;
  imapSecure?: boolean;
  autoSavesSent?: boolean;
}

export type ConnectEmailResult =
  | { ok: true; status: EmailAppPasswordStatus }
  | { ok: false; error: string; helpUrl?: string };

class EmailRateLimitError extends Error {
  readonly limit: number;
  constructor(limit: number) {
    super(
      `Hourly send limit reached (${limit} emails per hour per account). Please wait before sending more emails.`,
    );
    this.name = "EmailRateLimitError";
    this.limit = limit;
  }
}

class EmailNotConnectedError extends Error {
  constructor() {
    super(
      "Email (app password) is not connected. Connect an email account in Connections first.",
    );
    this.name = "EmailNotConnectedError";
  }
}

export interface EmailClientAdapter {
  testConnection: typeof testEmailConnection;
  sendMessage: typeof sendEmailMessage;
  search: typeof searchEmails;
  read: typeof readEmail;
}

export interface EmailAppPasswordServiceOptions {
  credentials: CredentialStore &
    CredentialSecretReader &
    CredentialStatusReader;
  encryptionKey: string;
  onChanged?: (ownerUserId: string) => void;
  maxSendsPerHour?: number;
  now?: () => number;
  discoveryDeps?: DiscoveryDeps;
  client?: EmailClientAdapter;
  testTlsOptions?: InternalTlsTestOptions;
}

function resolveMaxSendsPerHour(
  explicit?: number,
  env: Record<string, string | undefined> = process.env,
): number {
  if (
    typeof explicit === "number" &&
    Number.isInteger(explicit) &&
    explicit > 0
  ) {
    return explicit;
  }
  const raw = env.EMAIL_APP_PASSWORD_MAX_SENDS_PER_HOUR?.trim();
  if (raw) {
    const parsed = Number(raw);
    if (Number.isInteger(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return DEFAULT_MAX_SENDS_PER_HOUR;
}

function parseConfigFromMetadata(
  metadata: Record<string, unknown>,
): EmailServerConfig | null {
  const email = typeof metadata.email === "string" ? metadata.email : "";
  const smtpHost =
    typeof metadata.smtpHost === "string" ? metadata.smtpHost : "";
  const smtpPort =
    typeof metadata.smtpPort === "number" ? metadata.smtpPort : 0;
  const smtpSecure =
    typeof metadata.smtpSecure === "boolean" ? metadata.smtpSecure : true;
  const imapHost =
    typeof metadata.imapHost === "string" ? metadata.imapHost : "";
  const imapPort =
    typeof metadata.imapPort === "number" ? metadata.imapPort : 0;
  const imapSecure =
    typeof metadata.imapSecure === "boolean" ? metadata.imapSecure : true;
  if (!email || !smtpHost || !smtpPort || !imapHost || !imapPort) {
    return null;
  }
  const providerId =
    typeof metadata.providerId === "string" ? metadata.providerId : "custom";
  const preset = lookupEmailProviderById(providerId);
  const providerName =
    typeof metadata.providerName === "string"
      ? metadata.providerName
      : (preset?.name ?? extractEmailDomain(email) ?? "Custom");
  const autoSavesSent =
    typeof metadata.autoSavesSent === "boolean"
      ? metadata.autoSavesSent
      : (preset?.autoSavesSent ?? false);
  const helpUrl =
    typeof metadata.helpUrl === "string" ? metadata.helpUrl : preset?.helpUrl;
  return {
    email,
    providerId,
    providerName,
    smtpHost,
    smtpPort,
    smtpSecure,
    imapHost,
    imapPort,
    imapSecure,
    autoSavesSent,
    ...(helpUrl ? { helpUrl } : {}),
  };
}

function isValidPort(port: unknown): port is number {
  return (
    typeof port === "number" &&
    Number.isInteger(port) &&
    port >= 1 &&
    port <= 65535
  );
}

function isValidHostname(host: unknown): host is string {
  return (
    typeof host === "string" &&
    host.trim().length > 0 &&
    host.trim().length <= 253 &&
    !/\s/.test(host.trim())
  );
}

export function createEmailAppPasswordService(
  options: EmailAppPasswordServiceOptions,
) {
  const { credentials, encryptionKey, onChanged } = options;
  const maxSendsPerHour = resolveMaxSendsPerHour(options.maxSendsPerHour);
  const now = options.now ?? (() => Date.now());
  const client: EmailClientAdapter = options.client ?? {
    testConnection: testEmailConnection,
    sendMessage: sendEmailMessage,
    search: searchEmails,
    read: readEmail,
  };

  // In-memory sliding 1-hour window per account key (ownerUserId + normalized email).
  const sendTimestamps = new Map<string, number[]>();

  function pruneAndCount(rateKey: string): number {
    const cutoff = now() - ONE_HOUR_MS;
    const list = sendTimestamps.get(rateKey) ?? [];
    const recent = list.filter((ts) => ts > cutoff);
    if (recent.length > 0) {
      sendTimestamps.set(rateKey, recent);
    } else {
      sendTimestamps.delete(rateKey);
    }
    return recent.length;
  }

  function recordSend(rateKey: string): void {
    const cutoff = now() - ONE_HOUR_MS;
    const list = (sendTimestamps.get(rateKey) ?? []).filter(
      (ts) => ts > cutoff,
    );
    list.push(now());
    sendTimestamps.set(rateKey, list);
  }

  async function findLiveMetadata(ownerUserId: string) {
    const live = await credentials.findLiveByKey({
      kind: "connector",
      provider: EMAIL_APP_PASSWORD_PROVIDER,
      keyId: ownerUserId,
    });
    if (!live) return null;
    const all = await credentials.list();
    const status = all.find(
      (entry) => entry.id === live.id && entry.revokedAt === null,
    );
    if (!status) return null;
    const config = parseConfigFromMetadata(status.metadata);
    if (!config) return null;
    return { id: live.id, config };
  }

  async function loadAccount(ownerUserId: string): Promise<{
    id: string;
    config: EmailServerConfig;
    password: string;
  } | null> {
    const live = await findLiveMetadata(ownerUserId);
    if (!live) return null;
    const secret = await credentials.readSecret(live.id);
    if (!secret || secret.revokedAt) return null;
    const password = await decryptSecret(encryptionKey, secret.encryptedValue);
    return { id: live.id, config: live.config, password };
  }

  async function getStatus(
    ownerUserId: string,
  ): Promise<EmailAppPasswordStatus> {
    const live = await findLiveMetadata(ownerUserId);
    if (!live) {
      return {
        connected: false,
        maxSendsPerHour,
        sendsInLastHour: 0,
      };
    }
    const { config } = live;
    if (!config) {
      return {
        connected: false,
        maxSendsPerHour,
        sendsInLastHour: 0,
      };
    }
    const rateKey = `${ownerUserId}:${config.email.toLowerCase()}`;
    return {
      connected: true,
      email: config.email,
      providerId: config.providerId,
      providerName: config.providerName,
      smtpHost: config.smtpHost,
      smtpPort: config.smtpPort,
      smtpSecure: config.smtpSecure,
      imapHost: config.imapHost,
      imapPort: config.imapPort,
      imapSecure: config.imapSecure,
      autoSavesSent: config.autoSavesSent,
      ...(config.helpUrl ? { helpUrl: config.helpUrl } : {}),
      maxSendsPerHour,
      sendsInLastHour: pruneAndCount(rateKey),
    };
  }

  async function discover(email: string): Promise<DiscoveryResult> {
    return discoverEmailConfig(email, options.discoveryDeps);
  }

  async function connect(
    ownerUserId: string,
    input: ConnectEmailInput,
  ): Promise<ConnectEmailResult> {
    const email = input.email?.trim().toLowerCase() ?? "";
    const password = input.password ?? "";
    if (!email?.includes("@") || !extractEmailDomain(email)) {
      return { ok: false, error: "Enter a valid email address." };
    }
    if (!password.trim()) {
      return { ok: false, error: "Enter your app password." };
    }

    const preset = lookupEmailProvider(email);
    let config: EmailServerConfig;

    if (input.smtpHost || input.imapHost) {
      if (
        !isValidHostname(input.smtpHost) ||
        !isValidPort(input.smtpPort) ||
        !isValidHostname(input.imapHost) ||
        !isValidPort(input.imapPort)
      ) {
        return {
          ok: false,
          error:
            "Provide valid SMTP and IMAP server hostnames and port numbers.",
          ...(preset?.helpUrl ? { helpUrl: preset.helpUrl } : {}),
        };
      }
      config = {
        email,
        providerId: preset?.id ?? "custom",
        providerName: preset?.name ?? extractEmailDomain(email) ?? "Custom",
        smtpHost: input.smtpHost.trim(),
        smtpPort: input.smtpPort,
        smtpSecure:
          typeof input.smtpSecure === "boolean"
            ? input.smtpSecure
            : input.smtpPort === 465,
        imapHost: input.imapHost.trim(),
        imapPort: input.imapPort,
        imapSecure:
          typeof input.imapSecure === "boolean"
            ? input.imapSecure
            : input.imapPort === 993,
        autoSavesSent:
          typeof input.autoSavesSent === "boolean"
            ? input.autoSavesSent
            : (preset?.autoSavesSent ?? false),
        ...(preset?.helpUrl ? { helpUrl: preset.helpUrl } : {}),
      };
    } else if (preset) {
      config = {
        email,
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
      };
    } else {
      const discovered = await discoverEmailConfig(
        email,
        options.discoveryDeps,
      );
      if (!discovered.found) {
        return {
          ok: false,
          error:
            "Could not detect SMTP and IMAP settings for this domain. Please enter them manually.",
        };
      }
      config = discovered.config;
    }

    // Test SMTP + IMAP login with mandatory TLS BEFORE saving.
    try {
      await client.testConnection(config, password, options.testTlsOptions);
    } catch (err) {
      const rawMessage =
        err instanceof Error
          ? err.message
          : "Could not verify the email connection.";
      const helpUrl =
        (err && typeof err === "object" && "helpUrl" in err
          ? (err as { helpUrl?: string }).helpUrl
          : undefined) ?? config.helpUrl;
      return {
        ok: false,
        error: scrubSecret(rawMessage, password),
        ...(helpUrl ? { helpUrl } : {}),
      };
    }

    const encryptedValue = await encryptSecret(encryptionKey, password);
    const metadata: Record<string, unknown> = {
      email: config.email,
      providerId: config.providerId,
      providerName: config.providerName,
      smtpHost: config.smtpHost,
      smtpPort: config.smtpPort,
      smtpSecure: config.smtpSecure,
      imapHost: config.imapHost,
      imapPort: config.imapPort,
      imapSecure: config.imapSecure,
      autoSavesSent: config.autoSavesSent,
      ...(config.helpUrl ? { helpUrl: config.helpUrl } : {}),
    };

    const existing = await credentials.findLiveByKey({
      kind: "connector",
      provider: EMAIL_APP_PASSWORD_PROVIDER,
      keyId: ownerUserId,
    });
    if (existing) {
      await credentials.rotate({
        previousCredentialId: existing.id,
        kind: "connector",
        provider: EMAIL_APP_PASSWORD_PROVIDER,
        keyId: ownerUserId,
        encryptedValue,
        metadata,
      });
    } else {
      await credentials.create({
        kind: "connector",
        provider: EMAIL_APP_PASSWORD_PROVIDER,
        keyId: ownerUserId,
        encryptedValue,
        metadata,
      });
    }

    onChanged?.(ownerUserId);
    return {
      ok: true,
      status: await getStatus(ownerUserId),
    };
  }

  async function disconnect(
    ownerUserId: string,
  ): Promise<{ disconnected: boolean }> {
    const existing = await credentials.findLiveByKey({
      kind: "connector",
      provider: EMAIL_APP_PASSWORD_PROVIDER,
      keyId: ownerUserId,
    });
    if (!existing) {
      return { disconnected: false };
    }
    await credentials.revoke(existing.id);
    onChanged?.(ownerUserId);
    return { disconnected: true };
  }

  async function send(
    ownerUserId: string,
    input: SendEmailInput,
  ): Promise<SendEmailResult> {
    const account = await loadAccount(ownerUserId);
    if (!account) {
      throw new EmailNotConnectedError();
    }
    const rateKey = `${ownerUserId}:${account.config.email.toLowerCase()}`;
    const used = pruneAndCount(rateKey);
    if (used >= maxSendsPerHour) {
      throw new EmailRateLimitError(maxSendsPerHour);
    }

    try {
      const result = await client.sendMessage(
        account.config,
        account.password,
        input,
        options.testTlsOptions,
      );
      recordSend(rateKey);
      return result;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Could not send email.";
      throw new Error(scrubSecret(message, account.password));
    }
  }

  async function search(
    ownerUserId: string,
    input: SearchEmailsInput,
  ): Promise<SearchEmailsResult> {
    const account = await loadAccount(ownerUserId);
    if (!account) {
      throw new EmailNotConnectedError();
    }
    try {
      return await client.search(
        account.config,
        account.password,
        input,
        options.testTlsOptions,
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Could not search emails.";
      throw new Error(scrubSecret(message, account.password));
    }
  }

  async function read(
    ownerUserId: string,
    input: ReadEmailInput,
  ): Promise<ReadEmailResult> {
    const account = await loadAccount(ownerUserId);
    if (!account) {
      throw new EmailNotConnectedError();
    }
    try {
      return await client.read(
        account.config,
        account.password,
        input,
        options.testTlsOptions,
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Could not read email.";
      throw new Error(scrubSecret(message, account.password));
    }
  }

  async function listPasswordsForRedaction(
    ownerUserId: string,
  ): Promise<string[]> {
    try {
      const account = await loadAccount(ownerUserId);
      return account?.password ? [account.password] : [];
    } catch {
      return [];
    }
  }

  return {
    maxSendsPerHour,
    getStatus,
    discover,
    connect,
    disconnect,
    send,
    search,
    read,
    listPasswordsForRedaction,
  };
}

export type EmailAppPasswordService = ReturnType<
  typeof createEmailAppPasswordService
>;
