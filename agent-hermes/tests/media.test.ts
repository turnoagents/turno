import { describe, expect, test } from "bun:test";
import {
  extractMediaTags,
  MEDIA_PRODUCERS,
  MediaFilter,
  mayDeliverMedia,
} from "../src/media";

/*
 * The MEDIA: marker, ported from Hermes (MIT, gateway/run.py).
 *
 * The cases are the ones that decision exists for: a deliberate delivery is recognised, and a
 * sentence ABOUT the convention is not. Both must keep working, because the first is the feature and
 * the second is how a document explaining the feature does not deliver the example paths in it.
 */

describe("recognising a delivered file", () => {
  test("an absolute path with a known extension is found and removed from the text", () => {
    const result = extractMediaTags(
      "Here you go.\nMEDIA:/tmp/report.pdf\nEnjoy.",
    );
    expect(result.paths).toEqual(["/tmp/report.pdf"]);
    expect(result.text).toBe("Here you go.\n\nEnjoy.");
    expect(result.text).not.toContain("MEDIA:");
  });

  test("a home-relative path and a Windows path are recognised", () => {
    expect(extractMediaTags("MEDIA:~/out/chart.png").paths).toEqual([
      "~/out/chart.png",
    ]);
    expect(extractMediaTags("MEDIA:C:\\out\\chart.png").paths).toEqual([
      "C:\\out\\chart.png",
    ]);
  });

  test("two files in one answer are both found", () => {
    const result = extractMediaTags(
      "Two files: MEDIA:/a/one.pdf and MEDIA:/a/two.docx",
    );
    expect(result.paths).toEqual(["/a/one.pdf", "/a/two.docx"]);
    expect(result.text).not.toContain("MEDIA:");
  });

  test("a bare MEDIA: in prose is not a delivery", () => {
    const result = extractMediaTags(
      "Write MEDIA: followed by a path to deliver it.",
    );
    expect(result.paths).toEqual([]);
    expect(result.text).toBe("Write MEDIA: followed by a path to deliver it.");
  });

  test("a path with no extension is not a delivery", () => {
    expect(extractMediaTags("MEDIA:/tmp/notes").paths).toEqual([]);
  });

  test("a path with an unlisted extension is not a delivery", () => {
    expect(extractMediaTags("MEDIA:/tmp/thing.exe").paths).toEqual([]);
  });

  test("an example marker inside backticks is still text the model wrote", () => {
    /*
     * The STRIPPING is deliberately unconditional once the pattern matches: the marker is not
     * markup the person should read. What protects a documentation example is the producer
     * allowlist below, not this function — a file is only delivered when a producing tool emitted
     * it, so text that merely contains a marker is stripped and nothing else.
     */
    const result = extractMediaTags("Use `<MEDIA:/x.png>` like this.");
    expect(result.paths).toEqual(["/x.png"]);
  });
});

describe("which tools may deliver", () => {
  test("a media producer may", () => {
    for (const name of MEDIA_PRODUCERS)
      expect(mayDeliverMedia(name)).toBe(true);
  });

  test("a reader, a search or an unknown tool may not", () => {
    for (const name of [
      "read_file",
      "web_search",
      "bash",
      "list_dir",
      undefined,
    ])
      expect(mayDeliverMedia(name)).toBe(false);
  });
});

describe("the streaming filter", () => {
  /*
   * The case that makes a per-delta `replace` wrong: a model streams text in pieces that are not
   * aligned to the marker. These feed one character at a time, which is the worst case.
   */
  test("a marker split across deltas never reaches the person", () => {
    const filter = new MediaFilter();
    const input = "Here: MEDIA:/tmp/chart.png done.";
    let visible = "";
    for (const character of input) visible += filter.push(character);
    const end = filter.finish();
    visible += end.text;
    expect(visible).not.toContain("MEDIA:");
    expect(visible).not.toContain("/tmp/chart.png");
    expect(end.paths).toEqual(["/tmp/chart.png"]);
    expect(visible).toContain("Here:");
    expect(visible).toContain("done.");
  });

  test("two markers split arbitrarily are both found", () => {
    const filter = new MediaFilter();
    const input = "a MEDIA:/a/one.pdf b MEDIA:/b/two.docx c";
    const chunks = [input.slice(0, 7), input.slice(7, 19), input.slice(19)];
    let visible = "";
    for (const chunk of chunks) visible += filter.push(chunk);
    const end = filter.finish();
    visible += end.text;
    expect(end.paths).toEqual(["/a/one.pdf", "/b/two.docx"]);
    expect(visible).not.toContain("MEDIA:");
    expect(visible).not.toContain("one.pdf");
    expect(visible).toContain("a ");
    expect(visible).toContain(" c");
  });

  test("a short extension does not settle a marker that is still growing", () => {
    /*
     * FOUND BY STREAMING ONE CHARACTER AT A TIME. `MEDIA:/b/two.doc` is a complete match — `doc` is
     * a real extension — so the obvious filter strips it and records `two.doc`, then releases the
     * `x` that follows as prose. The person gets a link to a file that does not exist. A path is only
     * settled when whitespace ends it.
     */
    const filter = new MediaFilter();
    let visible = "";
    for (const character of "MEDIA:/b/two.docx and done")
      visible += filter.push(character);
    const end = filter.finish();
    expect(end.paths).toEqual(["/b/two.docx"]);
    expect(visible + end.text).not.toContain("two.doc");
  });

  test("ordinary prose is not delayed by more than a marker's own prefix", () => {
    const filter = new MediaFilter();
    expect(filter.push("The report is ready.")).toBe("The report is ready.");
  });

  test("a marker that never completes is eventually released as text", () => {
    const filter = new MediaFilter();
    // `MEDIA:` with no path and then a newline: the pattern cannot match, so it is prose.
    let visible = filter.push("MEDIA:\n");
    visible += filter.finish().text;
    expect(visible).toContain("MEDIA:");
  });
});
