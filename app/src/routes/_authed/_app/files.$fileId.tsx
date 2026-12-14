import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { Skeleton } from "@/components/ui/skeleton";

const LazyOfficeEditorShell = lazy(() =>
  import("@/components/office/office-editor-shell").then((m) => ({
    default: m.OfficeEditorShell,
  })),
);

export const Route = createFileRoute("/_authed/_app/files/$fileId")({
  component: FullScreenOfficeFilePage,
});

function FullScreenOfficeFilePage() {
  const { fileId } = Route.useParams();
  const navigate = useNavigate();
  const state =
    typeof window === "undefined"
      ? null
      : new URLSearchParams(window.location.search).get("state");

  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col bg-background">
      <Suspense
        fallback={
          <div className="flex flex-1 flex-col gap-3 p-6">
            <Skeleton className="h-10 w-64 rounded-lg" />
            <Skeleton className="h-[70vh] w-full rounded-xl" />
          </div>
        }
      >
        <LazyOfficeEditorShell
          docId={fileId}
          forcedConflict={
            state === "conflict"
              ? "O agente tentou editar enquanto você digitava. Sua edição foi mantida."
              : null
          }
          forcedFailure={
            state === "failed"
              ? {
                  reason:
                    "O arquivo pode estar protegido por senha ou corrompido.",
                  filename: "contrato.xlsx",
                  kind: "xlsx",
                }
              : null
          }
          forcedLock={
            state === "tab_locked"
              ? {
                  sheetName: "Custos",
                  holderName: "Iris",
                  holderUserId: "iris-forced",
                }
              : null
          }
          forcedNoAccess={state === "no_access"}
          forcedPermission={state === "read_only" ? "view" : null}
          fullScreen
          onClose={() => void navigate({ to: "/" })}
        />
      </Suspense>
    </div>
  );
}
