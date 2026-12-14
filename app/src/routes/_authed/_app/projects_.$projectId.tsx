import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { PageShell } from "@/components/layout/page-shell";
import { parentLink } from "@/components/layout/parent-place";
import {
  ProjectPage,
  type ProjectTab,
} from "@/components/projects/project-page";
import { ProjectUnavailablePage } from "@/components/projects/project-unavailable";
import { ProjectsSoonPage } from "@/components/projects/projects-nav";
import { LoadError, LoadingRows } from "@/components/ui/load-state";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import {
  ProjectRequestError,
  projectDetailQueryOptions,
} from "@/lib/projects/queries";

const TAB_VALUES = [
  "spaces",
  "tasks",
  "agents",
  "files",
  "pages",
  "boards",
  "instructions",
] as const satisfies readonly ProjectTab[];

export const Route = createFileRoute("/_authed/_app/projects_/$projectId")({
  validateSearch: z.object({
    tab: z.enum(TAB_VALUES).optional(),
  }),
  component: ProjectDetailPage,
});

function ProjectDetailPage() {
  const { t } = useTranslation();
  const { projectId } = Route.useParams();
  const { tab } = Route.useSearch();
  const navigate = Route.useNavigate();
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const enabled = capabilities.data?.projects === true;
  const project = useQuery({
    ...projectDetailQueryOptions(projectId),
    enabled,
  });
  const status =
    project.error instanceof ProjectRequestError ? project.error.status : 0;

  if (capabilities.isPending) {
    return (
      <PageShell
        backButton={{
          label: t("Projects"),
          linkProps: parentLink("/projects"),
        }}
        title={t("Project")}
      >
        <LoadingRows rows={4} />
      </PageShell>
    );
  }

  if (capabilities.error) {
    return (
      <PageShell
        backButton={{
          label: t("Projects"),
          linkProps: parentLink("/projects"),
        }}
        title={t("Project")}
      >
        <LoadError
          message={t("Couldn't load this project.")}
          onRetry={() => void capabilities.refetch()}
          retrying={capabilities.isFetching}
        />
      </PageShell>
    );
  }

  if (!enabled) return <ProjectsSoonPage />;

  if (project.isPending) {
    return (
      <PageShell
        backButton={{
          label: t("Projects"),
          linkProps: parentLink("/projects"),
        }}
        title={t("Project")}
      >
        <LoadingRows rows={4} />
      </PageShell>
    );
  }

  if (status === 404) {
    return <ProjectUnavailablePage status={404} />;
  }

  if (status === 403) {
    return <ProjectUnavailablePage status={403} />;
  }

  if (project.error || !project.data) {
    return (
      <PageShell
        backButton={{
          label: t("Projects"),
          linkProps: parentLink("/projects"),
        }}
        title={t("Project")}
      >
        <LoadError
          message={t("Couldn't load this project.")}
          onRetry={() => void project.refetch()}
          retrying={project.isFetching}
        />
      </PageShell>
    );
  }

  return (
    <ProjectPage
      initialTab={tab}
      onTabChange={(nextTab) =>
        void navigate({
          replace: true,
          search: nextTab === "spaces" ? {} : { tab: nextTab },
        })
      }
      project={project.data}
    />
  );
}
