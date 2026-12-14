import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/*
 * THE APP SHOWS TURNO'S LINKS, NOT THE UPSTREAM PRODUCT'S (#360).
 *
 * A person following "See plans" from the Business dialog landed on OpenBot's page, and the
 * onboarding calendar was CopilotKit's sales agenda. This guard reads the shipped source, not the
 * tests, and fails if any of those addresses comes back.
 *
 * Comments are stripped before the check: a comment may explain where a link came from. Test files
 * and tests directories are skipped for the same reason. The new guard itself lives under
 * `app/tests`, so its own list of forbidden strings is not scanned.
 */

const ROOTS = [
  join(import.meta.dir, "..", "src"),
  join(import.meta.dir, "..", "..", "desktop", "src"),
  join(import.meta.dir, "..", "..", "shared"),
];

const SOURCE = /\.(ts|tsx|js|jsx|mjs|cjs|css|json|rs|toml|html|md)$/;
const SKIP_DIR = /(^|\/)(node_modules|dist|build|target|coverage|\.next)(\/|$)/;
const TEST_PATH = /(^|\/)(tests?|__tests__)(\/|$)|\.(test|spec)\./;

const FORBIDDEN = [
  { label: "OpenBot's site", pattern: /open\.bot/i },
  { label: "CopilotKit's site", pattern: /copilotkit\.ai/i },
  { label: "CopilotKit's Calendly", pattern: /calendly\.com\/d\//i },
  { label: "CopilotKit's repository", pattern: /github\.com\/CopilotKit/i },
  { label: "upstream attribution", pattern: /Powered by OpenBot/i },
];

/** Keeps the line numbers while removing comments: every removed character but `\n` is a space. */
function withoutComments(text: string, extension: string): string {
  let out = text.replace(/\/\*[\s\S]*?\*\//g, (comment) =>
    comment.replace(/[^\n]/g, " "),
  );
  if (extension === ".html" || extension === ".md") {
    out = out.replace(/<!--[\s\S]*?-->/g, (comment) =>
      comment.replace(/[^\n]/g, " "),
    );
  }
  if (
    extension === ".ts" ||
    extension === ".tsx" ||
    extension === ".js" ||
    extension === ".jsx" ||
    extension === ".mjs" ||
    extension === ".cjs" ||
    extension === ".rs" ||
    extension === ".css"
  ) {
    // Not `https://`: the `:` before the slashes is what tells a protocol from a comment.
    out = out
      .split("\n")
      .map((line) => line.replace(/(?<!:)\/\/.*$/, ""))
      .join("\n");
  }
  return out;
}

function filesUnder(directory: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    const key = path.replaceAll("\\", "/");
    if (SKIP_DIR.test(key)) continue;
    if (statSync(path).isDirectory()) {
      found.push(...filesUnder(path));
    } else if (SOURCE.test(entry)) {
      found.push(path);
    }
  }
  return found;
}

test("the shipped app, desktop and shared source name no upstream OpenBot or CopilotKit link", () => {
  const violations: string[] = [];
  for (const root of ROOTS) {
    for (const file of filesUnder(root)) {
      const key = file.replaceAll("\\", "/");
      if (TEST_PATH.test(key)) continue;
      const extension = file.slice(file.lastIndexOf("."));
      const text = withoutComments(readFileSync(file, "utf8"), extension);
      for (const line of text.split("\n")) {
        for (const forbidden of FORBIDDEN) {
          if (forbidden.pattern.test(line)) {
            violations.push(
              `${relative(join(import.meta.dir, "..", ".."), file)}: ${forbidden.label}: ${line.trim()}`,
            );
          }
        }
      }
    }
  }
  expect(violations).toEqual([]);
});
