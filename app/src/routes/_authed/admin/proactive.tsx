import { createFileRoute, redirect } from "@tanstack/react-router";

/** Check-ins moved to Settings › Company rules (#acompanhamentos). */
export const Route = createFileRoute("/_authed/admin/proactive")({
  beforeLoad: () => {
    throw redirect({
      to: "/settings/company-rules",
      hash: "acompanhamentos",
      replace: true,
    });
  },
});

export { CheckInsPage } from "@/components/settings/check-ins-page";
