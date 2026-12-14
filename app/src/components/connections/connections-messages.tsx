import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { ClientChannels } from "@/components/delivery/client-channels-page";
import { MessagesPersonal } from "@/components/delivery/messages-personal";
import { PageShell } from "@/components/layout/page-shell";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import {
  deploymentCapabilitiesQueryOptions,
  workspaceModeOf,
} from "@/lib/deployment/queries";
import { ConnectionsTabs } from "./connections-tabs";

/**
 * Conexões › Mensagens.
 *
 * The personal numbers a person brings, and — for an administrator of a company workspace — the
 * numbers that answer customers. `scope` says which half is on screen; the server checks the
 * administrator permission again on every company route, so hiding the segment is not the lock.
 */
export function ConnectionsMessages({ scope }: { scope: "you" | "company" }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const user = useQuery(currentUserQueryOptions());
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const admin = user.data?.role === "admin";
  const companyWorkspace =
    workspaceModeOf(capabilities.data) === "company" && !capabilities.isPending;
  const canSeeCompany = admin && companyWorkspace;
  const current = canSeeCompany && scope === "company" ? "company" : "you";
  const description =
    current === "company"
      ? t("The company's apps and the numbers that answer customers.")
      : t("The apps and messaging accounts your agents use.");

  const scopeSwitch = (phone: boolean) => (
    <SegmentedControl
      aria-label={t("Whose connections")}
      className={phone ? "mb-5 w-full md:hidden" : "shrink-0 max-md:hidden"}
      onValueChange={(value) =>
        void navigate({
          to: "/connections",
          search:
            value === "company"
              ? { tab: "messages", scope: "company" }
              : { tab: "messages" },
          replace: true,
        })
      }
      options={[
        { id: "you", label: t("You") },
        { id: "company", label: t("Company", { context: "scope" }) },
      ]}
      stretch={phone}
      value={current}
    />
  );

  return (
    <PageShell
      action={canSeeCompany ? scopeSwitch(false) : undefined}
      description={description}
      title={t("Connections")}
      /* The same bar as Apps (Figma 200:341979 / 200:342848): tabs on the left, Você | Empresa on the right. */
      toolbar={
        <div className="flex min-w-0 items-center max-md:w-full">
          <ConnectionsTabs bar current="messages" />
        </div>
      }
      width="standard"
    >
      <div className="mx-auto w-full max-w-[820px]">
        {/* On a phone the bar is the two tabs, edge to edge, so this choice goes under them. */}
        {canSeeCompany ? scopeSwitch(true) : null}
        {current === "company" ? <ClientChannels /> : <MessagesPersonal />}
      </div>
    </PageShell>
  );
}
