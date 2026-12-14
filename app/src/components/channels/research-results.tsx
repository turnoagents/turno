import { IconArrowUpRight, IconWorld } from "@tabler/icons-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { BrandMark } from "@/components/marks/brand-mark";
import type { ResearchSource } from "@/lib/plugins/research-results";
import { siteMarkId } from "@/lib/sources/site-marks";

/** Enough to see what came back without the list taking over the conversation. */
const FIRST_SHOWN = 5;

/** An excerpt longer than this is cut to a few lines until the person asks for the rest. */
const LONG_EXCERPT = 240;
/** How many lines a long excerpt shows until it is opened: `line-clamp-4` below. */
const CLAMP_LINES = 4;

/**
 * What a web search found, or what a page read returned: one entry per page, its title a link that
 * opens in a new tab, its site and date under it, and a few lines from the page.
 *
 * Stacked, never side by side, because the chat column is narrow. Drawn the same way live and after a
 * reload, since both read the same result.
 */
export function ResearchResults({
  sources,
  label,
}: {
  sources: readonly ResearchSource[];
  /** What the list is, for a screen reader: "Search results", "Pages read". */
  label: string;
}) {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  const shown = all ? sources : sources.slice(0, FIRST_SHOWN);
  const hidden = sources.length - shown.length;
  return (
    <section
      aria-label={label}
      className="min-w-0 overflow-hidden rounded-md border border-border bg-background"
    >
      <ul className="divide-y divide-border">
        {shown.map((source) => (
          <SourceEntry key={source.url} source={source} />
        ))}
      </ul>
      {hidden > 0 || all ? (
        <button
          className="w-full border-t border-border px-3 py-1.5 text-left text-xs text-muted-foreground hover:bg-muted/50 hover:text-foreground"
          onClick={() => setAll(!all)}
          type="button"
        >
          {all ? t("Show fewer") : t("Show {{count}} more", { count: hidden })}
        </button>
      ) : null}
    </section>
  );
}

function SourceEntry({ source }: { source: ResearchSource }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const excerpt = source.excerpt ?? "";
  const long =
    excerpt.length > LONG_EXCERPT || excerpt.split("\n").length > CLAMP_LINES;
  const date = publishedOn(source.published);
  return (
    <li className="min-w-0 px-3 py-2.5">
      <a
        href={source.url}
        target="_blank"
        rel="noopener noreferrer"
        className="group flex min-w-0 items-start gap-1 text-sm font-medium text-foreground"
      >
        <span className="min-w-0 break-words underline decoration-transparent underline-offset-2 group-hover:decoration-current">
          {source.title ?? source.site}
        </span>
        <IconArrowUpRight
          aria-hidden
          className="mt-0.5 size-3.5 shrink-0 text-muted-foreground group-hover:text-foreground"
          stroke={2}
        />
      </a>
      <p className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <IconWorld aria-hidden className="size-3.5 shrink-0" stroke={2} />
        <span className="truncate">{source.site}</span>
        {date ? (
          <>
            <span aria-hidden>·</span>
            <span className="shrink-0">{date}</span>
          </>
        ) : null}
      </p>
      {source.excerpt ? (
        <>
          <p
            className={`mt-1.5 whitespace-pre-line break-words text-xs leading-relaxed text-foreground/80 ${
              long && !open ? "line-clamp-4" : ""
            }`}
          >
            {source.excerpt}
          </p>
          {long ? (
            <button
              className="mt-1 text-xs text-muted-foreground hover:text-foreground"
              onClick={() => setOpen(!open)}
              type="button"
            >
              {open ? t("Show less") : t("Show all")}
            </button>
          ) : null}
        </>
      ) : null}
    </li>
  );
}

/** "Apr 1, 2025", or nothing when the provider's date can't be read. */
function publishedOn(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const day = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? new Date(`${value}T00:00:00Z`)
    : new Date(value);
  if (Number.isNaN(day.getTime())) return undefined;
  return day.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

/**
 * The mark beside a site: the site's own, when `shared/marks` has one, and the world when it does not.
 *
 * IT NEVER FETCHES ANYTHING (#381 N5, #457). It used to point an `<img>` at Google's favicon service,
 * which meant every domain an agent read was sent to a third party — and for a local address the
 * service only answered 404. A proxy of our own that fetches `/favicon.ico` is out too: it would be a
 * new way for this deployment to reach an address an agent chose, with its own cache and its own SSRF
 * surface. So the site's mark is picked by domain from `site-marks.ts`, out of the artwork already in
 * the bundle (`BrandMark`), and a site with no vendored mark keeps the world — which is the README's
 * rule: an invented monogram is worse than no mark, because it reads as the owner's own.
 */
export function SourceFavicon({
  site,
  size = "size-3.5",
}: {
  /** The site's host, as a citation carries it: "docs.github.com". */
  site?: string;
  size?: string;
}) {
  const mark = siteMarkId(site);
  if (mark) return <BrandMark className={size} id={mark} name={mark} />;
  return (
    <IconWorld
      aria-hidden="true"
      className={`${size} text-muted-foreground`}
      stroke={1.75}
    />
  );
}

/**
 * Sources as the reference draws them: numbered cards, two columns where there is room.
 *
 * The number is the citation number in the answer, in a chip of its own at the top right. The logo
 * and the domain are the site's, the title is the page's on one line with an ellipsis — the card is
 * a way to recognise a page, not to read it — and the whole card is the link.
 */
export function SourceCards({
  sources,
}: {
  sources: readonly ResearchSource[];
}) {
  return (
    <ol className="mt-2 grid list-none grid-cols-1 gap-2 p-0 sm:grid-cols-2">
      {sources.map((source, index) => (
        <li className="min-w-0" key={source.url}>
          <a
            className="group flex min-w-0 items-center gap-2.5 rounded-lg border border-border bg-background p-2.5 outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring"
            data-testid="source-card"
            href={source.url}
            rel="noopener noreferrer"
            target="_blank"
          >
            <SourceFavicon site={source.site} size="size-4" />
            <span className="min-w-0 flex-1">
              {/*
               * The domain is the site's own name, so it leads; the title follows on the same line
               * with an ellipsis. On a phone the two together are wider than the card, and the
               * title is the part that can go without losing what the card is.
               */}
              <span className="flex min-w-0 items-baseline gap-1.5">
                <span className="shrink-0 text-xs text-muted-foreground">
                  {source.site}
                </span>
                <span className="min-w-0 truncate text-sm font-medium text-foreground">
                  {source.title ?? ""}
                </span>
              </span>
            </span>
            {/*
             * O NÚMERO É UM ITEM DA LINHA, não um selo absoluto no canto: com `absolute top-2` ele
             * ficava acima da linha do texto e lia como um cabeçalho do cartão. Como último item do
             * `flex items-center`, fica centrado na linha do domínio e do título, que é onde o olho
             * o procura (revisão da v1).
             */}
            <span
              aria-hidden="true"
              className="ml-auto min-w-6 shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-center text-xs tabular-nums text-muted-foreground"
            >
              {index + 1}
            </span>
          </a>
        </li>
      ))}
    </ol>
  );
}
