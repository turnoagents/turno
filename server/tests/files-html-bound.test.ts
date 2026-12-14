import { describe, expect, test } from "bun:test";
import { boundHtml } from "../src/files/html-bound";

/*
 * The sanitizer that turns mammoth's output into something safe to put in a frame.
 *
 * Every test here is a payload, not a preference. Where a case looks odd — "the text survives but
 * the tag does not" — that is the contract: unknown markup is unwrapped, never trusted.
 */

describe("bounding an untrusted document", () => {
  test("a script is dropped with its contents", () => {
    const html = boundHtml(
      "<p>before</p><script>alert('x')</script><p>after</p>",
    );
    expect(html).toBe("<p>before</p><p>after</p>");
    expect(html).not.toContain("alert");
  });

  test("an event handler attribute is dropped but the element stays", () => {
    const html = boundHtml('<p onclick="steal()">text</p>');
    expect(html).toBe("<p>text</p>");
  });

  test("a javascript: link is dropped, the text survives", () => {
    const html = boundHtml('<a href="javascript:alert(1)">click</a>');
    expect(html).toBe("<a>click</a>");
  });

  test("a data: URL is dropped from an image", () => {
    const html = boundHtml(
      '<img src="data:text/html,<script>alert(1)</script>">',
    );
    expect(html).toBe("<img>");
  });

  test("an https link and a relative one are kept", () => {
    const html = boundHtml(
      '<a href="https://example.test/x">a</a> <a href="#top">b</a>',
    );
    expect(html).toContain('href="https://example.test/x"');
    expect(html).toContain('href="#top"');
  });

  test("an iframe and a style block are removed with their contents", () => {
    const html = boundHtml(
      '<style>body{display:none}</style><iframe src="https://evil.test"></iframe><p>ok</p>',
    );
    expect(html).toBe("<p>ok</p>");
  });

  test("an unknown tag is unwrapped, keeping its text", () => {
    expect(boundHtml("<marquee>hi</marquee>")).toBe("hi");
  });

  test("a nested script split by the parser is still caught", () => {
    /*
     * The case a hand-written regex gets wrong: the parser sees a script whose body is the text
     * `<script>alert(1)</script>`. Only a real parser gets this right, which is why one is used.
     */
    const html = boundHtml("<scr<script>ipt>alert(1)</scr</script>ipt>");
    expect(html).not.toContain("<script");
    expect(html.toLowerCase()).not.toContain("alert(1)</scr");
  });

  test("text is escaped, so a document cannot close a tag it did not open", () => {
    expect(boundHtml("&lt;b&gt;not bold&lt;/b&gt;")).toBe(
      "&lt;b&gt;not bold&lt;/b&gt;",
    );
  });

  test("a table keeps its structure and its spans", () => {
    const html = boundHtml(
      '<table><tr><th colspan="2">Head</th></tr><tr><td>1</td><td>2</td></tr></table>',
    );
    /*
     * `<tbody>` appears because the parser puts it there: an HTML5 parser always does, and this
     * output is rebuilt from the tree the parser made rather than from the string it was given.
     * That is the correct shape — it is what a browser would have built from the same input.
     */
    expect(html).toBe(
      '<table><tbody><tr><th colspan="2">Head</th></tr><tr><td>1</td><td>2</td></tr></tbody></table>',
    );
  });

  test("class and style are dropped: mammoth emits neither and both can carry a payload", () => {
    const html = boundHtml(
      '<p class="x" style="background:url(javascript:1)">t</p>',
    );
    expect(html).toBe("<p>t</p>");
  });

  test("svg is dropped whole, because it can carry script", () => {
    const html = boundHtml("<svg><script>alert(1)</script></svg><p>ok</p>");
    expect(html).toBe("<p>ok</p>");
  });
});
