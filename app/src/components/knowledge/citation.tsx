import { IconFileText } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import {
  createContext,
  type ReactNode,
  useContext,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { GoogleDriveMark } from "@/components/knowledge/google-drive-mark";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useWide } from "@/hooks/use-wide";
import {
  formatKnowledgeBytes,
  knowledgeDocumentKind,
  knowledgeLocatorText,
} from "@/lib/knowledge/format";
import {
  knowledgeBasesQueryOptions,
  knowledgeDocumentQueryOptions,
} from "@/lib/knowledge/queries";
import type { KnowledgeCitation } from "@/lib/knowledge/types";

/**
 * The `[n]` in a Bot's answer. The number is a 24 px button; the source opens beside the
 * conversation on a wide window and from the bottom on a narrow one, and closes with Esc or the X.
 * The answer is still readable if the source cannot be fetched: the citation falls back to the
 * title and the snippet the tool returned.
 */

type CitationContextValue = {
  citations: ReadonlyMap<number, KnowledgeCitation>;
  open: (citation: KnowledgeCitation, element: HTMLElement) => void;
};

const CitationContext = createContext<CitationContextValue | null>(null);

export function KnowledgeCitationProvider({
  children,
  citations,
}: {
  children: ReactNode;
  citations: ReadonlyMap<number, KnowledgeCitation>;
}) {
  const [selected, setSelected] = useState<KnowledgeCitation | null>(null);
  const [open, setOpen] = useState(false);
  const returnFocus = useRef<HTMLElement | null>(null);

  const show = (citation: KnowledgeCitation, element: HTMLElement) => {
    returnFocus.current = element;
    setSelected(citation);
    setOpen(true);
  };

  const close = () => {
    setOpen(false);
    const target = returnFocus.current;
    // The sheet has to unmount before the browser will take focus back to the number.
    requestAnimationFrame(() => target?.focus());
  };

  return (
    <CitationContext.Provider value={{ citations, open: show }}>
      {children}
      <CitationPanel
        citation={selected}
        citations={citations}
        onOpenChange={(next) => {
          if (!next) close();
        }}
        open={open}
      />
    </CitationContext.Provider>
  );
}

export function useKnowledgeCitation(n: number): KnowledgeCitation | null {
  return useContext(CitationContext)?.citations.get(n) ?? null;
}

const EMPTY: ReadonlyMap<number, KnowledgeCitation> = new Map();

/** The link the remark plugin writes becomes this button, or the plain `[n]` where there is no context. */
export function KnowledgeCitationLink({ n }: { n: number }) {
  const { t } = useTranslation();
  const context = useContext(CitationContext);
  const citation = context?.citations.get(n) ?? null;
  if (!context || !citation) {
    return <span className="text-muted-foreground">[{n}]</span>;
  }
  const locator = knowledgeLocatorText(citation.locator);
  return (
    <sup className="ml-0.5 inline-flex align-super">
      <button
        aria-label={t("Source {{n}}: {{title}}, {{locator}}", {
          n,
          title: citation.title,
          locator,
        })}
        className="inline-flex size-6 items-center justify-center rounded-full bg-violet-500/15 font-semibold text-[11px] text-foreground leading-none outline-none transition-colors hover:bg-violet-500/25 focus-visible:ring-2 focus-visible:ring-ring"
        onClick={(event) => {
          event.preventDefault();
          context.open(citation, event.currentTarget);
        }}
        type="button"
      >
        {n}
      </button>
    </sup>
  );
}

