import { describe, expect, test } from "bun:test";
import {
  attachesPaste,
  isPastedText,
  keepPastedText,
  pastedTextFile,
  pastedTextOfFile,
  pastesOn,
  readPastedText,
} from "@/components/channels/composer/pasted-text";
import { shouldClaimPaste } from "@/lib/channels/attachments";
import type { Attachment } from "@/lib/turno-chat";

const PASTE_THRESHOLD = 4_000;

describe("long paste attachment (#3234)", () => {
  test("short pastes stay typed, long pastes become Pasted text.txt", () => {
    const short = "a".repeat(PASTE_THRESHOLD - 1);
    const long = "a".repeat(PASTE_THRESHOLD);

    expect(
      attachesPaste({
        text: short,
        canAttach: true,
        alreadyStaged: 0,
        readsWhole: true,
      }),
    ).toBe(false);

    expect(
      attachesPaste({
        text: long,
        canAttach: true,
        alreadyStaged: 0,
        readsWhole: true,
      }),
    ).toBe(true);

    // Whitespace-only is never attached
    expect(
      attachesPaste({
        text: " ".repeat(PASTE_THRESHOLD + 50),
        canAttach: true,
        alreadyStaged: 0,
        readsWhole: true,
      }),
    ).toBe(false);

    // Disabled/no-attach box stays typed
    expect(
      attachesPaste({
        text: long,
        canAttach: false,
        alreadyStaged: 0,
        readsWhole: true,
      }),
    ).toBe(false);
  });

  test("pastedTextFile preserves text across withMediaTypeOnly copy and readPastedText", async () => {
    const body = "line 1\n".repeat(1000);
    const file = pastedTextFile(body, 1);
    expect(file.name).toBe("Pasted text.txt");
    expect(pastedTextFile(body, 2).name).toBe("Pasted text 2.txt");
    expect(pastedTextOfFile(file)).toBe(body);

    const copy = keepPastedText(
      file,
      new File([file], file.name, { type: "text/plain" }),
    );
    expect(pastedTextOfFile(copy)).toBe(body);

    const attachment = {
      id: "att-1",
      type: "document",
      filename: "Pasted text.txt",
      status: "ready",
      source: { type: "url", value: "/api/attachments/1" },
      metadata: { pastedText: body },
    } as unknown as Attachment;

    expect(isPastedText(attachment)).toBe(true);
    expect(pastesOn([attachment])).toBe(1);
    expect(await readPastedText(attachment)).toBe(body);
  });
});

describe("paste/drop file rules (#3295)", () => {
  test("shouldClaimPaste claims files copied from Finder/Explorer with filename or file:// path in text/plain", () => {
    expect(
      shouldClaimPaste({
        kinds: ["pdf"],
        plainText: "q3-report.pdf",
        names: ["q3-report.pdf"],
      }),
    ).toBe(true);

    expect(
      shouldClaimPaste({
        kinds: ["pdf"],
        plainText: "/Users/sam/Desktop/q3-report.pdf",
        names: ["q3-report.pdf"],
      }),
    ).toBe(true);

    expect(
      shouldClaimPaste({
        kinds: ["pdf"],
        plainText: "file:///Users/sam/q3%20report.pdf",
        names: ["q3 report.pdf"],
      }),
    ).toBe(true);
  });

  test("shouldClaimPaste claims copied image accompanied by its URL, but keeps spreadsheet cell text", () => {
    expect(
      shouldClaimPaste({
        kinds: ["image"],
        plainText: "https://cdn.example.com/photo.png",
        names: ["photo.png"],
      }),
    ).toBe(true);

    // Spreadsheet cell text still wins over accompanying image
    expect(
      shouldClaimPaste({
        kinds: ["image"],
        plainText: "Revenue\t$12,400",
        names: ["image.png"],
      }),
    ).toBe(false);
  });
});
