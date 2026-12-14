import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  isSkillRevisedPart,
  type SkillRevisedPart,
} from "@openbot/shared/skill-revised";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { toVisibleChatItems } from "@/components/channels/chat-messages";
import { SkillDiffRows } from "@/components/skills/skill-diff-rows";
import i18n from "@/i18n";
import { settleReactWork } from "./settle-react-work";

/**
 * SKILL-AUTO, the screen half: the part a turn carries, the projection that reads it, and the
 * comparison the line opens. The server's contract is `shared/skill-revised.ts`, imported here
 * rather than copied.
 */

const V4 = "a".repeat(64);
const V3 = "b".repeat(64);

const revision = (
  patch: Partial<Record<keyof SkillRevisedPart, unknown>> = {},
) =>
  ({
    type: "skill_revised",
    slug: "ciclo-de-entrega",
    title: "Ciclo de entrega",
    version: V4,
    previousVersion: V3,
    at: "2026-11-14T12:09:00.000Z",
    ...patch,
  }) as unknown as SkillRevisedPart;

beforeAll(async () => {
  GlobalRegistrator.register();
  await i18n.changeLanguage("pt-BR");
});
afterEach(cleanup);
afterAll(async () => {
  // `i18n` is shared by every file in the process: leaving it in Portuguese makes the next file's
  // English sentences unfindable.
  await i18n.changeLanguage("en");
  await settleReactWork();
  GlobalRegistrator.unregister();
});

test("a part names the revision, and a malformed one is dropped rather than drawn", () => {
  expect(isSkillRevisedPart(revision())).toBe(true);
  // The version the revision created: no previous text, and the line must still draw.
  expect(isSkillRevisedPart(revision({ previousVersion: null }))).toBe(true);
  for (const broken of [
    revision({ type: "file" }),
    revision({ slug: "" }),
    revision({ slug: 42 }),
    revision({ version: "" }),
    revision({ version: 4 }),
    revision({ previousVersion: 3 }),
    revision({ at: "not a date" }),
    revision({ title: undefined }),
    null,
    "skill_revised",
  ]) {
    expect(isSkillRevisedPart(broken)).toBe(false);
  }
});

test("a revision becomes one line in the transcript, below the files and above the words", () => {
  const message = {
    id: "turno-1",
    role: "assistant",
    content: [
      { type: "text", text: "Revisei a habilidade com o que aprendi ontem." },
      revision(),
    ],
  } as unknown as Message;
  const items = toVisibleChatItems([message]);
  expect(items.map((item) => item.kind)).toEqual(["skill_revised", "text"]);
  const line = items[0];
  if (line?.kind !== "skill_revised") throw new Error("not a revision line");
  expect(line.revisions).toEqual([revision()]);
});

test("a turn with two revisions draws two lines, in the order the message carries them", () => {
  const message = {
    id: "turno-2",
    role: "assistant",
    content: [
      revision({ slug: "a", title: "A" }),
      revision({ slug: "b", title: "B", version: "c".repeat(64) }),
    ],
  } as unknown as Message;
  const line = toVisibleChatItems([message])[0];
  if (line?.kind !== "skill_revised") throw new Error("not a revision line");
  expect(line.revisions.map((entry) => entry.slug)).toEqual(["a", "b"]);
});

test("the comparison marks removed lines red and added ones green, at the app's diff pattern", async () => {
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <SkillDiffRows
        after={"1. Confira a lista.\n2. Publique e avise o canal."}
        before={"1. Confira a lista.\n2. Publique."}
      />
    </QueryClientProvider>,
  );
  const removed = await view.findByText("2. Publique.");
  const added = view.getByText("2. Publique e avise o canal.");
  expect(removed.parentElement?.className).toContain("bg-red-500/10");
  expect(added.parentElement?.className).toContain("bg-emerald-500/10");
  // Unchanged lines keep the dimmed ink, and the counts are in the header.
  expect(view.getByText("1. Confira a lista.")).toBeTruthy();
  expect(view.getByText("+1")).toBeTruthy();
  expect(view.getByText("−1")).toBeTruthy();
  expect(view.getByText("Antes e depois desta revisão")).toBeTruthy();
});

test("a revision that created the skill shows everything as added", async () => {
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <SkillDiffRows after={"1. Confira a lista."} before={null} />
    </QueryClientProvider>,
  );
  expect(await view.findByText("Criada nesta revisão")).toBeTruthy();
  expect(view.getByText("+1")).toBeTruthy();
  expect(view.queryByText("−1")).toBeNull();
});

test("two identical versions say so instead of drawing an empty frame", async () => {
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <SkillDiffRows after={"Só isto."} before={"Só isto."} />
    </QueryClientProvider>,
  );
  expect(await view.findByText("Estas duas versões são iguais.")).toBeTruthy();
});
