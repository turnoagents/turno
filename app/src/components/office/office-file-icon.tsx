import {
  IconFile,
  IconFileCode,
  IconFileMusic,
  IconFileText,
  IconFileTypeCsv,
  IconFileTypeDoc,
  IconFileTypeHtml,
  IconFileTypePdf,
  IconFileTypePpt,
  IconFileTypeXls,
  IconFileZip,
  IconMarkdown,
  IconMovie,
  IconPhoto,
} from "@tabler/icons-react";
import type { AppIcon } from "@/lib/icons";
import { cn } from "@/lib/utils";

export type FileIconCategory =
  | "sheet"
  | "csv"
  | "doc"
  | "ppt"
  | "pdf"
  | "md"
  | "code"
  | "html"
  | "zip"
  | "image"
  | "audio"
  | "video"
  | "generic";

export type FileIconSize = 40 | 32 | 16;

interface IconMeta {
  icon: AppIcon;
  cssVar: string;
}

const ICON_META: Record<FileIconCategory, IconMeta> = {
  sheet: { icon: IconFileTypeXls, cssVar: "var(--file-sheet)" },
  csv: { icon: IconFileTypeCsv, cssVar: "var(--file-sheet)" },
  doc: { icon: IconFileTypeDoc, cssVar: "var(--file-doc)" },
  ppt: { icon: IconFileTypePpt, cssVar: "var(--file-ppt)" },
  pdf: { icon: IconFileTypePdf, cssVar: "var(--file-pdf)" },
  md: { icon: IconMarkdown, cssVar: "var(--file-md)" },
  code: { icon: IconFileCode, cssVar: "var(--file-code)" },
  html: { icon: IconFileTypeHtml, cssVar: "var(--file-code)" },
  zip: { icon: IconFileZip, cssVar: "var(--file-zip)" },
  image: { icon: IconPhoto, cssVar: "var(--file-image)" },
  audio: { icon: IconFileMusic, cssVar: "var(--file-audio)" },
  video: { icon: IconMovie, cssVar: "var(--file-video)" },
  generic: { icon: IconFile, cssVar: "var(--file-generic)" },
};

export function inferFileIconCategory(
  name?: string,
  kind?: string,
): FileIconCategory {
  const ext = (name?.split(".").pop() ?? "").toLowerCase();
  if (ext === "csv" || kind === "csv") return "csv";
  if (
    ext === "xlsx" ||
    ext === "xls" ||
    kind === "xlsx" ||
    kind === "spreadsheet"
  )
    return "sheet";
  if (ext === "docx" || ext === "doc" || kind === "docx" || kind === "document")
    return "doc";
  if (
    ext === "pptx" ||
    ext === "ppt" ||
    kind === "pptx" ||
    kind === "presentation"
  )
    return "ppt";
  if (ext === "pdf" || kind === "pdf") return "pdf";
  if (ext === "md" || ext === "markdown" || kind === "markdown") return "md";
  if (ext === "html" || ext === "htm" || kind === "html") return "html";
  if (
    ext === "zip" ||
    ext === "tar" ||
    ext === "gz" ||
    ext === "7z" ||
    ext === "rar"
  )
    return "zip";
  if (
    ext === "png" ||
    ext === "jpg" ||
    ext === "jpeg" ||
    ext === "webp" ||
    ext === "svg" ||
    kind === "image"
  )
    return "image";
  if (ext === "mp3" || ext === "wav" || ext === "ogg" || kind === "audio")
    return "audio";
  if (ext === "mp4" || ext === "mov" || ext === "webm" || kind === "video")
    return "video";
  if (
    kind === "code" ||
    ext === "ts" ||
    ext === "tsx" ||
    ext === "js" ||
    ext === "py" ||
    ext === "json"
  )
    return "code";
  if (ext === "txt") return "md";
  return "generic";
}

/**
 * Figma-aligned file-type icon (#359):
 * - 40px: 40×40 tile, radius 10px, 24px Tabler icon (stroke 1.75), tinted bg (10% light / 18% dark)
 * - 32px: 32×32 tile, radius 8px, 20px Tabler icon (stroke 1.75), tinted bg
 * - 16px: bare 16px icon, no background container
 *
 * Uses Tabler file-type glyphs only — zero third-party trademark logos.
 */
export function OfficeFileIcon({
  name,
  kind,
  size = 40,
  className,
}: {
  name?: string;
  kind?: string;
  size?: FileIconSize;
  className?: string;
}) {
  const category = inferFileIconCategory(name, kind);
  const meta =
    category === "md" && name?.toLowerCase().endsWith(".txt")
      ? { icon: IconFileText, cssVar: "var(--file-md)" }
      : ICON_META[category];
  const Glyph = meta.icon;

  if (size === 16) {
    return (
      <Glyph
        aria-hidden="true"
        className={cn("shrink-0", className)}
        size={16}
        stroke={1.75}
        style={{ color: meta.cssVar }}
      />
    );
  }

  const boxClass =
    size === 40 ? "size-10 rounded-[10px]" : "size-8 rounded-[8px]";
  const glyphSize = size === 40 ? 24 : 20;

  return (
    <span
      aria-hidden="true"
      className={cn("grid shrink-0 place-items-center", boxClass, className)}
      data-slot="office-file-icon"
      style={{
        color: meta.cssVar,
        backgroundColor: `color-mix(in srgb, ${meta.cssVar} var(--file-icon-bg-alpha, 10%), transparent)`,
      }}
    >
      <Glyph size={glyphSize} stroke={1.75} />
    </span>
  );
}
