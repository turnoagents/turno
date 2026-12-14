import { createFileRoute } from "@tanstack/react-router";
import { LibraryPage } from "@/components/library/library-page";
import { searchTextEntry } from "@/lib/search-text";

type LibraryRouteSearch = {
  q?: string;
  file?: string;
};

export const Route = createFileRoute("/_authed/_app/library")({
  validateSearch: (search: Record<string, unknown>): LibraryRouteSearch => ({
    ...searchTextEntry("q", search.q),
    ...searchTextEntry("file", search.file),
  }),
  component: LibraryRouteComponent,
});

function LibraryRouteComponent() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <LibraryPage
      initialFileId={search.file}
      initialQuery={search.q}
      onClearInitialFile={() => {
        if (!search.file) return;
        void navigate({
          search: (prev) => ({ ...prev, file: undefined }),
          replace: true,
        });
      }}
    />
  );
}
