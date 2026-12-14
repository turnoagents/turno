import { IconAlertTriangle, IconInfoCircle } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { knowledgeDocumentStateLabel } from "@/lib/knowledge/format";
import type {
  KnowledgeBase,
  KnowledgeDocumentStatus,
} from "@/lib/knowledge/types";
import { cn } from "@/lib/utils";

/**
 * The little facts the Knowledge screen repeats: a document's state, a base's state, how full the
 * base is and a note. Every state is words first; the dot is decoration.
 */

const DOCUMENT_TONE: Record<
  KnowledgeDocumentStatus,
  { chip: string; dot: string; pulse?: boolean }
> = {
  queued: {
    chip: "bg-muted text-muted-foreground",
    dot: "bg-muted-foreground/60",
  },
  extracting: {
    chip: "bg-muted text-muted-foreground",
    dot: "bg-muted-foreground/60",
    pulse: true,
  },
  embedding: {
    chip: "bg-muted text-muted-foreground",
    dot: "bg-muted-foreground/60",
    pulse: true,
  },
  ready: {
    chip: "bg-success/10 text-success",
    dot: "bg-success",
  },
  failed: {
    chip: "bg-destructive/10 text-destructive",
    dot: "bg-destructive",
  },
};

export function KnowledgeDocumentStateChip({
  status,
}: {
  status: KnowledgeDocumentStatus;
}) {
  const tone = DOCUMENT_TONE[status] ?? DOCUMENT_TONE.queued;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 font-medium text-xs",
        tone.chip,
      )}
    >
      <i
        aria-hidden="true"
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          tone.dot,
          tone.pulse && "motion-safe:animate-pulse",
        )}
      />
      {knowledgeDocumentStateLabel(status)}
    </span>
  );
}

type BaseState = "empty" | "failed" | "word" | "processing" | "ready";

function baseState(base: KnowledgeBase): BaseState {
  if (base.documents === 0) return "empty";
  if (base.failed > 0) return "failed";
  if (base.documents > base.ready + base.failed) return "processing";
  if (base.embedding.status === "none") return "word";
  return "ready";
}

const BASE_TONE: Record<
  BaseState,
  { chip: string; dot: string; pulse?: boolean }
> = {
  empty: {
    chip: "bg-muted text-muted-foreground",
    dot: "bg-muted-foreground/50",
  },
  failed: {
    chip: "bg-amber-500/10 text-amber-700 dark:text-amber-400",
    dot: "bg-amber-500",
  },
  word: {
    chip: "bg-muted text-muted-foreground",
    dot: "bg-muted-foreground/50",
  },
  processing: {
    chip: "bg-muted text-muted-foreground",
    dot: "bg-muted-foreground/60",
    pulse: true,
  },
  ready: { chip: "bg-success/10 text-success", dot: "bg-success" },
};

export function KnowledgeBaseStateChip({ base }: { base: KnowledgeBase }) {
  const { t } = useTranslation();
  const state = baseState(base);
  const tone = BASE_TONE[state];
  const label =
    state === "failed"
      ? t("{{count}} with errors", { count: base.failed })
      : state === "empty"
        ? t("Empty")
        : state === "word"
          ? t("Word search only")
          : state === "processing"
            ? t("Preparing")
            : t("Ready to use");
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 font-medium text-xs whitespace-nowrap",
        tone.chip,
      )}
    >
      <i
        aria-hidden="true"
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          tone.dot,
          tone.pulse && "motion-safe:animate-pulse",
        )}
      />
      {label}
    </span>
  );
}

export function KnowledgeNote({
  children,
  tone = "info",
  className,
}: {
  children: React.ReactNode;
  tone?: "info" | "warn";
  className?: string;
}) {
  const Icon = tone === "warn" ? IconAlertTriangle : IconInfoCircle;
  return (
    <div
      className={cn(
        "flex items-start gap-2.5 rounded-lg border border-transparent bg-violet-500/10 p-3 text-sm leading-relaxed",
        tone === "warn" && "border-amber-500/30 bg-amber-500/5",
        className,
      )}
    >
      <Icon
        aria-hidden="true"
        className={cn(
          "mt-0.5 size-4 shrink-0 text-foreground/60",
          tone === "warn" && "text-amber-600 dark:text-amber-400",
        )}
      />
      <div className="min-w-0">{children}</div>
    </div>
  );
}
