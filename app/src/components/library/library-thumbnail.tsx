import type { FilePreview } from "@openbot/shared/delivered-file";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  type LibraryFile,
  libraryPreviewQueryOptions,
} from "@/lib/library/queries";

/**
 * A card's thumbnail: the file's own first lines, not a drawing of a page (CEO, 11/12).
 *
 * The preview JSON is the one the column reads (`libraryPreviewQueryOptions`, kept forever), so
 * opening the file afterwards costs nothing more. It is asked only once the card scrolls into view,
 * so a long grid does not read every file at once. A picture is the picture; text and Markdown show
 * their opening lines; a spreadsheet its first cells; Word the opening paragraphs. A PDF, audio or
 * video keeps the quiet page, because drawing a PDF's first page needs the whole file.
 */
export function LibraryThumbnail({
  file,
  onImageError,
  imageFailed,
}: {
  file: LibraryFile;
  imageFailed: boolean;
  onImageError: () => void;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const seen = useSeen(ref);
  const textual =
    file.kind === "markdown" ||
    file.kind === "code" ||
    file.kind === "spreadsheet" ||
    file.kind === "document";
  const preview = useQuery({
    ...libraryPreviewQueryOptions(file.previewUrl),
    enabled: seen && textual && Boolean(file.previewUrl),
  });

  if (file.kind === "image" && !imageFailed)
    return (
      <img
        alt=""
        className="size-full object-cover"
        loading="lazy"
        onError={onImageError}
        src={file.downloadUrl}
      />
    );

  return (
    <span
      aria-hidden
      className="absolute inset-x-[14%] top-[16%] bottom-0 overflow-hidden rounded-t-sm bg-card px-[7%] pt-[6%] shadow-xs"
      ref={ref}
    >
      <PageContent data={preview.data ?? null} />
    </span>
  );
}

function PageContent({ data }: { data: FilePreview | null }) {
  const sheet = data?.sheets?.[0];
  if (sheet && sheet.rows.length > 0) {
    const rows = sheet.rows.slice(0, 9);
    const columns = Math.min(4, Math.max(...rows.map((row) => row.length), 1));
    return (
      <span className="block text-[6.5px] text-(--text-default) leading-[10px]">
        {rows.map((row, index) => (
          <span
            className={
              index === 0
                ? "grid border-(--border-default) border-b font-semibold text-(--text-strong)"
                : "grid border-(--border-default)/60 border-b"
            }
            // biome-ignore lint/suspicious/noArrayIndexKey: rows of a fixed preview.
            key={index}
            style={{
              gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
            }}
          >
            {Array.from({ length: columns }, (_, cell) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: cells of a fixed preview.
              <span className="truncate pr-1" key={cell}>
                {row[cell] ?? ""}
              </span>
            ))}
          </span>
        ))}
      </span>
    );
  }

  const lines = textLines(data);
  if (lines.length === 0) return <QuietPage />;
  return (
    <span className="block text-[6.5px] text-(--text-default) leading-[9px]">
      {lines.map((line, index) => (
        <span
          className={
            line.heading
              ? "mb-[3px] block truncate font-semibold text-(--text-strong) text-[8px] leading-[11px]"
              : "mb-[3px] line-clamp-2 block"
          }
          // biome-ignore lint/suspicious/noArrayIndexKey: lines of a fixed preview.
          key={index}
        >
          {line.text}
        </span>
      ))}
    </span>
  );
}

/** The drawn page, for a file with nothing readable yet (still loading, PDF, media). */
function QuietPage() {
  return (
    <span className="flex flex-col gap-[7px] pt-[4%]">
      <span className="h-1.5 w-1/2 rounded-full bg-(--text-strong)/80" />
      <span className="h-1 w-full rounded-full bg-(--border-strong)" />
      <span className="h-1 w-full rounded-full bg-(--border-strong)" />
      <span className="h-1 w-4/5 rounded-full bg-(--border-strong)" />
    </span>
  );
}

type Line = { text: string; heading: boolean };

function textLines(data: FilePreview | null): Line[] {
  if (!data) return [];
  if (data.html) {
    const doc = new DOMParser().parseFromString(data.html, "text/html");
    return [...doc.body.querySelectorAll("h1,h2,h3,h4,p,li")]
      .map((node) => ({
        text: (node.textContent ?? "").trim(),
        heading: /^H[1-4]$/.test(node.tagName),
      }))
      .filter((line) => line.text.length > 0)
      .slice(0, 12);
  }
  if (!data.text) return [];
  const markdown = data.kind === "markdown";
  return data.text
    .split("\n")
    .map((raw) => raw.trimEnd())
    .filter((raw) => raw.trim().length > 0 && !/^\s*[|:-]+\s*$/.test(raw))
    .slice(0, 14)
    .map((raw) => {
      if (!markdown) return { text: raw, heading: false };
      const heading = /^#{1,4}\s/.test(raw);
      const text = raw
        .replace(/^#{1,6}\s+/, "")
        .replace(/^\s*[-*]\s+/, "• ")
        .replace(/\*\*|__|`/g, "")
        .replace(/^\|\s*|\s*\|$/g, "")
        .replace(/\s*\|\s*/g, "  ");
      return { text, heading };
    });
}

/** True once the element has been on screen; it does not go back to false. */
function useSeen(ref: React.RefObject<HTMLElement | null>): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (seen) return;
    const node = ref.current;
    if (!node) return;
    if (typeof IntersectionObserver === "undefined") {
      setSeen(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
      },
      { rootMargin: "200px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref, seen]);
  return seen;
}
