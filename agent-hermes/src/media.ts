/**
 * The `MEDIA:` marker: how a Hermes tool says "this file is for the person".
 *
 * PORTED FROM HERMES (MIT), `gateway/run.py`. The rule is theirs, not invented here, because a
 * runtime that prints a marker expects the thing reading it to follow the same convention. What was
 * ported is the shape of the recogniser and the idea of a producer allowlist; nothing else was
 * copied, and the code below is written against our own types.
 *
 * WHY THE EXTENSION IS PART OF THE REGEX. A bare `MEDIA:` in prose — documentation, a log line, a
 * search result quoting this very convention — must never become a delivered file. Anchoring on a
 * known extension is what tells a deliberate delivery from a sentence about one. A file whose type
 * is not on the list is simply not delivered this way; `share_file` is the tool for anything else.
 *
 * WHY A PRODUCER ALLOWLIST ON TOP. Even an extension-anchored tag is still text the model can write,
 * and a model that echoed "MEDIA:/etc/passwd.png" from somewhere would otherwise be handing the
 * person a server file. Only the tools that exist to produce a file are trusted to emit one.
 */

/**
 * Tools whose output may carry a `MEDIA:` tag on to the person.
 *
 * Deliberately short. A tool that reads files, lists directories or quotes content is NOT here: its
 * output is somebody else's text, and a marker inside it is data, not an instruction.
 */
export const MEDIA_PRODUCERS: ReadonlySet<string> = new Set([
  "text_to_speech",
  "text_to_speech_tool",
  "image_generate",
]);

/**
 * The same convention, extended to the file types this product shows in a panel.
 *
 * The extension list is the one place a delivery is recognised, so it is a positive list: a type
 * absent from it can still reach the person through `share_file`, which checks bytes rather than a
 * name, but a model cannot smuggle an arbitrary path through this marker.
 */
const MEDIA_PATTERN = new RegExp(
  String.raw`MEDIA:((?:[A-Za-z]:[/\\]|/|~/)\S+\.(?:` +
    [
      // Images
      "png",
      "jpe?g",
      "gif",
      "webp",
      "svg",
      "bmp",
      "avif",
      // Video
      "mp4",
      "mov",
      "avi",
      "mkv",
      "webm",
      "m4v",
      // Audio
      "ogg",
      "opus",
      "mp3",
      "wav",
      "m4a",
      "aac",
      "flac",
      // Documents. The `x?` forms come first so the longest form wins: `docx` must not be matched as
      // `doc` with an `x` left over, which is what a character-by-character stream exposed.
      "epub",
      "pdf",
      "docx?",
      "xlsx?",
      "pptx?",
      "csv",
      "md",
      "html?",
      "txt",
      // Code and plain text worth opening rather than downloading
      "json",
      "ya?ml",
      "tsx?",
      "jsx?",
      "py",
      "sql",
      "sh",
      "log",
      // Archives
      "zip",
      "rar",
      "7z",
      "apk",
      "ipa",
    ].join("|") +
    "))",
  "gi",
);

/** One file a run delivered, as the bridge found it. */
export type MediaTag = {
  /** The path exactly as the marker wrote it, which may start with `~/`. */
  path: string;
  /** The text with this marker removed, so it never reaches the person as prose. */
  remainder: string;
};

/**
 * Every marker in one piece of text, and the text with all of them removed.
 *
 * Reports all of them rather than the first, because a run that produced two files meant both: the
 * Hermes rule is a `finditer`, and taking one would silently drop the other.
 */
export function extractMediaTags(text: string): {
  paths: string[];
  text: string;
} {
  const paths: string[] = [];
  // `matchAll` on a global regex, rebuilt each call so `lastIndex` cannot leak between runs.
  const pattern = new RegExp(MEDIA_PATTERN.source, MEDIA_PATTERN.flags);
  for (const match of text.matchAll(pattern)) {
    const path = match[1];
    if (path) paths.push(path);
  }
  const stripped =
    paths.length === 0
      ? text
      : text.replace(pattern, "").replace(/[ \t]+\n/g, "\n");
  return { paths, text: stripped };
}

