import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ProjectsPage } from "@/components/projects/projects-page";

export const Route = createFileRoute("/_authed/_app/projects")({
  validateSearch: z.object({ new: z.boolean().optional() }),
  component: ProjectsPage,
});
