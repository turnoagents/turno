import {
  IconChevronRight,
  IconPlayerStop,
  IconSparkles,
} from "@tabler/icons-react";
import {
  Fragment,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { ChannelAvatar } from "@/components/channels/avatar";
import {
  formatThinkingDuration,
  reasoningSteps,
  secondsBetween,
} from "@/lib/channels/reasoning-steps";
import type { ResearchSource } from "@/lib/plugins/research-results";
import { siteDomain } from "@/lib/sources/site-marks";
import { SourceCards, SourceFavicon } from "./research-results";

/**
 * One reasoning summary, as the CEO's reference draws it (#375): the agent's own face, then
 * "Thought for 2s ›" in quiet type, with nothing around it. The arrow opens the thinking as plain
 * text under a vertical line on the left.
 *
 * OPEN WHILE IT THINKS, CLOSED WHEN IT IS DONE. The live line is the only sign the model is working
 * before its first word, so it opens itself; once the answer or a tool step arrives it folds to one
 * line, and the person can open it again. A run that was stopped keeps the content and says so.
 *
 * The face is the agent's, the same picture the sidebar and the profile draw. A conversation with
 * several agents, or one whose agent is not known, keeps the small sparkle: the thinking is not
 * any one face's to claim.
 */
export function ReasoningRow({
  text,
  live,
  interrupted = false,
  agentId,
  hidden = false,
  open: openProp,
  onOpenChange,
  startedAt,
  endedAt,
}: {
  text: string;
  /** The turn is still running and this is the last thing in the transcript. */
  live: boolean;
  /** The turn stopped before an answer. */
  interrupted?: boolean;
  /** Whose thinking it is, when the conversation has exactly one agent. */
  agentId?: string;
  /**
   * The working line is drawing this turn's live header (#454 part B). Keep the row mounted so its
   * clock still measures the reasoning, but draw nothing until the turn ends.
   */
  hidden?: boolean;
  /** Optional lifted expansion state so user choice survives live transitions (#839). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Server ISO timestamp when reasoning started, preserving duration across reloads (#839). */
  startedAt?: string;
  /** Server ISO timestamp when the next turn item arrived (#839). */
  endedAt?: string;
}) {
  const { t } = useTranslation();
  const [internalOpen, setInternalOpen] = useState(live);
  const isControlled = openProp !== undefined;
  const open = isControlled ? openProp : internalOpen;
  const [elapsed, setElapsed] = useState(0);
  const started = useRef<number | null>(live ? Date.now() : null);
  const touched = useRef(false);
  const bodyId = useId();

  useEffect(() => {
    if (!live) {
      if (started.current !== null) {
        setElapsed(Math.max(0, (Date.now() - started.current) / 1000));
        started.current = null;
      }
      if (!isControlled && !touched.current) setInternalOpen(false);
      return;
    }
    started.current ??= Date.now();
    if (!isControlled && !touched.current) setInternalOpen(true);
  }, [isControlled, live]);

  const serverSeconds = secondsBetween(startedAt, endedAt);
  const seconds =
    serverSeconds !== undefined
      ? serverSeconds
      : Math.max(0, Math.round(elapsed));
  const duration = formatThinkingDuration(seconds);
  const label = live
    ? t("Thinking…")
    : seconds > 0
      ? t("Thought for {{duration}}", { duration })
      : t("Reasoning");

  if (hidden) return null;

  return (
    <section className="min-w-0" data-testid="reasoning-card">
      <button
        aria-controls={bodyId}
        aria-expanded={open}
        className="group/thought -ml-1 flex max-w-full min-w-0 items-center gap-2 rounded-md px-1 py-1 text-left text-sm text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => {
          touched.current = true;
          const next = !open;
          if (isControlled) onOpenChange?.(next);
          else {
            setInternalOpen(next);
            onOpenChange?.(next);
          }
        }}
        type="button"
      >
        {agentId ? (
          <span className="flex size-5 shrink-0 items-center justify-center">
            <ChannelAvatar participantIds={[agentId]} size={20} />
          </span>
        ) : (
          <IconSparkles
            aria-hidden="true"
            className="size-4 shrink-0 text-(--app-active-ink)"
            stroke={1.75}
          />
        )}
        <span className={`truncate ${live ? "tool-line-running" : ""}`}>
          {label}
        </span>
        <IconChevronRight
          aria-hidden="true"
          className={`size-3.5 shrink-0 transition-transform duration-200 motion-reduce:transition-none ${
            open ? "rotate-90" : ""
          }`}
          stroke={2}
        />
      </button>
      <div
        className="grid transition-[grid-template-rows] duration-200 ease-in-out motion-reduce:transition-none"
        id={bodyId}
        inert={!open}
        style={{ gridTemplateRows: open ? "1fr" : "0fr" }}
      >
        <div className="relative overflow-hidden">
          <ReasoningBody interrupted={interrupted} live={live} text={text} />
        </div>
      </div>
    </section>
  );
}

