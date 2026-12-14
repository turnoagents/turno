import i18n from "@/i18n";

/**
 * The summaries of the free part of the catalogue: one sentence per app, in the interface's language.
 *
 * This file used to draw the whole list too (`FreeAppsList`, `OptionalAppsList`), with a generic
 * icon per app. Nothing rendered them any more — Connections and the Plugins pages draw their own
 * rows with the app's official mark (`VendorMark`) — so they were deleted (#293) and what is left
 * is the one thing still read: the sentence.
 */
export const FREE = [
  {
    key: "github-mcp",
    summary: "Work with your repositories.",
  },
  { key: "bling", summary: "Access your business data." },
  { key: "hubspot", summary: "Access your customer records." },
  { key: "canva", summary: "Access your designs." },
  { key: "linear", summary: "Manage projects and tasks." },
  { key: "monday", summary: "Manage boards and tasks." },
  { key: "pipedrive", summary: "Manage your sales pipeline." },
  { key: "gmail-mcp", summary: "Read your email." },
  { key: "google-calendar", summary: "Read your calendar." },
  {
    key: "google-sheets",
    summary: "Read your spreadsheets.",
  },
  {
    key: "parallel",
    summary: "Web search with Parallel's free tier.",
  },
  {
    key: "exa",
    summary: "Web search with Exa's free tier.",
  },
  {
    key: "firecrawl",
    summary: "Page reading and extraction with Firecrawl's free tier.",
  },
  {
    key: "google-drive",
    summary: "Read Drive files as you.",
  },
  {
    key: "notion",
    summary: "Read and write Notion as you.",
  },
  {
    key: "routines",
    summary: "Scheduled work and triggers that run without you.",
  },
] as const;

/** The Portuguese sentence for a catalogue app we know, or the server's own words. */
export function freeAppSummary(key: string, fallback: string): string {
  const entry = FREE.find((item) => item.key === key);
  return entry ? i18n.t(entry.summary) : i18n.t(fallback);
}
