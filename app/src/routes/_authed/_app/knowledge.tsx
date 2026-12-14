import { createFileRoute, Outlet } from "@tanstack/react-router";

/**
 * Knowledge: what a Bot knows, Documentos and Memórias. Each section draws the shared
 * `KnowledgeShell` (Figma 162:376267), with the switch between them on top of its rail.
 */
export const Route = createFileRoute("/_authed/_app/knowledge")({
  component: Outlet,
});
