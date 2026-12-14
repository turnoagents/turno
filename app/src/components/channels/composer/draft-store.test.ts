import { describe, expect, test } from "bun:test";
import { chip, text } from "prompt-area/helpers";
import { loadDraft, saveDraft } from "./draft-store";

describe("draft-store", () => {
  test("keeps a half-written message per conversation and drops it once empty", () => {
    saveDraft("canal-a", [text("meio escrito ")]);
    saveDraft("canal-b", [text("outro")]);
    expect(loadDraft("canal-a")).toEqual([text("meio escrito ")]);
    expect(loadDraft("canal-b")).toEqual([text("outro")]);

    saveDraft("canal-a", [text("   ")]);
    expect(loadDraft("canal-a")).toBeNull();
    expect(loadDraft("canal-b")).toEqual([text("outro")]);
  });

  test("a chip alone is a draft; no conversation means nothing is kept", () => {
    const mention = chip({
      trigger: "@",
      value: "agente-1",
      displayText: "Pixel",
    });
    saveDraft("canal-c", [mention]);
    expect(loadDraft("canal-c")).toEqual([mention]);

    saveDraft(undefined, [text("sem canal")]);
    expect(loadDraft(undefined)).toBeNull();
  });
});
