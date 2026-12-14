import { renderCommits, resetRenderCommits } from "./transcript-perf-devtools";
import type { Message, ToolCall } from "@ag-ui/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Profiler, useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TurnoChatProvider } from "@/lib/turno-chat";

/**
 * The real conversation, mounted outside the app, to measure what drawing a turn costs (#671).
 *
 * The component is the app's own `ChatTranscript`, with the providers the screen gives it; only the
 * data is false. The page plays the channel's part: it hands the transcript a growing list of
 * messages, a tool call that starts and finishes, and a reply being written, frame by frame, and
 * records what the browser did with it.
 *
 * Served at http://openbot.test/?scenario=S2&theme=light. `window.__perf.run(name)` plays a script
 * and answers with the metrics, which transcript-perf.test.tsx writes down.
 */

declare const __PERF_PROFILER__: boolean;

/** Whether this bundle was built for profiling, which is the only build that reports commits. */
const PROFILER =
  typeof __PERF_PROFILER__ !== "undefined" && Boolean(__PERF_PROFILER__);

type ProfileCommit = {
  id: string;
  phase: string;
  /** What this commit's tree took to render, from React's own measurement. */
  actual: number;
  /** What the same tree would take if everything in it rendered. */
  base: number;
  /** From the page clock, so it lines up with the frames and the phases. */
  at: number;
};

type Phase =
  | "setup"
  | "historico"
  | "pronto"
  | "ferramentas"
  | "texto"
  | "rolagem"
  | "fim";

type Commit = {
  phase: Phase;
  /** From the render starting to the DOM being mutated: what a chunk costs before paint. */
  ms: number;
  at: number;
};

type Metrics = {
  frames: { t: number; dt: number; phase: Phase }[];
  commits: Commit[];
  longTasks: { start: number; duration: number }[];
  shifts: { t: number; value: number; nodes: string[] }[];
  loaf: {
    start: number;
    duration: number;
    blocking: number;
    styleLayout: number;
    scripts: { invoker: string; source: string; duration: number }[];
  }[];
  /** Layout reads forced, per phase: how many and how long they took together. */
  layoutReads: Record<string, { count: number; ms: number }>;
  /** Writes to `scrollTop`, per phase. */
  scrollWrites: Record<string, number>;
  phases: { phase: Phase; at: number }[];
  /** One entry per render of the transcript's owner: what a stream event costs, in renders. */
  renders: { at: number; phase: Phase }[];
  rows: number;
  /** What the scrolling viewport's mask actually resolved to: the A/B's proof, not its claim. */
  mask: {
    maskImage: string;
    webkitMaskImage: string;
    animationName: string;
    animationTimeline: string;
  };
  /** React's own commits, one per tree render: filled only by a profiling bundle. */
  profile: ProfileCommit[];
  /** Which component ran, from the DevTools hook: only in a profiling bundle. */
  components: {
    total: Record<string, number>;
    byPhase: Record<string, Record<string, number>>;
  };
};

const metrics: Metrics = {
  frames: [],
  commits: [],
  longTasks: [],
  shifts: [],
  loaf: [],
  layoutReads: {},
  scrollWrites: {},
  phases: [],
  renders: [],
  rows: 0,
  profile: [],
  components: { total: {}, byPhase: {} },
  mask: {
    maskImage: "",
    webkitMaskImage: "",
    animationName: "",
    animationTimeline: "",
  },
};

const profile: ProfileCommit[] = [];

function onProfile(
  id: string,
  phase: string,
  actual: number,
  base: number,
  _start: number,
  _commit: number,
) {
  profile.push({ id, phase, actual, base, at: performance.now() - started });
}

let phase: Phase = "setup";
const started = performance.now();
const clock = () => performance.now() - started;

function setPhase(next: Phase) {
  // What the phase leaving spent is banked under its own name, not the next one's.
  bankReads();
  phase = next;
  metrics.phases.push({ phase: next, at: clock() });
}

const frame = () =>
  new Promise((done) => requestAnimationFrame(() => done(null)));
async function frames(count: number) {
  for (let index = 0; index < count; index += 1) await frame();
}

