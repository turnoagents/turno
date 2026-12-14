import { describe, expect, test } from "bun:test";
import { readGrokSha256 } from "../src/agents/grok-sha";

/*
 * Where the server gets the hash it expects the installed `grok` to have.
 *
 * The image writes it beside the binary because a Dockerfile `ENV` cannot hold one value per
 * architecture, and a wrong hash is worse than none. A missing file is an empty answer, so the
 * caller treats "no hash" as "no xAI Plan" instead of throwing at start-up.
 */
describe("the grok binary hash", () => {
  test("the variable wins when the operator pinned its own build", () => {
    expect(
      readGrokSha256(
        { HERMES_GROK_SHA256: "abc123", HERMES_GROK_SHA256_FILE: "/x" },
        () => "from-file",
      ),
    ).toBe("abc123");
  });

  test("otherwise the file the build wrote, trimmed", () => {
    const seen: string[] = [];
    const value = readGrokSha256(
      { HERMES_GROK_SHA256_FILE: "/opt/turno/grok/grok.sha256" },
      (path) => {
        seen.push(path);
        return "  b702950a\n";
      },
    );
    expect(value).toBe("b702950a");
    expect(seen).toEqual(["/opt/turno/grok/grok.sha256"]);
  });

  test("no variable and no file is an empty answer, not a throw", () => {
    expect(readGrokSha256({})).toBe("");
    expect(
      readGrokSha256({ HERMES_GROK_SHA256_FILE: "/missing" }, () => {
        throw new Error("ENOENT");
      }),
    ).toBe("");
  });
});
