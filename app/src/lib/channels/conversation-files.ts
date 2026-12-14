import type {
  ConversationFile,
  ConversationFilesPage,
  ConversationFileSender,
} from "@openbot/shared/conversation-files";
import { queryOptions } from "@tanstack/react-query";
import { client } from "@/lib/client";
import { type FilePreviewKind, isFileKind } from "@/lib/files/delivered";

/**
 * The files of one conversation, as the sidebar's Files tab reads them.
 *
 * ONE READ, NOT TWO. The server joins the person's uploads and the Bot's deliveries into a single
 * list, so the panel cannot show one and forget the other; the browser's job here is only to ask and
 * to check the answer's shape before drawing it.
 */

export const conversationFileKeys = {
  all: ["conversation-files"] as const,
  list: (channelId: string) => ["conversation-files", channelId] as const,
};

export type { ConversationFile, ConversationFilesPage };

export function conversationFilesQueryOptions(channelId: string) {
  return queryOptions({
    queryKey: conversationFileKeys.list(channelId),
    queryFn: async (): Promise<ConversationFilesPage> => {
      const response = await client(
        `/api/channels/${encodeURIComponent(channelId)}/files`,
        { fallback: "Couldn't load this conversation's files." },
      );
      return readConversationFiles(await response.json().catch(() => null));
    },
    // A file arrives when somebody sends it; the socket does not announce it to this panel, and a
    // poll would ask the server for the same list forever. Refresh is the person's press.
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/**
 * The list off the wire, checked rather than cast.
 *
 * WHAT THIS PROTECTS IS THE PANEL, not an attacker: the server is this app's own, but a deployment
 * a version behind may not carry this route at all, and `response.json()` on its 404 is `{ error }`.
 * Reading it as a page would put `undefined` into a map. A row missing the facts the row draws is
 * dropped instead, which leaves the rest of a good list readable.
 */
export function readConversationFiles(value: unknown): ConversationFilesPage {
  if (typeof value !== "object" || value === null)
    return { files: [], truncated: false };
  const page = value as { files?: unknown; truncated?: unknown };
  const files = Array.isArray(page.files)
    ? page.files.flatMap((item) => {
        const file = readConversationFile(item);
        return file ? [file] : [];
      })
    : [];
  return { files, truncated: page.truncated === true };
}

function readConversationFile(value: unknown): ConversationFile | null {
  if (typeof value !== "object" || value === null) return null;
  const file = value as Partial<ConversationFile>;
  if (typeof file.id !== "string" || !file.id) return null;
  if (typeof file.name !== "string" || !file.name) return null;
  if (typeof file.size !== "number" || !Number.isFinite(file.size)) return null;
  if (typeof file.mimeType !== "string") return null;
  if (!isFileKind(file.kind)) return null;
  if (typeof file.sentAt !== "string") return null;
  const sender = readSender(file.sender);
  if (!sender) return null;
  return {
    id: file.id,
    name: file.name,
    size: file.size,
    mimeType: file.mimeType,
    kind: file.kind as FilePreviewKind,
    sentAt: file.sentAt,
    sender,
  };
}

function readSender(value: unknown): ConversationFileSender | null {
  if (typeof value !== "object" || value === null) return null;
  const sender = value as Partial<ConversationFileSender>;
  if (sender.kind !== "person" && sender.kind !== "agent") return null;
  if (typeof sender.name !== "string") return null;
  return { kind: sender.kind, name: sender.name };
}
