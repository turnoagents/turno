import { createFileRoute, redirect } from "@tanstack/react-router";

/** Learning moved to Settings › Memory (#845). */
export const Route = createFileRoute("/_authed/settings/learning")({
  beforeLoad: () => {
    throw redirect({
      to: "/settings/memory",
      hash: "aprendizado",
      replace: true,
    });
  },
});

export { LearningSettingsPage } from "@/components/settings/learning-settings-page";
