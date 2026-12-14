import { describe, expect, test } from "bun:test";
import { waitingHomeEntries } from "../src/components/approvals/waiting";
import type { ActionKind, ApprovalInboxData } from "../src/lib/approvals";

/**
 * The Home's "Waiting for you" (#628).
 *
 * Three rows, questions first, and only the decision that is safe to take in passing. Sending,
 * paying and deleting for good are seen in the conversation, never decided from a collapsed row;
 * and no Bot id, actor id, grant or raw command reaches the text.
 */

type Question = ApprovalInboxData["questions"][number];
type Request = ApprovalInboxData["requests"][number];

const AGENT_ID = "agent-4f2c91d0-7d33-4f6e-9c51-2f8b6a1e0d44";
const AGENTS = [
  {
    id: AGENT_ID,
    name: "Rumo",
    avatarSeed: "turno2:circle:calm:none:teal",
    avatarImageUrl: null,
  },
];

/** The screen's own words: the key, with the pieces it was given. */
const t = (key: string, options?: Record<string, string | number>) => {
  let text = key;
  for (const [name, value] of Object.entries(options ?? {}))
    text = text.replace(`{{${name}}}`, String(value));
  return text;
};

const question = (id: string, channelId?: string): Question => ({
  id,
  botId: AGENT_ID,
  threadId: "thread-1",
  ...(channelId ? { channelId } : {}),
  question: "Qual planilha uso para o fechamento?",
  createdAt: new Date(Date.now() - 60_000).toISOString(),
});

const request = (
  id: string,
  options: {
    kind?: ActionKind;
    behaviour?: "ask" | "hand_off";
    toolRef?: string;
    scope?: string;
    args?: Record<string, unknown>;
  } = {},
): Request => ({
  id,
  status: "pending",
  createdAt: new Date(Date.now() - 10 * 60_000).toISOString(),
  action: {
    botId: AGENT_ID,
    toolRef: options.toolRef ?? "gmail/send_email",
    effect: "write",
    scope: options.scope ?? "gmail",
    threadId: "thread-1",
    args: options.args ?? {},
    target: null,
    policy: {
      behaviour: options.behaviour ?? "ask",
      source: "rule",
      reason: "Fora da pasta liberada",
      ...(options.kind ? { kind: options.kind } : {}),
    },
  },
});

function entries(requests: Request[], questions: Question[] = []) {
  return waitingHomeEntries({
    questions,
    requests,
    agents: AGENTS,
    channels: [{ id: "channel-1", threadId: "thread-1" }],
    t,
  });
}

describe("the Home's waiting rows", () => {
  test("questions come first, with the conversation they are answered in", () => {
    const [first] = entries([request("r1")], [question("q1", "channel-9")]);
    expect(first).toMatchObject({
      kind: "question",
      id: "q1",
      title: "Qual planilha uso para o fechamento?",
      channelId: "channel-9",
      primaryLabel: "Answer",
    });
  });

  test("a plain request offers Allow once, which is what the Home's Allow means", () => {
    const [plain] = entries([request("r1")]);
    expect(plain).toMatchObject({
      kind: "request",
      choice: "allow_once",
      primaryLabel: "Allow",
      channelId: "channel-1",
    });
  });

  test("sending, paying and deleting have no button on the Home (#628)", () => {
    for (const kind of ["sending", "payments", "deleting"] as const) {
      const [entry] = entries([request(`r-${kind}`, { kind })]);
      if (!entry) throw new Error(`no Home entry for ${kind}`);
      expect(entry.choice).toBeUndefined();
      expect(entry.primaryLabel).toBeUndefined();
      // The conversation is still one click away, and it is where the card says what it acts on.
      expect(entry.channelId).toBe("channel-1");
    }
  });

  test("a hand-off is claimed, not allowed", () => {
    const [entry] = entries([request("r1", { behaviour: "hand_off" })]);
    expect(entry).toMatchObject({ choice: "handled" });
  });

  test("a command says what it runs and where (#628 r2)", () => {
    const [entry] = entries([
      request("r1", {
        args: { command: "git log --oneline -5", cwd: "~/Projetos/site" },
      }),
    ]);
    expect(entry?.title).toContain("git log --oneline -5");
    expect(entry?.title).toContain("~/Projetos/site");
  });

  test("an email names its subject and who it goes to (#628 r2)", () => {
    const [entry] = entries([
      request("r1", {
        args: {
          to: "contador@empresa.com.br",
          subject: "Relatório de outubro",
        },
      }),
    ]);
    expect(entry?.title).toContain("Relatório de outubro");
    expect(entry?.title).toContain("contador@empresa.com.br");
  });

  test("only a request with nothing to name falls back to the action", () => {
    const [entry] = entries([request("r1")]);
    // The generic name, not a tool reference or a serialized argument.
    expect(entry?.title).not.toContain("gmail");
    expect(entry?.title).not.toContain("/");
  });

  test("no id or raw tool name reaches the text", () => {
    for (const entry of entries(
      [
        request("r1"),
        request("r2", { kind: "sending" }),
        request("r3", { behaviour: "hand_off" }),
      ],
      [question("q1", "channel-9")],
    )) {
      const text = `${entry.title} ${entry.detail}`;
      expect(text).not.toContain(AGENT_ID);
      expect(text).not.toMatch(/agent-[0-9a-z-]{6,}/i);
      expect(text).not.toContain("gmail/send_email");
      expect(text).not.toContain("toolRef");
    }
  });
});
