import { createFileRoute } from "@tanstack/react-router";
import { KnowledgePage } from "@/components/knowledge/knowledge-page";

/** Knowledge › Documents: the person's bases and the company's, for an administrator. */
export const Route = createFileRoute("/_authed/_app/knowledge/documents")({
  component: KnowledgePage,
});
