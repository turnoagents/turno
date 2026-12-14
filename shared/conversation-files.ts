/**
 * The files of one conversation, as the sidebar's Files tab reads them.
 *
 * THE SERVER OWNS THIS SHAPE, and it is one list rather than two sources on screen. A person's upload
 * and a Bot's delivery both end up as an `attachments` row on the conversation, and the panel used to
 * show neither: it showed the Bot's whole workspace, which on a team deployment is every clone on the
 * machine, with duplicate names and nothing about the conversation in it.
 *
 * WHO SENT IT IS A KIND AND A NAME, not a user id. The list only ever prints the name beside the
 * file; a screen that also received ids would be tempted to link to profiles the file has nothing to
 * do with. `agent` is the Bot that delivered the file, by the name it had when the list was read.
 */

import type { FilePreviewKind } from "./delivered-file";

/** Who put the file in the conversation: one of its people, or the Bot answering in it. */
export type ConversationFileSender = {
  kind: "person" | "agent";
  /**
   * A person's display name, or the Bot's name. Empty when the row no longer resolves — the Bot was
   * deleted, or the person was removed — and the screen says "Bot" or "Someone" in the reader's own
   * language rather than a server word.
   */
  name: string;
};

/** One file of a conversation. */
export type ConversationFile = {
  /** The attachment row, which is also what the download and preview routes take. */
  id: string;
  name: string;
  /** Bytes, as stored. */
  size: number;
  mimeType: string;
  /** What to draw and call it, judged by the server from the stored type and the name. */
  kind: FilePreviewKind;
  /** When it was sent, ISO-8601. Staged uploads never appear here. */
  sentAt: string;
  sender: ConversationFileSender;
};

/** What `GET /api/channels/:channelId/files` answers. */
export type ConversationFilesPage = {
  files: ConversationFile[];
  /**
   * True when the conversation holds more files than one page carries. The tab says so instead of
   * pretending the list is complete.
   */
  truncated: boolean;
};
