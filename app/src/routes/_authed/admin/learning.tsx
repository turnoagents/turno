import { createFileRoute, redirect } from "@tanstack/react-router";

/** Company learning moved to Settings › Memory (#empresa). */
export const Route = createFileRoute("/_authed/admin/learning")({
  beforeLoad: () => {
    throw redirect({
      to: "/settings/memory",
      hash: "empresa",
      replace: true,
    });
  },
});

export {
  LearningPage,
  runPollInterval,
} from "@/components/settings/learning-admin-page";