/** Distance from bottom (px) within which live reasoning auto-scroll stays pinned (#839). */
const AUTO_SCROLL_PIN_PX = 24;

/**
 * Render inline lightweight Markdown (bold, italic, inline code) strictly as React nodes —
 * never raw HTML or `dangerouslySetInnerHTML` (#839).
 */
function renderInlineReasoningMarkdown(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*|(?<!\*)\*[^*\n]+\*(?!\*))/g;
  let lastIndex = 0;
  let tokenIndex = 0;

  for (const match of text.matchAll(pattern)) {
    const matchIndex = match.index ?? 0;
    if (matchIndex > lastIndex) {
      nodes.push(text.slice(lastIndex, matchIndex));
    }
    const token = match[0];
    if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(
        <code
          className="rounded bg-muted px-1 py-0.5 font-mono text-[12px] text-foreground/90"
          key={`code-${tokenIndex}`}
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("**") && token.endsWith("**")) {
      nodes.push(
        <strong
          className="font-medium text-foreground/90"
          key={`strong-${tokenIndex}`}
        >
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith("*") && token.endsWith("*")) {
      nodes.push(<em key={`em-${tokenIndex}`}>{token.slice(1, -1)}</em>);
    } else {
      nodes.push(token);
    }
    tokenIndex += 1;
    lastIndex = matchIndex + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

/** Render block-level lightweight Markdown (paragraphs, unordered/ordered lists) safely (#839). */
function renderReasoningMarkdownBlocks(text: string): ReactNode[] {
  const lines = text.split("\n");
  const blocks: ReactNode[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? "";
    const trimmed = line.trim();
    if (!trimmed) {
      index += 1;
      continue;
    }

    if (/^[-*]\s+/.test(trimmed)) {
      const items: Array<{ line: number; text: string }> = [];
      const start = index;
      while (
        index < lines.length &&
        /^[-*]\s+/.test((lines[index] ?? "").trim())
      ) {
        items.push({
          line: index,
          text: (lines[index] ?? "").trim().replace(/^[-*]\s+/, ""),
        });
        index += 1;
      }
      blocks.push(
        <ul className="my-1 list-disc space-y-0.5 pl-5" key={`ul-${start}`}>
          {items.map((item) => (
            <li className="break-words" key={`li-${item.line}`}>
              {renderInlineReasoningMarkdown(item.text)}
            </li>
          ))}
        </ul>,
      );
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: Array<{ line: number; text: string }> = [];
      const start = index;
      while (
        index < lines.length &&
        /^\d+\.\s+/.test((lines[index] ?? "").trim())
      ) {
        items.push({
          line: index,
          text: (lines[index] ?? "").trim().replace(/^\d+\.\s+/, ""),
        });
        index += 1;
      }
      blocks.push(
        <ol className="my-1 list-decimal space-y-0.5 pl-5" key={`ol-${start}`}>
          {items.map((item) => (
            <li className="break-words" key={`oli-${item.line}`}>
              {renderInlineReasoningMarkdown(item.text)}
            </li>
          ))}
        </ol>,
      );
      continue;
    }

    const paraLines: Array<{ line: number; text: string }> = [];
    const start = index;
    while (index < lines.length) {
      const current = lines[index] ?? "";
      const currentTrimmed = current.trim();
      if (
        !currentTrimmed ||
        /^[-*]\s+/.test(currentTrimmed) ||
        /^\d+\.\s+/.test(currentTrimmed)
      ) {
        break;
      }
      paraLines.push({ line: index, text: current });
      index += 1;
    }
    blocks.push(
      <p
        className="whitespace-pre-wrap break-words [&+p]:mt-1.5"
        key={`p-${start}`}
      >
        {paraLines.map((paraLine) => (
          <Fragment key={`line-${paraLine.line}`}>
            {paraLine.line > start ? <br /> : null}
            {renderInlineReasoningMarkdown(paraLine.text)}
          </Fragment>
        ))}
      </p>,
    );
  }

  return blocks;
}

/**
 * The reasoning itself, under the line that opens it. Shared with the working line (#454 part B),
 * which draws the live reasoning while the row's own header steps aside.
 */
export function ReasoningBody({
  text,
  live = false,
  interrupted = false,
}: {
  text: string;
  live?: boolean;
  interrupted?: boolean;
}) {
  const { t } = useTranslation();
  const steps = reasoningSteps(text);
  const keyedSteps: Array<{
    key: string;
    step: (typeof steps)[number];
  }> = [];
  for (let pos = 0; pos < steps.length; pos += 1) {
    const step = steps[pos];
    if (step) keyedSteps.push({ key: `step-${pos}`, step });
  }
  const scrollRef = useRef<HTMLDivElement>(null);
  const pinnedToBottomRef = useRef(true);

  useEffect(() => {
    if (!live || !pinnedToBottomRef.current || text.length === 0) return;
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [live, text]);

  return (
    <div
      className="mt-1.5 ml-2.5 max-h-72 overflow-x-hidden overflow-y-auto border-l-2 border-border py-0.5 pl-4 text-sm leading-6 text-muted-foreground motion-safe:scroll-smooth"
      data-testid="reasoning-steps"
      onScroll={() => {
        const el = scrollRef.current;
        if (!el) return;
        const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
        pinnedToBottomRef.current = distance <= AUTO_SCROLL_PIN_PX;
      }}
      ref={scrollRef}
    >
      {keyedSteps.map(({ key, step }) => (
        <div className="min-w-0 [&+div]:mt-3" key={key}>
          {step.title ? (
            <p
              className={
                step.summary
                  ? "font-medium text-foreground/80"
                  : "whitespace-pre-wrap break-words"
              }
            >
              {renderInlineReasoningMarkdown(step.title)}
            </p>
          ) : null}
          {step.summary ? renderReasoningMarkdownBlocks(step.summary) : null}
        </div>
      ))}
      {!live && interrupted ? (
        <p className="mt-3 flex items-center gap-1.5 text-xs">
          <IconPlayerStop
            aria-hidden="true"
            className="size-3.5 text-amber-600 dark:text-amber-400"
            data-testid="reasoning-stopped"
            stroke={2}
          />
          <span>{t("Interrupted")}</span>
        </p>
      ) : null}
    </div>
  );
}

/**
 * The pages one turn found, with their logos in a row and the cards behind a click.
 *
 * Numbered in arrival order; those are the numbers an answer cites. Each logo is the site's own when
 * `shared/marks` has it and the world when it has not — never a monogram, and never fetched (#457).
 *
 * THE STACK IS OF SITES, NOT OF CITATIONS. Eight sources from four sites showed those four logos
 * twice each in a row of four, which reads as eight sites; the reference the CEO sent shows one logo
 * per site. So the row dedupes by domain before it takes the first four, and a fifth site is simply
 * not in the stack — the count beside it already says how many there are.
 */
export function SourcesRow({
  sources,
}: {
  sources: readonly ResearchSource[];
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  if (sources.length === 0) return null;
  const logos: ResearchSource[] = [];
  const seen = new Set<string>();
  for (const source of sources) {
    const key = siteDomain(source.site) ?? source.site;
    if (seen.has(key)) continue;
    seen.add(key);
    logos.push(source);
    if (logos.length === 4) break;
  }
  return (
    <section className="min-w-0" data-testid="sources-card">
      <button
        aria-expanded={open}
        className="flex min-w-0 items-center gap-2 rounded-md py-1 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => setOpen((current) => !current)}
        type="button"
      >
        <span
          aria-hidden="true"
          className="flex items-center"
          data-testid="sources-logos"
        >
          {logos.map((source, index) => (
            <span
              /*
               * CADA LOGO NUM CHIP REDONDO (CEO, via Atlas; medidas da v3).
               *
               * A MEDIDA É O QUE FAZ ISTO FUNCIONAR. Um glifo de 14 px num chip de 20 deixa 3 px de
               * margem, e a sobreposição de −6 px comia o glifo do vizinho: o MDN e o 1Password
               * ficavam pela metade e a Apple saía cortada. Com o chip em 22 px, o glifo em 12 e a
               * sobreposição em −4, o glifo tem 5 px de margem de cada lado e a sobreposição nunca
               * lhe chega.
               *
               * DUAS SEPARAÇÕES, NÃO UMA: `border-border` de 1 px desenha o contorno do disco nos
               * dois temas (é o token de linha do sistema), e `ring-background` de 2 px é o que
               * corta a vizinha onde elas se tocam. Só o anel na cor do chão não bastava: o disco
               * quase não se via.
               */
              className={`relative flex size-[22px] items-center justify-center rounded-full border border-border bg-muted ring-2 ring-background ${
                index > 0 ? "-ml-1" : ""
              }`}
              data-logo={siteDomain(source.site) ?? source.site}
              key={source.url}
              style={{ zIndex: logos.length - index }}
            >
              <SourceFavicon site={source.site} size="size-3" />
            </span>
          ))}
        </span>
        <span>
          {t("{{count}} sources", {
            count: sources.length,
            defaultValue:
              sources.length === 1 ? "{{count}} source" : "{{count}} sources",
          })}
        </span>
        <IconChevronRight
          aria-hidden="true"
          className={`size-4 shrink-0 transition-transform duration-200 ${
            open ? "rotate-90" : ""
          }`}
        />
      </button>
      {open ? <SourceCards sources={sources} /> : null}
    </section>
  );
}
