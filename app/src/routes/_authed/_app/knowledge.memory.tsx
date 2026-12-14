import { createFileRoute, redirect } from "@tanstack/react-router";
import { MemoryTab } from "@/components/memory/memory-tab";
import {
  deploymentOffersHermesLearning,
  deploymentOffersMemory,
} from "@/lib/deployment/queries";
import { searchTextEntry } from "@/lib/search-text";

type MemoryRouteSearch = {
  memory?: string;
  q?: string;
};

export const Route = createFileRoute("/_authed/_app/knowledge/memory")({
  validateSearch: (search: Record<string, unknown>): MemoryRouteSearch => ({
    ...searchTextEntry("memory", search.memory),
    ...searchTextEntry("q", search.q),
  }),
  // Every edition has memory (#547); the guard covers a server that answers none, and Hermes
  // learning keeps this page open, since a Bot's Hermes memories are shown here.
  beforeLoad: async ({ context }) => {
    if (
      !(await deploymentOffersMemory(context.queryClient)) &&
      !(await deploymentOffersHermesLearning(context.queryClient))
    ) {
      throw redirect({ to: "/knowledge/documents", replace: true });
    }
  },
  component: MemoryRouteComponent,
});

function MemoryRouteComponent() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <MemoryTab
      initialMemoryId={search.memory}
      initialQuery={search.q}
      onClearInitialMemory={() => {
        if (!search.memory) return;
        void navigate({
          search: (prev) => ({ ...prev, memory: undefined }),
          replace: true,
        });
      }}
    />
  );
}
