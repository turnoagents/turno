import { describe, expect, test } from "bun:test";
import { asHostAccessDesktopResult } from "../src/host-access/schema";

describe("host access schema", () => {
  test("folder grant results keep the id, the display name and the real root", () => {
    expect(
      asHostAccessDesktopResult({
        operationId: "operation-1",
        ok: true,
        grant: {
          grantId: "grant-1",
          displayName: "Project",
          root: "/Users/me/Project",
          writable: true,
        },
      }),
    ).toEqual({
      operationId: "operation-1",
      ok: true,
      grant: {
        grantId: "grant-1",
        displayName: "Project",
        root: "/Users/me/Project",
      },
    });
  });

  test("an older desktop without a root is still a valid grant", () => {
    expect(
      asHostAccessDesktopResult({
        operationId: "operation-1",
        ok: true,
        grant: { grantId: "grant-1", displayName: "Project" },
      }),
    ).toEqual({
      operationId: "operation-1",
      ok: true,
      grant: { grantId: "grant-1", displayName: "Project" },
    });
  });
});
