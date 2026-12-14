import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import type { OfficePresentationSnapshot } from "@/lib/office/view";

/**
 * Read-only PowerPoint slide viewer (#359 Figma):
 * - Slides stacked in a vertical column
 * - Formatting bar replaced by "Só visualização · Abrir no PowerPoint" (text only, zero logos)
 */
export function OfficePresentationViewer({
  snapshot,
  onOpenExternal,
}: {
  snapshot: OfficePresentationSnapshot;
  onOpenExternal?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      className="flex min-h-0 flex-1 flex-col bg-muted/40"
      data-slot="office-presentation-viewer"
    >
      <div className="flex items-center justify-between border-b border-border bg-card px-4 py-2 text-xs">
        <span className="text-muted-foreground">
          {t("View only")} · {snapshot.slides.length} {t("slides")}
        </span>
        {onOpenExternal ? (
          <Button
            className="h-7 rounded-md px-2.5 text-xs"
            onClick={onOpenExternal}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("Open in PowerPoint")}
          </Button>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 sm:p-6">
        {snapshot.slides.length === 0 ? (
          <p className="text-center text-muted-foreground text-sm">
            {t("This presentation has no readable slides.")}
          </p>
        ) : (
          snapshot.slides.map((slide) => (
            <section
              className="mx-auto aspect-[16/9] w-full max-w-[820px] rounded-xl border border-border bg-white p-6 shadow-xs sm:p-10 dark:bg-zinc-950"
              key={slide.index}
            >
              <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                <span>
                  {t("Slide")} {slide.index}
                </span>
              </div>
              {slide.title ? (
                <h2 className="mt-2 font-semibold text-xl text-zinc-900 dark:text-zinc-100">
                  {slide.title}
                </h2>
              ) : null}
              <div className="mt-4 space-y-2 text-sm text-zinc-700 dark:text-zinc-300">
                {slide.texts.map((line) => (
                  <p key={`${slide.index}-${line.slice(0, 24)}`}>{line}</p>
                ))}
              </div>
            </section>
          ))
        )}
      </div>
    </div>
  );
}