/* Counters for the reads a layout has to answer. Wrapped, never replaced: the value is the real one. */
const reads = { count: 0, ms: 0 };
{
  const rect = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function (this: Element): DOMRect {
    const at = performance.now();
    const value = rect.call(this);
    reads.count += 1;
    reads.ms += performance.now() - at;
    return value;
  };
  for (const name of ["scrollHeight", "clientHeight"] as const) {
    const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, name);
    if (!descriptor?.get) continue;
    Object.defineProperty(Element.prototype, name, {
      configurable: true,
      get(this: Element) {
        reads.count += 1;
        return descriptor.get?.call(this);
      },
    });
  }
  const top = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
  if (top?.get && top.set) {
    Object.defineProperty(Element.prototype, "scrollTop", {
      configurable: true,
      get(this: Element) {
        reads.count += 1;
        return top.get?.call(this);
      },
      set(this: Element, value: number) {
        metrics.scrollWrites[phase] = (metrics.scrollWrites[phase] ?? 0) + 1;
        top.set?.call(this, value);
      },
    });
  }
}

let bankedReads = 0;
let bankedMs = 0;
/** What a phase spent is banked under that phase before the next one starts. */
function bankReads() {
  const entry = metrics.layoutReads[phase] ?? { count: 0, ms: 0 };
  entry.count += reads.count - bankedReads;
  entry.ms += reads.ms - bankedMs;
  metrics.layoutReads[phase] = entry;
  bankedReads = reads.count;
  bankedMs = reads.ms;
}

/* The gap between one frame and the next is what a person sees as smoothness. */
{
  let last = performance.now();
  const tick = (at: number) => {
    metrics.frames.push({ t: at - started, dt: at - last, phase });
    last = at;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

function observe(type: string, run: (entry: PerformanceEntry) => void) {
  try {
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) run(entry);
    });
    observer.observe({ type, buffered: true } as PerformanceObserverInit);
  } catch {
    /* WebKit has neither longtask nor long-animation-frame; the frames tell the same story. */
  }
}

observe("longtask", (entry) =>
  metrics.longTasks.push({
    start: entry.startTime - started,
    duration: entry.duration,
  }),
);
observe("layout-shift", (entry) => {
  const shift = entry as PerformanceEntry & {
    value: number;
    hadRecentInput: boolean;
    sources?: { node?: Node }[];
  };
  if (shift.hadRecentInput) return;
  metrics.shifts.push({
    t: shift.startTime - started,
    value: shift.value,
    nodes: (shift.sources ?? [])
      .map((source) => source.node?.nodeName ?? "?")
      .slice(0, 4),
  });
});
observe("long-animation-frame", (entry) => {
  const loaf = entry as PerformanceEntry & {
    blockingDuration: number;
    styleAndLayoutStart: number;
    scripts: {
      invoker: string;
      sourceURL: string;
      sourceFunctionName: string;
      duration: number;
    }[];
  };
  metrics.loaf.push({
    start: entry.startTime - started,
    duration: entry.duration,
    blocking: loaf.blockingDuration ?? 0,
    styleLayout: loaf.styleAndLayoutStart
      ? entry.startTime + entry.duration - loaf.styleAndLayoutStart
      : 0,
    scripts: (loaf.scripts ?? []).slice(0, 8).map((script) => ({
      invoker: script.invoker,
      source: script.sourceFunctionName || script.sourceURL,
      duration: script.duration,
    })),
  });
});

/* ------------------------------------------------------------------ *
 * The conversation
 * ------------------------------------------------------------------ */

let sequence = 0;
const nextId = (prefix: string) => `${prefix}-${sequence++}`;

const QUESTION =
  "Ajusta o rodapé da demo de nutrição e roda os testes de novo.";

