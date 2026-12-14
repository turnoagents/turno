/**
 * WHAT EACH VENDORED MARK LOOKS LIKE, worked out from the files in `shared/marks` and written down
 * here (#401).
 *
 * The marks used to be inlined as data URIs, so `BrandMark` could read the drawing itself to decide
 * how to draw it: a one-colour mark (`currentColor`) becomes a mask in the text colour, and a disc
 * that already fills its square takes no white tile. The marks are now plain files the browser
 * fetches only when a row draws one, and a URL cannot be read synchronously, so the two answers live
 * here, per mark id.
 *
 * `app/tests/marks-traits.test.ts` recomputes both lists from the files and fails when this file
 * disagrees, so a new or redrawn mark cannot ship with the wrong answer. To refresh the lists, run
 * that test: it prints the two arrays it expects.
 */

/** Marks drawn in ONE colour the page decides: they take the text colour, with no tile. */
export const MONOCHROME_MARKS: ReadonlySet<string> = new Set([
  "ai21",
  "alibabacloud",
  "anthropic",
  "antigravity",
  "arcee",
  "claude",
  "exa",
  "gmicloud",
  "google",
  "groq",
  "inception",
  "kilocode",
  "mastra",
  "nebius",
  "ollama",
  "openai",
  "opencode",
  "openrouter",
  "stepfun",
  "tailscale",
  "upstage",
  "vercel",
  "xai",
  "xiaomimimo",
  "zai",
]);

/**
 * Marks that cover their whole square with their own ground — a filled disc or a tile: a tile
 * behind them would show as a frame.
 */
export const OWN_GROUND_MARKS: ReadonlySet<string> = new Set([
  "canva",
  "commandcode",
  "digitalocean",
  "okta",
  "picsart",
  "stepfun",
  "telegram",
  "ticktick",
  "vercel",
  "whatsapp",
]);

/** The file a mark id is read from: two ids are the same artwork under another name. */
export function markFileId(id: string): string {
  return id === "github-mcp" ? "github" : id === "gmail-mcp" ? "gmail" : id;
}
