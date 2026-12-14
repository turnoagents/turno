import { describe, expect, test } from "bun:test";
import {
  createOfficeSaveController,
  loadOfflineSnapshot,
  type OfflineQueueStorage,
} from "@/lib/office/offline-queue";
import type { OfficeContentSnapshot } from "@/lib/office/view";

/*
 * Sentinel attacks for task 100 (#359) on the client side.
 *
 * The offline queue is the last line of defence for an edit during a flaky
 * connection. These tests check that an edit is never dropped when a save is
 * already in flight or when the browser closes the editor.
 */

function memoryStorage(): OfflineQueueStorage & {
  map: Map<string, string>;
} {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

const documentSnapshot = (text: string): OfficeContentSnapshot =>
  ({
    kind: "docx",
    title: "Nota",
    html: `<p>${text}</p>`,
    blocks: [],
    wordCount: 1,
  }) as OfficeContentSnapshot;

describe("Sentinel 100 - offline queue during an in-flight save", () => {
  test("keeps an edit typed after the connection drops while a save is in flight", async () => {
    const storage = memoryStorage();
    const sent: string[] = [];
    let release!: () => void;
    let started!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const controller = createOfficeSaveController({
      docId: "sentinel100-inflight-success",
      initialVersion: 1,
      debounceMs: 5,
      storage,
      save: async (payload) => {
        const html =
          payload.snapshot.kind === "docx" ? payload.snapshot.html : "";
        sent.push(html);
        started();
        await gate;
        return { currentVersion: 2 };
      },
    });

    controller.schedule({
      snapshot: documentSnapshot("salvando agora"),
      summary: "primeira",
      title: "Nota",
    });
    const flushing = controller.flushNow();
    await startedPromise;

    // The browser goes offline and the person keeps typing.
    controller.schedule(
      {
        snapshot: documentSnapshot("editado offline"),
        summary: "segunda",
        title: "Nota",
      },
      { offline: true },
    );

    release();
    await flushing;

    const stored = loadOfflineSnapshot("sentinel100-inflight-success", storage);
    const preserved = stored?.snapshot ?? null;
    const lastSent = sent.at(-1);
    const preservedHtml =
      preserved?.kind === "docx" ? preserved.html : (lastSent ?? "");
    expect(preservedHtml).toContain("editado offline");
  });

  test("does not replace the newer offline edit with the failed in-flight snapshot", async () => {
    const storage = memoryStorage();
    const sent: string[] = [];
    let calls = 0;
    let release!: () => void;
    let started!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const controller = createOfficeSaveController({
      docId: "sentinel100-inflight-failure",
      initialVersion: 1,
      debounceMs: 5,
      storage,
      save: async (payload) => {
        const html =
          payload.snapshot.kind === "docx" ? payload.snapshot.html : "";
        sent.push(html);
        if (calls++ === 0) {
          started();
          await gate;
          throw new Error("connection lost");
        }
        return { currentVersion: 2 };
      },
    });

    controller.schedule({
      snapshot: documentSnapshot("salvando agora"),
      summary: "primeira",
      title: "Nota",
    });
    const flushing = controller.flushNow();
    await startedPromise;

    controller.schedule(
      {
        snapshot: documentSnapshot("editado offline"),
        summary: "segunda",
        title: "Nota",
      },
      { offline: true },
    );

    release();
    await flushing;

    const stored = loadOfflineSnapshot("sentinel100-inflight-failure", storage);
    const storedHtml =
      stored?.snapshot.kind === "docx" ? stored.snapshot.html : "";
    const preservedOffline =
      storedHtml.includes("editado offline") ||
      sent.some((html) => html.includes("editado offline"));
    expect(preservedOffline).toBe(true);
  });

  test("does not report a pending offline edit when storage refused it", () => {
    const storage = memoryStorage();
    const counts: number[] = [];
    const controller = createOfficeSaveController({
      docId: "sentinel100-too-large",
      initialVersion: 1,
      debounceMs: 5,
      storage,
      save: async () => ({ currentVersion: 2 }),
      onOfflineCount: (count) => counts.push(count),
    });

    const huge = "x".repeat(2 * 1024 * 1024 + 1024);
    controller.schedule(
      {
        snapshot: documentSnapshot(huge),
        summary: "grande",
        title: "Nota",
      },
      { offline: true },
    );

    const stored = loadOfflineSnapshot("sentinel100-too-large", storage);
    // Either the edit is safely stored, or the editor must not claim it is pending.
    expect(stored !== null || !counts.includes(1)).toBe(true);
  });

  test("dispose keeps the edit that was still waiting for the debounce", async () => {
    const storage = memoryStorage();
    const sent: string[] = [];
    const controller = createOfficeSaveController({
      docId: "sentinel100-dispose",
      initialVersion: 1,
      debounceMs: 5_000,
      storage,
      save: async (payload) => {
        sent.push(
          payload.snapshot.kind === "docx" ? payload.snapshot.html : "",
        );
        return { currentVersion: 2 };
      },
    });

    controller.schedule({
      snapshot: documentSnapshot("editado e saiu da tela"),
      summary: "saida",
      title: "Nota",
    });
    controller.dispose();
    await new Promise((resolve) => setTimeout(resolve, 20));

    const stored = loadOfflineSnapshot("sentinel100-dispose", storage);
    const kept =
      stored !== null || sent.some((html) => html.includes("saiu da tela"));
    expect(kept).toBe(true);
  });
});