/** Whether this tool's output may be trusted to carry a marker to the person. */
export function mayDeliverMedia(toolName: string | undefined): boolean {
  return toolName !== undefined && MEDIA_PRODUCERS.has(toolName);
}

/**
 * A text stream with the `MEDIA:` markers taken out, safely across chunk boundaries.
 *
 * WHY THIS IS NOT JUST `replace` ON EACH DELTA. A model streams text in pieces, and the pieces are
 * not aligned to anything: `MEDIA:/tmp/a.pdf` can arrive as `"MEDIA:/tm"`, `"p/a.pd"`, `"f"`. A
 * per-delta replace finds nothing in all three and lets the marker through to the person as prose,
 * which is exactly the broken output this exists to avoid.
 *
 * The filter therefore holds back a tail that could still turn out to be the start of a marker, and
 * releases it as soon as the answer is knowable. The tail it holds is bounded by the longest text
 * that can still be a prefix of `MEDIA:` plus a path — in practice a few characters, because a
 * marker either matches the pattern quickly or has already failed to.
 *
 * The cost is a few characters of latency on the stream, which a person does not perceive, in
 * exchange for never showing them `MEDIA:` or a half-eaten one.
 */
export class MediaFilter {
  /** The tail withheld from the last flush: text that may be the beginning of a marker. */
  #tail = "";
  readonly #paths: string[] = [];

  /** Feed one delta; get back the text safe to show now (possibly empty). */
  push(delta: string): string {
    if (delta.length === 0) return "";
    const combined = this.#tail + delta;
    /*
     * NOTHING IS SETTLED UNTIL THE PATH ENDS.
     *
     * The obvious implementation strips any marker the pattern matches and holds a partial marker
     * word. That is wrong, and a character-by-character stream proves it: `MEDIA:/b/two.doc` matches
     * — `doc` is a real extension — so the marker is stripped and recorded as `two.doc`, and the `x`
     * that arrives next is released as prose. The person gets a file called `two.doc` that does not
     * exist.
     *
     * A path ends at whitespace. So a marker still followed by non-whitespace may still be growing,
     * and everything from it onward is withheld until that changes. Markers before it are settled and
     * are stripped and recorded now.
     */
    let holdFrom = combined.length;
    const lastMarker = combined.lastIndexOf(MARKER);
    if (
      lastMarker !== -1 &&
      !/\s/.test(combined.slice(lastMarker + MARKER.length))
    )
      holdFrom = lastMarker;
    // A marker word still arriving ("MED", "MEDI") has to wait too.
    for (
      let length = Math.min(MARKER.length - 1, combined.length);
      length > 0;
      length -= 1
    ) {
      if (MARKER.startsWith(combined.slice(combined.length - length))) {
        holdFrom = Math.min(holdFrom, combined.length - length);
        break;
      }
    }

    const releasable = combined.slice(0, holdFrom);
    this.#tail = combined.slice(holdFrom);
    const stripped = extractMediaTags(releasable);
    for (const path of stripped.paths) this.#paths.push(path);
    return stripped.text;
  }

  /**
   * Whether this delta may contain a marker at all, for the producer check the caller does first.
   * A run whose tool is not a media producer never calls {@link push}.
   */

  /** What has been found so far, without settling the tail. */
  peek(): readonly string[] {
    return [...this.#paths];
  }

  /** Close the stream: whatever is left, plus every path found. */
  finish(): { text: string; paths: string[] } {
    const rest = this.#tail;
    this.#tail = "";
    const { paths, text } = extractMediaTags(rest);
    this.#paths.push(...paths);
    return { text, paths: [...this.#paths] };
  }
}

const MARKER = "MEDIA:";
