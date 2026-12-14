/**
 * A quoted reply — the app's way in, and nothing more (#474).
 *
 * The function itself lives in `shared/quote.ts`, because the server cuts the same markers out of the
 * preview, the search index and the rail, and two copies of a marker format is how one of them ends
 * up printing it. This module is the app's import path, so screens say `@/lib/channels/quote` and get
 * the one implementation.
 */
export {
  QUOTE_END,
  QUOTE_MARK,
  splitQuote,
  withoutQuote,
  withQuote,
} from "@openbot/shared/quote";
