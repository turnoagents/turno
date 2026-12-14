import type { ConnectionOptions } from "node:tls";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import nodemailer from "nodemailer";
import { markUntrusted } from "../../untrusted-content";
import {
  type EmailServerConfig,
  lookupEmailProviderById,
  scrubSecret,
  toFriendlyEmailError,
} from "./providers";

export interface InternalTlsTestOptions {
  ca?: string | Buffer | Array<string | Buffer>;
  servername?: string;
}

export interface SendEmailInput {
  to: string;
  cc?: string;
  subject: string;
  body: string;
  inReplyTo?: string;
}

export interface SendEmailResult {
  messageId: string;
  accepted: string[];
  savedToSent: boolean;
}

export interface SearchEmailsInput {
  query?: string;
  from?: string;
  subject?: string;
  mailbox?: string;
  limit?: number;
}

export interface EmailSummaryItem {
  uid: number;
  subject: string;
  from: string;
  date: string;
  mailbox: string;
}

export interface SearchEmailsResult {
  mailbox: string;
  count: number;
  items: EmailSummaryItem[];
  text: string;
}

export interface ReadEmailInput {
  uid: number;
  mailbox?: string;
}

export interface ReadEmailResult {
  uid: number;
  mailbox: string;
  subject: string;
  from: string;
  to: string;
  date: string;
  messageId?: string;
  text: string;
}

const MAX_READ_BODY_CHARS = 24_000;

function buildStrictTlsOptions(
  testTls?: InternalTlsTestOptions,
): ConnectionOptions {
  // Mandatory TLS: certificate verification is ALWAYS enforced and cannot be bypassed.
  const tls: ConnectionOptions = {
    rejectUnauthorized: true,
    minVersion: "TLSv1.2",
  };
  if (testTls?.ca) {
    tls.ca = testTls.ca;
  }
  if (testTls?.servername) {
    tls.servername = testTls.servername;
  }
  return tls;
}

function createSmtpTransport(
  config: EmailServerConfig,
  password: string,
  testTls?: InternalTlsTestOptions,
) {
  return nodemailer.createTransport({
    host: config.smtpHost,
    port: config.smtpPort,
    secure: config.smtpSecure,
    // When not using implicit TLS (e.g. port 587), STARTTLS is strictly required.
    requireTLS: !config.smtpSecure,
    auth: {
      user: config.email,
      pass: password,
    },
    tls: buildStrictTlsOptions(testTls),
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
    logger: false,
    debug: false,
  });
}

function createImapClient(
  config: EmailServerConfig,
  password: string,
  testTls?: InternalTlsTestOptions,
): ImapFlow {
  return new ImapFlow({
    host: config.imapHost,
    port: config.imapPort,
    secure: config.imapSecure,
    // When not using implicit TLS, STARTTLS is strictly required.
    doSTARTTLS: !config.imapSecure,
    auth: {
      user: config.email,
      pass: password,
    },
    tls: buildStrictTlsOptions(testTls),
    // Never log IMAP traffic or credentials.
    logger: false,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });
}

function formatAddressList(
  list: Array<{ name?: string; address?: string }> | undefined,
): string {
  if (!list || list.length === 0) return "";
  return list
    .map((entry) => {
      const addr = entry.address ?? "";
      const name = entry.name?.trim();
      return name && addr ? `${name} <${addr}>` : addr || name || "";
    })
    .filter(Boolean)
    .join(", ");
}

function stripHtmlToText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export async function testEmailConnection(
  config: EmailServerConfig,
  password: string,
  testTls?: InternalTlsTestOptions,
): Promise<void> {
  const provider = lookupEmailProviderById(config.providerId);

  // 1. Test SMTP login + TLS.
  const smtp = createSmtpTransport(config, password, testTls);
  try {
    await smtp.verify();
  } catch (err) {
    const friendly = toFriendlyEmailError(err, {
      password,
      provider,
      stage: "smtp",
    });
    const error = new Error(scrubSecret(friendly.message, password));
    (error as Error & { helpUrl?: string }).helpUrl = friendly.helpUrl;
    throw error;
  } finally {
    smtp.close();
  }

  // 2. Test IMAP login + TLS.
  const imap = createImapClient(config, password, testTls);
  try {
    await imap.connect();
    await imap.logout();
  } catch (err) {
    const friendly = toFriendlyEmailError(err, {
      password,
      provider,
      stage: "imap",
    });
    const error = new Error(scrubSecret(friendly.message, password));
    (error as Error & { helpUrl?: string }).helpUrl = friendly.helpUrl;
    throw error;
  } finally {
    try {
      imap.close();
    } catch {
      // Ignore close errors after failed connect.
    }
  }
}

