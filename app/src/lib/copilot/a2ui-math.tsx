/**
 * Native `Math` component override powered by KaTeX (`katex` 0.16.47, MIT).
 * Renders LaTeX formulas cleanly with `trust: false`, `throwOnError: false`,
 * `maxExpand: 100`, and `maxSize: 20`. Formulas exceeding `MAX_MATH_FORMULA_CHARS`
 * (512 chars) skip KaTeX completely and display raw text with a notice to avoid
 * UI freeze / macro-expansion DoS.
 */
import { MAX_MATH_FORMULA_CHARS } from "@openbot/shared/interactive-chat";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

export type A2UIMathProps = {
  /** Standard A2UI Math prop (`openbot/ui@1`). */
  value?: string;
  /** Accepted from older surfaces and direct gallery usage. */
  formula?: string;
  text?: string;
  display?: boolean;
  displayMode?: boolean;
  /** Standard A2UI Math prop: a centred formula on its own line. */
  block?: boolean;
};

export function A2UIMath(props: A2UIMathProps) {
  const { t } = useTranslation();
  const source = (props.value ?? props.formula ?? props.text ?? "").trim();
  const block = Boolean(props.block ?? props.display ?? props.displayMode);
  const exceedsLimit = source.length > MAX_MATH_FORMULA_CHARS;
  const [html, setHtml] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!source || exceedsLimit) {
      setHtml(null);
      return;
    }
    void (async () => {
      try {
        const mod = await import("katex");
        const katex = mod.default ?? mod;
        const rendered = katex.renderToString(source, {
          displayMode: block,
          throwOnError: false,
          strict: "ignore",
          trust: false,
          maxExpand: 100,
          maxSize: 20,
        });
        if (!cancelled) setHtml(rendered);
      } catch {
        if (!cancelled) setHtml(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [source, block, exceedsLimit]);

  if (!source) return null;

  if (exceedsLimit) {
    return (
      <div className="my-2 space-y-1">
        <p className="text-xs text-[var(--muted-foreground)]" role="status">
          {t("Formula exceeds the {{max}}-character limit; showing raw text.", {
            max: MAX_MATH_FORMULA_CHARS,
          })}
        </p>
        <pre className="max-h-48 overflow-auto rounded-md bg-[var(--muted)]/50 px-3 py-2 font-mono text-xs text-[var(--foreground)]">
          {source}
        </pre>
      </div>
    );
  }

  if (html) {
    return block ? (
      <div
        className="my-2 overflow-x-auto py-1 text-center text-[var(--foreground)]"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: HTML is produced by KaTeX with trust=false, strict="ignore", maxExpand=100, and length-capped by MAX_MATH_FORMULA_CHARS.
        dangerouslySetInnerHTML={{ __html: html }}
      />
    ) : (
      <span
        className="text-[var(--foreground)]"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: HTML is produced by KaTeX with trust=false, strict="ignore", maxExpand=100, and length-capped by MAX_MATH_FORMULA_CHARS.
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  }

  return block ? (
    <pre className="my-2 overflow-x-auto rounded-md bg-[var(--muted)]/50 px-3 py-2 font-mono text-xs text-[var(--foreground)]">
      {source}
    </pre>
  ) : (
    <code className="rounded bg-[var(--muted)]/50 px-1 py-0.5 font-mono text-xs text-[var(--foreground)]">
      {source}
    </code>
  );
}
