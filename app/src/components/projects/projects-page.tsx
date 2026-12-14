import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { PageShell } from "@/components/layout/page-shell";
import { ProjectDialog } from "@/components/projects/project-dialog";
import {
  ProjectsEmpty,
  ProjectsList,
} from "@/components/projects/projects-list";
import { ProjectsSoonPage } from "@/components/projects/projects-nav";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { LoadError, LoadingRows } from "@/components/ui/load-state";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { icons } from "@/lib/icons";
import { projectErrorMessage } from "@/lib/projects/errors";
import { deleteProjectMutationOptions } from "@/lib/projects/mutations";
import {
  type ProjectSummary,
  projectListQueryOptions,
} from "@/lib/projects/queries";
import { queryClient } from "@/query-client";

export function ProjectsPage() {
  const { t } = useTranslation();
  const { new: creating } = useSearch({ strict: false }) as {
    new?: boolean;
  };
  const navigate = useNavigate();
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const enabled = capabilities.data?.projects === true;
  const projects = useQuery({
    ...projectListQueryOptions(),
    enabled,
  });
  const list = projects.data ?? [];
  const [editing, setEditing] = useState<ProjectSummary | null>(null);
  const [deleting, setDeleting] = useState<ProjectSummary | null>(null);
  const remove = useMutation(
    deleteProjectMutationOptions(queryClient, deleting?.id ?? ""),
  );

  const [example, setExample] = useState<
    { name: string; description: string } | undefined
  >(undefined);
  const openCreate = (initial?: { name: string; description: string }) => {
    setExample(initial);
    void navigate({ search: { new: true } as never });
  };
  const closeCreate = () => {
    setExample(undefined);
    void navigate({ search: {} as never });
  };

  if (capabilities.isPending) {
    return (
      <PageShell
        description={t(
          "Group agents and conversations around the work they belong to.",
        )}
        title={t("Projects")}
        titleIcon={icons.navigation.projects}
      >
        <LoadingRows rows={3} />
      </PageShell>
    );
  }

  if (capabilities.error) {
    return (
      <PageShell
        description={t(
          "Group agents and conversations around the work they belong to.",
        )}
        title={t("Projects")}
        titleIcon={icons.navigation.projects}
      >
        <LoadError
          message={t("Couldn't load projects.")}
          onRetry={() => void capabilities.refetch()}
          retrying={capabilities.isFetching}
        />
      </PageShell>
    );
  }

  if (!enabled) return <ProjectsSoonPage />;

  return (
    <PageShell
      description={t(
        "Group agents and conversations around the work they belong to.",
      )}
      phoneAction={{ label: t("New project"), onClick: () => openCreate() }}
      title={t("Projects")}
      titleIcon={icons.navigation.projects}
      width={list.length > 0 ? "wide" : "standard"}
    >
      {projects.isPending ? (
        <LoadingRows rows={3} />
      ) : projects.error ? (
        <LoadError
          message={t("Couldn't load projects.")}
          onRetry={() => void projects.refetch()}
          retrying={projects.isFetching}
        />
      ) : list.length === 0 ? (
        <ProjectsEmpty onCreate={openCreate} />
      ) : (
        <ProjectsList
          onCreate={() => openCreate()}
          onDelete={setDeleting}
          onEdit={setEditing}
          projects={list}
        />
      )}

      <ProjectDialog
        {...(example ? { initial: example } : {})}
        onOpenChange={(open) => {
          if (!open) closeCreate();
        }}
        onSaved={(project) =>
          void navigate({
            params: { projectId: project.id },
            replace: true,
            to: "/projects/$projectId",
          })
        }
        open={creating === true}
      />
      <ProjectDialog
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
        onSaved={() => setEditing(null)}
        open={editing !== null}
        project={editing ?? undefined}
      />
      <Dialog
        onOpenChange={(open) => {
          if (!open) {
            setDeleting(null);
            remove.reset();
          }
        }}
        open={deleting !== null}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Delete project")}</DialogTitle>
          </DialogHeader>
          <DialogBody className="mt-4">
            <p className="text-muted-foreground text-sm leading-relaxed">
              {t(
                "Delete “{{name}}”? Its conversations stay, without a project. Messages, files and agents are kept.",
                { name: deleting?.name ?? "" },
              )}
            </p>
            {remove.error ? (
              <p className="mt-3 text-destructive text-sm" role="alert">
                {projectErrorMessage(remove.error, t)}
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter className="mt-4">
            <Button
              disabled={remove.isPending}
              onClick={() => setDeleting(null)}
              type="button"
              variant="outline"
            >
              {t("Cancel")}
            </Button>
            <Button
              disabled={remove.isPending}
              onClick={() =>
                remove.mutate(undefined, {
                  onSuccess: () => setDeleting(null),
                })
              }
              variant="destructive"
            >
              {remove.isPending ? t("Deleting…") : t("Delete project")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}
