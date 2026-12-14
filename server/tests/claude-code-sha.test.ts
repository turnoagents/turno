import { describe, expect, test } from "bun:test";
import { readClaudeCodeSha256 } from "../src/agents/claude-code-sha";

/**
 * Which hash the engine checks the Claude Code binary against.
 *
 * THE DEFECT THIS COVERS, measured on the built image: the `ENV` carried the executable and the ACP
 * command but not `HERMES_CLAUDE_CODE_SHA256`, because the hash is per architecture and a Dockerfile
 * cannot hold one value per `TARGETARCH`. The binary was in the image, correct and executable, and
 * the server still treated the Claude Plan as not installed — the route was not even mounted, and
 * the screen would have said "O Claude Code não está instalado neste computador" on an image that
 * had it. So the image writes the hash beside the binary, and this reads it.
 */

const HASH = "0dc4f4a9a165fc60746d7ae8489712e5fc352f1e7ad4eb22e7141bd0812eb0cf";

describe("the Claude Code hash", () => {
  test("the operator's variable wins over the file", () => {
    expect(
      readClaudeCodeSha256(
        {
          HERMES_CLAUDE_CODE_SHA256: HASH,
          HERMES_CLAUDE_CODE_SHA256_FILE:
            "/opt/turno/claude/claude-code.sha256",
        },
        () => "aaa\n",
      ),
    ).toBe(HASH);
  });

  test("without the variable it reads the file the build wrote", () => {
    expect(
      readClaudeCodeSha256(
        {
          HERMES_CLAUDE_CODE_SHA256: "  ",
          HERMES_CLAUDE_CODE_SHA256_FILE:
            "/opt/turno/claude/claude-code.sha256",
        },
        (path) => {
          expect(path).toBe("/opt/turno/claude/claude-code.sha256");
          return `${HASH}\n`;
        },
      ),
    ).toBe(HASH);
  });

  test("no variable, no file named, and a missing file are all empty, never a throw", () => {
    // Empty is what the caller reads as "no Claude Plan", which is the honest state; a throw here
    // would take the whole server down for an image built without the plan.
    expect(readClaudeCodeSha256({})).toBe("");
    expect(readClaudeCodeSha256({ HERMES_CLAUDE_CODE_SHA256_FILE: "" })).toBe(
      "",
    );
    expect(
      readClaudeCodeSha256(
        { HERMES_CLAUDE_CODE_SHA256_FILE: "/nowhere" },
        () => {
          throw new Error("ENOENT");
        },
      ),
    ).toBe("");
  });
});
