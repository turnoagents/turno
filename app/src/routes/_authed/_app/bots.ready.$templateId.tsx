import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { TemplatePage } from "@/components/agents/ready/template-page";

/** A ready-made agent on its own page: what a card opens, and what "Copy link" copies. */
export const Route = createFileRoute("/_authed/_app/bots/ready/$templateId")({
  validateSearch: z.object({
    area: z.string().max(80).optional(),
    q: z.string().max(200).optional(),
  }),
  component: ReadyAgentPage,
});

function ReadyAgentPage() {
  const { templateId } = Route.useParams();
  const { area, q } = Route.useSearch();
  return (
    <TemplatePage
      backSearch={{
        tab: "ready",
        ...(area ? { area } : {}),
        ...(q ? { q } : {}),
      }}
      templateId={templateId}
    />
  );
}
