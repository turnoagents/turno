import { useQuery } from "@tanstack/react-query";
import { linkOptions } from "@tanstack/react-router";
import type * as React from "react";
import { useTranslation } from "react-i18next";
import { PageShell } from "@/components/layout/page-shell";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { icons } from "@/lib/icons";

/**
 * The frame the Skills page draws itself in: its title, and no tabs. This used to be Capabilities,
 * with Skills and Memory as tabs; each is its own page now (Skills, and Memories under Knowledge).
 *
 * A component the page renders rather than a layout route, because Skills wraps its whole page,
 * heading included, in the side panel that writes and edits a skill. A heading drawn by a layout
 * would sit outside that panel and stay full width while it is open.
 *
 * The personal edition reaches Skills from its Bots page too, so it keeps a way back there.
 */
export function CapabilitiesShell({
  action,
  children,
  toolbar,
}: {
  action?: React.ReactNode;
  children: React.ReactNode;
  toolbar?: React.ReactNode;
}) {
  const { t } = useTranslation();
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  return (
    <PageShell
      backButton={
        personal
          ? { label: "Agents", linkProps: linkOptions({ to: "/bots" }) }
          : undefined
      }
      action={action}
      className="@container"
      description={t(
        "Step-by-step instructions your agents follow. Install, write or edit them.",
      )}
      title={t("Skills")}
      toolbar={toolbar}
      titleIcon={icons.navigation.skills}
      width="standard"
    >
      {children}
    </PageShell>
  );
}