const ANSWER = [
  "Ajustei o rodapé da demo e rodei a suíte inteira.",
  "",
  "**O que mudou**",
  "",
  "O rodapé agora diz `Imagens ilustrativas · nome e registro ilustrativos`, sem a palavra que o CEO pediu para tirar. A linha ficou em uma frase só, no mesmo peso do resto do rodapé e sem quebrar em duas linhas na largura de 390.",
  "",
  "| Arquivo | Linha | O que era |",
  "| --- | --- | --- |",
  "| `demos/nutricao/src/components/footer.astro` | 42 | duas frases separadas |",
  "| `demos/nutricao/src/content/copy.ts` | 18 | texto antigo |",
  "",
  "```diff",
  "- Imagens ilustrativas · conteúdo fictício",
  "+ Imagens ilustrativas · nome e registro ilustrativos",
  "```",
  "",
  "**Testes**",
  "",
  "- `bun test` passou: 214 testes, 0 falhas.",
  "- O QA das demos rodou em 1440 e 390, claro e escuro, e não apontou nada.",
  "",
  "Se quiser, eu levo o mesmo ajuste para as outras demos ainda hoje.",
].join("\n");

const TOOLS = [
  {
    name: "host_run_command",
    args: (step: number) =>
      JSON.stringify({
        command: `bun test demos/nutricao --filter caso-${step}`,
      }),
    result: () => "12 pass · 0 fail (1.4s)",
    lines: 1,
  },
  {
    name: "host_read_file",
    args: (step: number) =>
      JSON.stringify({
        relativePath: `demos/nutricao/src/pagina-${step}.astro`,
      }),
    result: () =>
      Array.from(
        { length: 40 },
        (_, line) => `${line + 1}\tconst bloco = algo(${line});`,
      ).join("\n"),
    lines: 40,
  },
  {
    name: "host_write_file",
    args: (step: number) =>
      JSON.stringify({
        relativePath: `demos/nutricao/src/pagina-${step}.astro`,
        content: "…",
      }),
    result: (step: number) => `Wrote ${step} lines`,
    lines: 1,
  },
  {
    name: "host_run_command",
    args: (step: number) =>
      JSON.stringify({ command: `node scripts/qa-demos.mjs --only ${step}` }),
    result: () => "capturas ok · 0 problemas",
    lines: 1,
  },
];

function toolCallAt(step: number): ToolCall {
  const spec = TOOLS[step % TOOLS.length];
  return {
    id: `call-${step}`,
    type: "function",
    function: { name: spec.name, arguments: spec.args(step) },
  };
}

function toolResultAt(step: number): Message {
  const spec = TOOLS[step % TOOLS.length];
  return {
    id: nextId("t"),
    role: "tool",
    toolCallId: `call-${step}`,
    content: spec.result(step),
  } as Message;
}

/**
 * What a turn's thought says: two short paragraphs, no markdown, as a model writes it.
 *
 * THE HISTORY THINKS, AND THAT IS WHAT MAKES IT A WORK BLOCK (#649). A turn of tools with no
 * thought and no words between them groups as a `tools` line (`groupTurn`), whose rows are the
 * steps of a folded group; a thought beside the same tools groups as a `work` block, the shape
 * every real turn has. Without one here the fixture never drew a closed block's rows — a command's
 * whole output, a read's forty lines — so the lazy fold (#2782) had nothing to skip in the
 * measurement. Half the turns think, so both shapes are still measured.
 */
function reasoningAt(turn: number, step: number): string {
  return [
    `A página ${turn} já passou pelo rodapé e pelos dois links; falta conferir a captura em 390. Vou ler o arquivo ${step + 1} antes de decidir se o ajuste é de texto ou de espaçamento.`,
    "",
    "O que eu já sei: o rodapé tem duas frases e a primeira repete o nome da demo. Se a segunda já diz o que precisa, a primeira sai inteira.",
  ].join("\n");
}

/** A whole earlier turn: the question, three steps, the answer. Half of them think between the steps. */
function earlierTurn(turn: number): Message[] {
  const messages: Message[] = [
    {
      id: nextId("u"),
      role: "user",
      content: `Rodada ${turn}: revisa a página ${turn} e me diz o que falta.`,
    },
  ];
  const thinks = turn % 2 === 1;
  for (let step = 0; step < 3; step += 1) {
    if (thinks) {
      messages.push({
        id: nextId("r"),
        role: "reasoning",
        content: reasoningAt(turn, step),
      } as Message);
    }
    const call = toolCallAt(turn * 3 + step);
    messages.push({
      id: nextId("a"),
      role: "assistant",
      content: "",
      toolCalls: [call],
    } as Message);
    messages.push({
      id: nextId("t"),
      role: "tool",
      toolCallId: call.id,
      content: TOOLS[(turn * 3 + step) % TOOLS.length].result(turn * 3 + step),
    } as Message);
  }
  messages.push({
    id: nextId("a"),
    role: "assistant",
    content:
      turn % 4 === 0
        ? ANSWER
        : `Fechei a página ${turn}. Faltam os dois links do rodapé e a captura em 390.`,
  } as Message);
  return messages;
}