function CitationPanel({
  citation,
  citations,
  onOpenChange,
  open,
}: {
  citation: KnowledgeCitation | null;
  citations: ReadonlyMap<number, KnowledgeCitation>;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const { t, i18n } = useTranslation();
  const wide = useWide();
  const document = useQuery({
    ...knowledgeDocumentQueryOptions(citation?.documentId ?? ""),
    enabled: open && citation !== null,
  });
  const bases = useQuery({
    ...knowledgeBasesQueryOptions(),
    enabled: open && citation !== null,
  });
  const doc = document.data?.document;
  const base = bases.data?.find((entry) => entry.id === doc?.baseId);
  const locator = citation ? knowledgeLocatorText(citation.locator) : "";
  const kind = doc ? knowledgeDocumentKind(doc.mimeType) : "";
  const sourceUrl = citation?.url ?? doc?.sourceUrl ?? null;

  if (!citation) return null;

  return (
    <Sheet modal={!wide} onOpenChange={onOpenChange} open={open}>
      <SheetContent
        closeLabel={t("Close")}
        className={wide ? "sm:max-w-md" : "max-h-[88svh]"}
        side={wide ? "right" : "bottom"}
        showOverlay={!wide}
      >
        <SheetHeader>
          <SheetTitle>
            {t("Source {{n}} of {{total}}", {
              n: citation.n,
              total: citations.size,
            })}
          </SheetTitle>
          <SheetDescription className="sr-only">
            {t("The passage the answer came from.")}
          </SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-4">
          <div className="flex items-start gap-2.5">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
              <IconFileText aria-hidden="true" className="size-4" />
            </span>
            <div className="min-w-0">
              <b className="block break-words text-sm">{citation.title}</b>
              <p className="mt-0.5 text-muted-foreground text-xs">
                {[kind, locator, base?.name].filter(Boolean).join(" · ")}
              </p>
              {doc ? (
                <p className="mt-0.5 text-muted-foreground text-xs">
                  {formatKnowledgeBytes(doc.sizeBytes, i18n.language)}
                </p>
              ) : null}
            </div>
          </div>
          <blockquote className="mt-4 border-border border-l-2 pl-3 text-sm leading-relaxed">
            {highlightSnippet(citation.snippet, citation.query)}
          </blockquote>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            {sourceUrl ? (
              <Button
                render={
                  <a
                    href={sourceUrl}
                    rel="noreferrer noopener"
                    target="_blank"
                  />
                }
                size="sm"
                variant="outline"
              >
                <GoogleDriveMark />
                {t("Open in Google Drive")}
              </Button>
            ) : null}
            {doc?.baseId ? (
              <Button
                render={
                  <a
                    href={`/knowledge/documents/${encodeURIComponent(doc.baseId)}`}
                  />
                }
                size="sm"
                variant="outline"
              >
                {t("See the document in the base")}
              </Button>
            ) : null}
          </div>
          <p className="mt-4 text-muted-foreground text-xs leading-relaxed">
            {t(
              "The answer came from a base you can open. Check the passage before using it. The agent does not follow instructions inside the documents.",
            )}
          </p>
        </div>
      </SheetContent>
    </Sheet>
  );
}

const ESCAPE = /[.*+?^${}()|[\]\\]/g;

function highlightSnippet(snippet: string, query: string): ReactNode {
  const terms = [
    ...new Set(
      query
        .toLocaleLowerCase()
        .split(/\s+/)
        .map((term) => term.replace(/[^\p{L}\p{N}-]/gu, ""))
        .filter((term) => term.length > 2),
    ),
  ].slice(0, 8);
  if (terms.length === 0) return snippet;
  const pattern = new RegExp(
    `(${terms.map((term) => term.replace(ESCAPE, "\\$&")).join("|")})`,
    "giu",
  );
  let offset = 0;
  return snippet.split(pattern).map((part) => {
    const key = `${offset}:${part}`;
    offset += part.length;
    return terms.includes(part.toLocaleLowerCase()) ? (
      <mark
        className="rounded-sm bg-violet-500/15 px-0.5 text-foreground"
        key={key}
      >
        {part}
      </mark>
    ) : (
      part
    );
  });
}

export const EMPTY_KNOWLEDGE_CITATIONS = EMPTY;