async function buildRfc822Buffer(mailOptions: {
  from: string;
  to: string;
  cc?: string;
  subject: string;
  text: string;
  inReplyTo?: string;
  references?: string;
  messageId?: string;
}): Promise<Buffer> {
  const compiler = nodemailer.createTransport({
    streamTransport: true,
    buffer: true,
    newline: "windows",
  });
  const info = await compiler.sendMail(mailOptions);
  return Buffer.isBuffer(info.message)
    ? info.message
    : Buffer.from(String(info.message), "utf8");
}

async function appendToSentFolder(
  config: EmailServerConfig,
  password: string,
  rawMessage: Buffer,
  testTls?: InternalTlsTestOptions,
): Promise<boolean> {
  const imap = createImapClient(config, password, testTls);
  try {
    await imap.connect();
    const mailboxes = await imap.list();
    const sentBox =
      mailboxes.find((box) => box.specialUse === "\\Sent") ??
      mailboxes.find((box) =>
        /^(sent|sent items|sent messages|enviados|itens enviados)$/i.test(
          box.name,
        ),
      );
    const targetPath = sentBox?.path ?? "Sent";
    await imap.append(targetPath, rawMessage, ["\\Seen"]);
    await imap.logout();
    return true;
  } catch {
    return false;
  } finally {
    try {
      imap.close();
    } catch {
      // Ignore close errors.
    }
  }
}

export async function sendEmailMessage(
  config: EmailServerConfig,
  password: string,
  input: SendEmailInput,
  testTls?: InternalTlsTestOptions,
): Promise<SendEmailResult> {
  const provider = lookupEmailProviderById(config.providerId);
  const smtp = createSmtpTransport(config, password, testTls);
  const mailOptions = {
    from: config.email,
    to: input.to.trim(),
    ...(input.cc?.trim() ? { cc: input.cc.trim() } : {}),
    subject: input.subject.trim(),
    text: input.body,
    ...(input.inReplyTo?.trim()
      ? {
          inReplyTo: input.inReplyTo.trim(),
          references: input.inReplyTo.trim(),
        }
      : {}),
  };

  let info: { messageId?: string; accepted?: unknown[] };
  try {
    info = await smtp.sendMail(mailOptions);
  } catch (err) {
    const friendly = toFriendlyEmailError(err, {
      password,
      provider,
      stage: "send",
    });
    const error = new Error(scrubSecret(friendly.message, password));
    (error as Error & { helpUrl?: string }).helpUrl = friendly.helpUrl;
    throw error;
  } finally {
    smtp.close();
  }

  let savedToSent = config.autoSavesSent;
  if (!config.autoSavesSent) {
    try {
      const raw = await buildRfc822Buffer({
        ...mailOptions,
        messageId: info.messageId,
      });
      savedToSent = await appendToSentFolder(config, password, raw, testTls);
    } catch {
      savedToSent = false;
    }
  }

  return {
    messageId: String(info.messageId ?? ""),
    accepted: Array.isArray(info.accepted)
      ? info.accepted.map((a: unknown) => String(a))
      : [],
    savedToSent,
  };
}

