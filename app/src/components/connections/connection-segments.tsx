import { IconChevronLeft, IconChevronRight } from "@tabler/icons-react";
import type * as React from "react";
import { useTranslation } from "react-i18next";

/**
 * The Connections page's segment: a heading with its count, and the apps in a two-column grid.
 *
 * WHY A SEGMENT RATHER THAN A STATE. The screen used to sort apps by whether a person had them:
 * "Connected apps" first, then one section per category. That answered "what have I got?" and made
 * "what else is there?" a hunt, because the same category appeared twice — the apps somebody had in
 * it at the top of the page, the rest below. A person choosing an app is choosing by what it is for,
 * so the category is the only group, and where a row stands is said on the row itself: the connect
 * button and the "Connected" label occupy the same slot, and an app never moves between sections
 * when it is connected.
 *
 * A ROW IS DRAWN BY ITS CALLER, as `node`, because the two halves of the list already have their
 * own row components and this file must not become a second copy of either. What it owns is the
 * shelf: the title, the count, and the "View all" that opens the rest inside the page.
 */

/** One app on its shelf, already drawn as a row. */
export type SegmentEntry = {
  /** The app's own key, so two spellings of one app cannot both be drawn. */
  key: string;
  node: React.ReactNode;
};

/**
 * One segment: its title, how many apps it holds, and the way to the rest.
 *
 * Six at a time, as the reference does: enough to recognise the shelf, few enough that the next
 * segment is still visible on a 1440 screen. "View all" opens this segment inside the page rather
 * than sending anybody to a second list, so the shape of the page never changes under a person.
 */
export function ConnectionSegment({
  title,
  entries,
  expanded,
  onToggle,
  limit = 6,
}: {
  /** The provider's group, in the catalogue's own English words; translated here. */
  title: string;
  entries: SegmentEntry[];
  expanded: boolean;
  onToggle: () => void;
  limit?: number;
}) {
  const { t } = useTranslation();
  const shown = expanded ? entries : entries.slice(0, limit);
  return (
    <section className="mt-6 border-border border-t pt-6 first:mt-0 first:border-t-0 first:pt-2">
      <div className="mb-2 flex items-center justify-between gap-3">
        <h2 className="font-semibold text-[15px]">
          {t(title)}{" "}
          <span className="font-normal text-[13px] text-muted-foreground">
            {entries.length}
          </span>
        </h2>
        {entries.length > limit ? (
          <button
            className="inline-flex items-center gap-1 text-[13.5px] text-muted-foreground hover:text-foreground"
            onClick={onToggle}
            type="button"
          >
            {expanded ? t("Show less") : t("View all")}
            <IconChevronRight className="size-3.5" />
          </button>
        ) : null}
      </div>
      <div className="grid grid-cols-1 gap-x-9 gap-y-0 max-md:overflow-hidden max-md:rounded-xl max-md:border max-md:border-(--border-default) max-md:[&>div:first-child>*]:border-t-0 max-md:[&>div>*]:rounded-none max-md:[&>div>*]:border-x-0 max-md:[&>div>*]:border-t max-md:[&>div>*]:border-b-0 max-md:[&>div>*]:border-(--border-default) @min-[44rem]:grid-cols-2">
        {shown.map((entry) => (
          <div className="contents" key={entry.key}>
            {entry.node}
          </div>
        ))}
      </div>
    </section>
  );
}

/**
 * "View all" opens the category in the same window (Figma 201:374281): the trail back to every
 * category, the whole shelf in the same two columns, and the way out when the app is not listed.
 * The other shelves step aside rather than staying below, so the page reads as one list.
 */
export function ConnectionCategory({
  title,
  entries,
  onAdd,
  onBack,
}: {
  title: string;
  entries: SegmentEntry[];
  onAdd: () => void;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  return (
    <section className="pt-1" data-testid="connections-category">
      <nav
        aria-label={t("Categories")}
        className="mb-2 flex min-w-0 items-center gap-1.5 text-[13px]"
      >
        {/* Phone (Figma 3c): only the arrow back and the category, so the name never gets cut. The
            words stay for screen readers. */}
        <button
          className="inline-flex shrink-0 items-center gap-1 text-(--text-muted) outline-none hover:text-(--text-strong) focus-visible:underline max-md:-ml-1 max-md:size-7 max-md:justify-center"
          onClick={onBack}
          type="button"
        >
          <IconChevronLeft
            aria-hidden="true"
            className="size-3.5 max-md:size-4"
          />
          <span className="max-md:sr-only">{t("All categories")}</span>
        </button>
        <span aria-hidden="true" className="text-(--text-faint) max-md:hidden">
          /
        </span>
        <h2 className="min-w-0 truncate font-semibold text-(--text-strong) text-[14px]">
          {t(title)}{" "}
          <span className="font-normal text-(--text-muted) text-[12.5px]">
            {entries.length}
          </span>
        </h2>
      </nav>
      <div className="grid grid-cols-1 gap-x-9 gap-y-0 max-md:overflow-hidden max-md:rounded-xl max-md:border max-md:border-(--border-default) max-md:[&>div:first-child>*]:border-t-0 max-md:[&>div>*]:rounded-none max-md:[&>div>*]:border-x-0 max-md:[&>div>*]:border-t max-md:[&>div>*]:border-b-0 max-md:[&>div>*]:border-(--border-default) @min-[44rem]:grid-cols-2">
        {entries.map((entry) => (
          <div className="contents" key={entry.key}>
            {entry.node}
          </div>
        ))}
      </div>
      <p className="mt-3 px-2 text-(--text-muted) text-[12.5px]">
        {t("Didn't find what you're looking for?")}{" "}
        <button
          className="text-(--text-brand) underline-offset-2 outline-none hover:underline focus-visible:underline"
          onClick={onAdd}
          type="button"
        >
          {t("Add a custom app")}
        </button>
      </p>
    </section>
  );
}
