import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

/*
 * WHAT KEEPS THE MAIN SCRIPT SMALL (#401). The main script was 7.3 MB (2.5 MB gzip) and is read
 * before the sign-in screen draws. These are the lines that took it under 1 MB gzip; each test fails
 * when one of them is undone.
 */
const read = (file: string) =>
  readFileSync(path.join(import.meta.dir, "..", file), "utf8");

test("the brand marks are URLs, never inlined into the script", () => {
  for (const file of ["src/lib/marks.ts", "src/lib/marks-dark-files.ts"]) {
    const source = read(file);
    expect(source).toContain('query: "?url"');
    expect(source).not.toContain("?inline");
  }
  // Vite would still inline every mark under 4 kB without this.
  expect(read("vite.config.ts")).toMatch(
    /assetsInlineLimit:[\s\S]*\/shared\/marks\/[\s\S]*false/,
  );
});

test("the computer pane, with the terminal, loads when it opens", () => {
  const source = read("src/components/computer/computer-pane.tsx");
  expect(source).not.toMatch(
    /^import\s[^;]*from\s+["']@\/components\/computer\/computer-panel["']/m,
  );
  expect(source).toContain('import("@/components/computer/computer-panel")');
});

test("one copy of Shiki: every `shiki` import resolves where @streamdown/code finds it", () => {
  const config = read("vite.config.ts");
  expect(config).toContain("function oneShiki()");
  expect(config).toMatch(/plugins:\s*\[[\s\S]*oneShiki\(\)[\s\S]*\]/);
});
