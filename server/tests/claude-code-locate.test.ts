import { expect, test } from "bun:test";
import { join } from "node:path";
import { locateClaudeCode } from "../src/agents/claude-code-locate";

const home = "/Users/someone";
const name = process.platform === "win32" ? "claude.exe" : "claude";

test("the operator's path wins", () => {
  expect(
    locateClaudeCode(
      { HERMES_CLAUDE_CODE_EXECUTABLE: " /opt/claude/bin/claude " },
      home,
      () => false,
    ),
  ).toBe("/opt/claude/bin/claude");
});

test("without one, the native installer's ~/.local/bin is found", () => {
  const installed = join(home, ".local", "bin", name);
  expect(
    locateClaudeCode({ PATH: "/usr/bin" }, home, (path) => path === installed),
  ).toBe(installed);
});

test("then any directory on PATH", () => {
  const onPath = join("/some/tools", name);
  expect(
    locateClaudeCode(
      {
        PATH: ["/usr/bin", "/some/tools"].join(
          process.platform === "win32" ? ";" : ":",
        ),
      },
      home,
      (path) => path === onPath,
    ),
  ).toBe(onPath);
});

test("nothing installed reads as not installed", () => {
  expect(locateClaudeCode({ PATH: "/usr/bin" }, home, () => false)).toBe("");
});
