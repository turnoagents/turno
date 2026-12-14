import { createFileRoute, redirect } from "@tanstack/react-router";
import { deploymentOffersMemory } from "@/lib/deployment/queries";

/** `/knowledge` opens on Memories where there is memory, and on Documents where there is none. */
export const Route = createFileRoute("/_authed/_app/knowledge/")({
  beforeLoad: async ({ context }) => {
    const memory = await deploymentOffersMemory(context.queryClient);
    throw redirect({
      to: memory ? "/knowledge/memory" : "/knowledge/documents",
      replace: true,
    });
  },
});
