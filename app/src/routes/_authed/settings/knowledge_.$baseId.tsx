import { createFileRoute, redirect } from "@tanstack/react-router";

/** One base, at its old address in Settings. Forwards to the same base under Knowledge. */
export const Route = createFileRoute("/_authed/settings/knowledge_/$baseId")({
  beforeLoad: ({ params }) => {
    throw redirect({
      to: "/knowledge/documents/$baseId",
      params: { baseId: params.baseId },
      replace: true,
    });
  },
});
