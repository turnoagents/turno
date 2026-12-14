import { DocumentsView } from "@/components/knowledge/documents-view";

/** Knowledge › Documents › one collection: the same view, with this collection open. */
export function KnowledgeBasePage({ baseId }: { baseId: string }) {
  return <DocumentsView baseId={baseId} />;
}