const HISTORY = Array.from({ length: 30 }, (_, turn) =>
  earlierTurn(turn),
).flat();

/* ------------------------------------------------------------------ *
 * The player
 * ------------------------------------------------------------------ */

type Said = {
  messages: Message[];
  busy: boolean;
};

/**
 * What rendered, per phase. A commit is placed in the phase that was current when React finished
 * it, which is how a stream event's cost gets attributed to the stream rather than to the opening.
 */
function componentsByPhase(
  commits: ReturnType<typeof renderCommits>,
  phases: { phase: Phase; at: number }[],
) {
  const total: Record<string, number> = {};
  const byPhase: Record<string, Record<string, number>> = {};
  for (const commit of commits) {
    const at = commit.at - started;
    let current: Phase = "setup";
    for (const item of phases) if (item.at <= at) current = item.phase;
    for (const [name, count] of Object.entries(commit.components)) {
      total[name] = (total[name] ?? 0) + count;
      byPhase[current] ??= {};
      const bucket = byPhase[current];
      bucket[name] = (bucket[name] ?? 0) + count;
    }
  }
  return { total, byPhase };
}

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});
const agent = { id: "pixel", name: "Pixel" };

let hand: ((next: Said) => void) | null = null;
const say = (next: Said) => hand?.(next);

function Conversation() {
  const [said, setSaid] = useState<Said>({ messages: HISTORY, busy: false });
  hand = setSaid;
  const startedRendering = performance.now();
  metrics.renders.push({ at: startedRendering - started, phase });
  useLayoutEffect(() => {
    metrics.commits.push({
      at: startedRendering - started,
      ms: performance.now() - startedRendering,
      phase,
    });
  });
  return (
    <ChatTranscript
      agent={agent}
      busy={said.busy}
      messages={said.messages}
      restoring={false}
    />
  );
}

/**
 * The same tree either way: `Profiler` is a pass-through in a build that does not report, and the
 * harness only asks for one when it is going to read the reports.
 */
const screen = PROFILER ? (
  <Profiler id="transcript" onRender={onProfile}>
    <Conversation />
  </Profiler>
) : (
  <Conversation />
);

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <TurnoChatProvider runtimeUrl="/api/runtime">
        <TooltipProvider>
          <div className="flex h-svh flex-col bg-background text-foreground">
            {screen}
          </div>
        </TooltipProvider>
      </TurnoChatProvider>
    </QueryClientProvider>,
  );
}

function viewport(): HTMLElement {
  const element = document.querySelector<HTMLElement>(
    '[data-slot="message-scroller-viewport"]',
  );
  if (!element) throw new Error("no viewport");
  return element;
}

/** Draws every earlier page, the way a reader who scrolled to the top of a long history does. */
async function drawEveryPage(): Promise<number> {
  const element = viewport();
  let drawn = 0;
  for (let round = 0; round < 60; round += 1) {
    element.scrollTop = 0;
    await frames(3);
    const rows = document.querySelectorAll("[data-message-id]").length;
    if (rows === drawn) break;
    drawn = rows;
  }
  return drawn;
}

/** The live turn: 30 quick steps, then the answer being written. */
async function liveTurn() {
  let messages: Message[] = [
    ...HISTORY,
    { id: "live-u", role: "user", content: QUESTION } as Message,
  ];
  say({ messages, busy: true });
  await frames(2);

  setPhase("ferramentas");
  for (let index = 0; index < 30; index += 1) {
    const call = toolCallAt(index);
    messages = [
      ...messages,
      {
        id: `live-a-${index}`,
        role: "assistant",
        content: "",
        toolCalls: [call],
      } as Message,
    ];
    say({ messages, busy: true });
    await frames(2);
    messages = [...messages, toolResultAt(index)];
    say({ messages, busy: true });
    await frames(2);
  }

  setPhase("texto");
  const chunks = Math.ceil(ANSWER.length / 40);
  for (let chunk = 1; chunk <= chunks; chunk += 1) {
    messages = [
      ...messages,
      {
        id: "live-answer",
        role: "assistant",
        content: ANSWER.slice(0, chunk * 40),
      } as Message,
    ];
    say({ messages, busy: true });
    await frames(1);
  }
  await frames(8);
  setPhase("fim");
  say({ messages, busy: false });
  await frames(20);
}