export async function searchEmails(
  config: EmailServerConfig,
  password: string,
  input: SearchEmailsInput,
  testTls?: InternalTlsTestOptions,
): Promise<SearchEmailsResult> {
  const provider = lookupEmailProviderById(config.providerId);
  const mailbox = input.mailbox?.trim() || "INBOX";
  const limit = Math.max(1, Math.min(25, Math.floor(input.limit ?? 10)));
  const imap = createImapClient(config, password, testTls);

  try {
    await imap.connect();
    const lock = await imap.getMailboxLock(mailbox, { readOnly: true });
    try {
      const criteria: Record<string, unknown> = {};
      if (input.from?.trim()) criteria.from = input.from.trim();
      if (input.subject?.trim()) criteria.subject = input.subject.trim();
      if (input.query?.trim()) criteria.text = input.query.trim();
      const searchQuery =
        Object.keys(criteria).length > 0 ? criteria : { all: true };

      const matched = await imap.search(searchQuery, { uid: true });
      const uids = Array.isArray(matched)
        ? matched.slice(-limit).reverse()
        : [];
      const items: EmailSummaryItem[] = [];

      if (uids.length > 0) {
        const range = uids.join(",");
        for await (const msg of imap.fetch(
          range,
          { uid: true, envelope: true, internalDate: true },
          { uid: true },
        )) {
          const dateVal = msg.envelope?.date ?? msg.internalDate;
          items.push({
            uid: msg.uid,
            subject: msg.envelope?.subject || "(no subject)",
            from: formatAddressList(msg.envelope?.from),
            date:
              dateVal instanceof Date
                ? dateVal.toISOString()
                : dateVal
                  ? String(dateVal)
                  : "",
            mailbox,
          });
        }
        items.sort((a, b) => b.uid - a.uid);
      }

      const rawLines =
        items.length === 0
          ? `No emails found in ${mailbox}.`
          : items
              .map(
                (item) =>
                  `- UID ${item.uid} | Date: ${item.date || "unknown"} | From: ${item.from || "unknown"} | Subject: ${item.subject}`,
              )
              .join("\n");

      return {
        mailbox,
        count: items.length,
        items,
        text: markUntrusted(rawLines, "email"),
      };
    } finally {
      lock.release();
    }
  } catch (err) {
    const friendly = toFriendlyEmailError(err, {
      password,
      provider,
      stage: "read",
    });
    const error = new Error(scrubSecret(friendly.message, password));
    (error as Error & { helpUrl?: string }).helpUrl = friendly.helpUrl;
    throw error;
  } finally {
    try {
      await imap.logout();
    } catch {
      // Ignore logout error on failed connection.
    }
    try {
      imap.close();
    } catch {
      // Ignore close error.
    }
  }
}

export async function readEmail(
  config: EmailServerConfig,
  password: string,
  input: ReadEmailInput,
  testTls?: InternalTlsTestOptions,
): Promise<ReadEmailResult> {
  const provider = lookupEmailProviderById(config.providerId);
  const mailbox = input.mailbox?.trim() || "INBOX";
  const imap = createImapClient(config, password, testTls);

  try {
    await imap.connect();
    const lock = await imap.getMailboxLock(mailbox, { readOnly: true });
    try {
      const msg = await imap.fetchOne(
        String(input.uid),
        { source: true, envelope: true, internalDate: true },
        { uid: true },
      );
      if (msg === false || !msg?.source) {
        throw new Error(`Email UID ${input.uid} not found in ${mailbox}.`);
      }

      const parsed = await simpleParser(msg.source);
      const subject = parsed.subject || msg.envelope?.subject || "(no subject)";
      const from =
        parsed.from?.text || formatAddressList(msg.envelope?.from) || "";
      const to = Array.isArray(parsed.to)
        ? parsed.to.map((entry) => entry.text).join(", ")
        : parsed.to?.text || formatAddressList(msg.envelope?.to) || "";
      const dateObj = parsed.date ?? msg.envelope?.date ?? msg.internalDate;
      const date =
        dateObj instanceof Date
          ? dateObj.toISOString()
          : dateObj
            ? String(dateObj)
            : "";

      let bodyText = (parsed.text ?? "").trim();
      if (!bodyText && typeof parsed.html === "string") {
        bodyText = stripHtmlToText(parsed.html);
      }
      if (bodyText.length > MAX_READ_BODY_CHARS) {
        bodyText = `${bodyText.slice(0, MAX_READ_BODY_CHARS)}\n[truncated]`;
      }

      const formatted = [
        `UID: ${input.uid}`,
        `Mailbox: ${mailbox}`,
        `From: ${from}`,
        `To: ${to}`,
        `Date: ${date}`,
        `Subject: ${subject}`,
        ...(parsed.messageId ? [`Message-ID: ${parsed.messageId}`] : []),
        "",
        bodyText || "(empty body)",
      ].join("\n");

      return {
        uid: input.uid,
        mailbox,
        subject,
        from,
        to,
        date,
        ...(parsed.messageId ? { messageId: parsed.messageId } : {}),
        text: markUntrusted(formatted, "email"),
      };
    } finally {
      lock.release();
    }
  } catch (err) {
    const friendly = toFriendlyEmailError(err, {
      password,
      provider,
      stage: "read",
    });
    const error = new Error(scrubSecret(friendly.message, password));
    (error as Error & { helpUrl?: string }).helpUrl = friendly.helpUrl;
    throw error;
  } finally {
    try {
      await imap.logout();
    } catch {
      // Ignore logout error.
    }
    try {
      imap.close();
    } catch {
      // Ignore close error.
    }
  }
}
