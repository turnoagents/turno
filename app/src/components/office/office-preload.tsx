import { Skeleton } from "@/components/ui/skeleton";
import type { OfficeKind } from "@/lib/office/view";

let docPreloadPromise: Promise<unknown> | null = null;
let sheetPreloadPromise: Promise<unknown> | null = null;

/**
 * Dynamic chunk preloaders — never statically import Tiptap or Univer so the
 * main app bundle stays untouched. Called on hover over file cards in chat.
 */
export function preloadOfficeEditor(kind: OfficeKind): void {
  if (kind === "docx") {
    docPreloadPromise ??= import("@/components/office/tiptap-doc-editor").catch(
      () => {
        docPreloadPromise = null;
      },
    );
    return;
  }
  if (kind === "xlsx" || kind === "csv") {
    sheetPreloadPromise ??= import(
      "@/components/office/univer-sheet-editor"
    ).catch(() => {
      sheetPreloadPromise = null;
    });
  }
}

/**
 * Figma loading skeleton (`caso-carregando-painel-claro-pt.figma.txt`):
 * zero spinners, clean neutral skeleton bars matching the editor surface.
 */
export function OfficeEditorSkeleton({
  kind = "xlsx",
  includeHeader = false,
}: {
  kind?: OfficeKind;
  includeHeader?: boolean;
}) {
  return (
    <div
      className="flex h-full min-h-[360px] flex-1 flex-col bg-card"
      data-slot="office-editor-loading"
    >
      {includeHeader ? (
        <div className="flex items-center gap-3 border-b border-border px-4 py-3">
          <Skeleton className="size-8 rounded-lg" />
          <div className="flex-1 space-y-1.5">
            <Skeleton className="h-4 w-48" />
            <Skeleton className="h-3 w-32" />
          </div>
          <Skeleton className="h-8 w-24 rounded-lg" />
        </div>
      ) : null}

      {/* Toolbar / formula bar skeleton */}
      <div className="flex items-center gap-2 border-b border-border bg-muted/20 px-4 py-2">
        <Skeleton className="h-6 w-14 rounded-md" />
        <Skeleton className="h-6 w-40 rounded-md" />
        <div className="flex-1" />
        <Skeleton className="h-6 w-24 rounded-md" />
      </div>

      {/* Document page vs spreadsheet grid skeleton */}
      {kind === "docx" ? (
        <div className="flex-1 overflow-hidden bg-muted/40 p-6">
          <div className="mx-auto max-w-[760px] space-y-4 rounded-xl border border-border bg-card p-8">
            <Skeleton className="h-7 w-2/3 rounded-md" />
            <Skeleton className="h-4 w-full rounded-md" />
            <Skeleton className="h-4 w-11/12 rounded-md" />
            <Skeleton className="h-4 w-4/5 rounded-md" />
            <div className="pt-2" />
            <Skeleton className="h-5 w-1/2 rounded-md" />
            <Skeleton className="h-4 w-full rounded-md" />
            <Skeleton className="h-4 w-5/6 rounded-md" />
          </div>
        </div>
      ) : (
        <div className="flex-1 space-y-2.5 p-4">
          <div className="grid grid-cols-5 gap-2">
            <Skeleton className="h-7 rounded-sm" />
            <Skeleton className="h-7 rounded-sm" />
            <Skeleton className="h-7 rounded-sm" />
            <Skeleton className="h-7 rounded-sm" />
            <Skeleton className="h-7 rounded-sm" />
          </div>
          <Skeleton className="h-7 w-full rounded-sm" />
          <Skeleton className="h-7 w-full rounded-sm" />
          <Skeleton className="h-7 w-11/12 rounded-sm" />
          <Skeleton className="h-7 w-5/6 rounded-sm" />
          <Skeleton className="h-7 w-full rounded-sm" />
        </div>
      )}
    </div>
  );
}