async function play(name: string) {
  const element = viewport();
  await frames(10);

  if (name === "S1") {
    await liveTurn();
    return;
  }

  setPhase("historico");
  metrics.rows = await drawEveryPage();
  element.scrollTop = element.scrollHeight;
  await frames(6);
  setPhase("pronto");

  if (name === "S2") {
    await liveTurn();
    return;
  }

  if (name === "S3") {
    /* The reader left the end: the scroller stops following, the turn draws the same. */
    element.scrollTop = Math.max(
      0,
      element.scrollHeight - element.clientHeight - 4000,
    );
    await frames(6);
    await liveTurn();
    return;
  }

  if (name === "S5") {
    const streaming = liveTurn();
    await frames(10);
    for (let round = 0; round < 8; round += 1) {
      element.scrollTop = Math.max(0, element.scrollTop - 700);
      await frames(4);
      element.scrollTop = element.scrollHeight;
      await frames(4);
    }
    await streaming;
    return;
  }

  if (name === "S9") {
    /*
     * THE SAME CONVERSATION, REDRAWN EIGHTY TIMES. Nothing new arrives: each pass hands the
     * transcript a fresh array of the same messages, which is what a chunk of a reply does to a
     * channel. What it costs is the floor of every stream event, before any new content.
     */
    setPhase("texto");
    for (let pass = 0; pass < 80; pass += 1) {
      say({ messages: [...HISTORY], busy: false });
      await frames(1);
    }
    setPhase("fim");
    await frames(10);
    return;
  }

  if (name === "S6") {
    /* A long history scrolled with no turn running, as a person reads back through it. */
    setPhase("rolagem");
    for (let round = 0; round < 10; round += 1) {
      element.scrollTop = Math.max(0, element.scrollTop - 900);
      await frames(5);
      element.scrollTop = Math.min(
        element.scrollHeight,
        element.scrollTop + 1500,
      );
      await frames(5);
    }
    setPhase("fim");
    await frames(20);
    return;
  }

  throw new Error(`unknown script: ${name}`);
}

(window as unknown as Record<string, unknown>).__perf = {
  async run(name: string) {
    metrics.frames.length = 0;
    metrics.commits.length = 0;
    metrics.phases.length = 0;
    metrics.renders.length = 0;
    metrics.profile = [];
    metrics.components = { total: {}, byPhase: {} };
    profile.length = 0;
    resetRenderCommits();
    metrics.longTasks.length = 0;
    metrics.shifts.length = 0;
    metrics.loaf.length = 0;
    metrics.layoutReads = {};
    metrics.scrollWrites = {};
    metrics.rows = 0;
    bankedReads = reads.count;
    bankedMs = reads.ms;
    setPhase("setup");
    await play(name);
    bankReads();
    metrics.profile = [...profile];
    metrics.components = componentsByPhase(renderCommits(), metrics.phases);
    // The computed style, not the class name: it is what the compositor was actually asked to do.
    const style = getComputedStyle(viewport());
    metrics.mask = {
      maskImage: style.maskImage ?? "",
      webkitMaskImage:
        (style as unknown as { webkitMaskImage?: string }).webkitMaskImage ??
        "",
      animationName: style.animationName ?? "",
      animationTimeline:
        (style as unknown as { animationTimeline?: string })
          .animationTimeline ?? "",
    };
    (metrics as unknown as Record<string, unknown>).raw = renderCommits()
      .slice(0, 400)
      .map((commit) => ({
        at: Math.round(commit.at - started),
        names: Object.keys(commit.components).sort(),
      }));
    return metrics;
  },
  /** Renders between two moments, and the rows the page laid out. */
  read: () => ({ rows: metrics.rows, renders: metrics.renders.length }),
};

(window as unknown as Record<string, unknown>).__ready = true;
