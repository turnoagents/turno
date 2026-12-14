import type { LibraryKind } from "@/lib/library/queries";

/**
 * What the file is, in the Library's own words: the six groups the type tabs use, not the
 * format's brand. A .docx and a .xlsx are both a Documento here; the grid's badge still says
 * DOCX or XLSX. The return value is an i18n key, so the translation lives in the catalogue.
 */
export function libraryKindLabel(kind: LibraryKind): string {
  switch (kind) {
    case "pdf":
      return "PDF";
    case "image":
      return "Image";
    case "code":
      return "Code";
    case "audio":
      return "Audio";
    case "video":
      return "Video";
    case "none":
      return "Other";
    default:
      return "Document";
  }
}
