/**
 * Native sanitized Mermaid `Diagram` component (#798 Phase 1).
 *
 * - Runs Mermaid with `securityLevel: "strict"`.
 * - Strips `click`, `javascript:`, `<script>` from source before rendering, then runs
 *   `sanitizeDiagramSvg` on the output SVG.
 * - Supports mobile-friendly zoom/pan controls.
 * - Falls back cleanly to the diagram source text + notice on render failure (per
 *   CopilotKit/OpenBot commit 27b0d2e5, MIT).
 */
import {
  MAX_DIAGRAM_NODES,
  sanitizeDiagramSvg,
  sanitizeMermaidSource,
} from "@openbot/shared/interactive-chat";
import { RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import {
  INTERACTIVE_MOTION,
  usePrefersReducedMotion,
} from "./interactive-motion";

export const diagramProps = z.object({
  title: z.string().optional(),
  caption: z.string().optional(),
  code: z.string(),
});

export type DiagramProps = z.infer<typeof diagramProps>;

export function A2UIDiagram({ title, caption, code }: DiagramProps) {
  const { t } = useTranslation();
  const reducedMotion = usePrefersReducedMotion();
  const renderId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [svg, setSvg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [zoom, setZoom] = useState(1);

  const sanitized = useMemo(
    () => sanitizeMermaidSource(code, MAX_DIAGRAM_NODES),
    [code],
  );

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    setSvg(null);

    if (!sanitized.source || sanitized.exceedsNodeLimit) {
      setFailed(true);
      return;
    }

    void (async () => {
      try {
        const mod = await import("mermaid");
        const mermaid = mod.default ?? mod;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          htmlLabels: false,
          flowchart: { htmlLabels: false },
          theme: "neutral",
          fontFamily:
            '"Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif',
        });
        const rendered = await mermaid.render(
          `turno-diagram-${renderId}`,
          sanitized.source,
        );
        let safeSvg = sanitizeDiagramSvg(rendered.svg);
        try {
          const domPurifyMod = await import("dompurify");
          const DOMPurify = domPurifyMod.default ?? domPurifyMod;
          if (typeof DOMPurify?.sanitize === "function") {
            safeSvg = sanitizeDiagramSvg(
              DOMPurify.sanitize(safeSvg, {
                USE_PROFILES: { svg: true, svgFilters: true },
                FORBID_TAGS: [
                  "script",
                  "iframe",
                  "object",
                  "embed",
                  "foreignObject",
                ],
              }),
            );
          }
        } catch {
          // Non-DOM test environments fall back to `sanitizeDiagramSvg`.
        }
        if (!cancelled) {
          setSvg(safeSvg);
        }
      } catch {
        if (!cancelled) {
          setFailed(true);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [renderId, sanitized]);

  return (
    <motion.figure
      animate={reducedMotion ? undefined : INTERACTIVE_MOTION.card.animate}
      className="space-y-2 rounded-lg border border-[var(--border)] bg-[var(--card)] p-4 text-[var(--card-foreground)]"
      initial={reducedMotion ? false : INTERACTIVE_MOTION.card.initial}
      transition={INTERACTIVE_MOTION.card.transition}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        {title ? (
          <figcaption className="text-sm font-semibold text-[var(--foreground)]">
            {title}
          </figcaption>
        ) : (
          <span />
        )}
        {svg && !failed ? (
          <fieldset
            className="inline-flex items-center gap-1 border-0 p-0"
            aria-label={t("Zoom diagram")}
          >
            <button
              aria-label={t("Zoom out")}
              className="rounded border border-[var(--border)] p-1 text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              onClick={() =>
                setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))
              }
              type="button"
            >
              <ZoomOut aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
            <span className="min-w-10 text-center text-xs tabular-nums text-[var(--muted-foreground)]">
              {Math.round(zoom * 100)}%
            </span>
            <button
              aria-label={t("Zoom in")}
              className="rounded border border-[var(--border)] p-1 text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              onClick={() =>
                setZoom((z) => Math.min(2.5, Number((z + 0.25).toFixed(2))))
              }
              type="button"
            >
              <ZoomIn aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
            <button
              aria-label={t("Reset zoom")}
              className="rounded border border-[var(--border)] p-1 text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              onClick={() => setZoom(1)}
              type="button"
            >
              <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          </fieldset>
        ) : null}
      </div>

      {sanitized.exceedsNodeLimit ? (
        <p
          className="rounded-md border border-[var(--border)] bg-[var(--muted)]/50 px-2.5 py-1.5 text-xs text-[var(--muted-foreground)]"
          role="status"
        >
          {t(
            "This diagram exceeds the limit of {{max}} nodes; showing source instead.",
            {
              max: MAX_DIAGRAM_NODES,
            },
          )}
        </p>
      ) : null}

      {failed ? (
        <div className="space-y-2">
          {!sanitized.exceedsNodeLimit ? (
            <p className="text-xs text-[var(--muted-foreground)]" role="status">
              {t("Could not render this diagram; showing its text definition.")}
            </p>
          ) : null}
          <pre className="max-h-72 overflow-auto rounded-md border border-[var(--border)] bg-[var(--muted)]/40 p-3 font-mono text-xs text-[var(--foreground)]">
            <code>{sanitized.source || code}</code>
          </pre>
        </div>
      ) : svg ? (
        <div className="max-h-96 overflow-auto rounded-md border border-[var(--border)] bg-[var(--background)] p-3 touch-pan-x touch-pan-y">
          <div
            className="inline-block origin-top-left transition-transform"
            // biome-ignore lint/security/noDangerouslySetInnerHtml: SVG is rendered with Mermaid securityLevel="strict" and htmlLabels=false, then sanitized by sanitizeDiagramSvg and DOMPurify.
            dangerouslySetInnerHTML={{ __html: svg }}
            style={{ transform: `scale(${zoom})` }}
          />
        </div>
      ) : (
        <div className="py-6 text-center text-xs text-[var(--muted-foreground)]">
          {t("Rendering diagram…")}
        </div>
      )}

      {caption ? (
        <p className="text-xs text-[var(--muted-foreground)]">{caption}</p>
      ) : null}
    </motion.figure>
  );
}
