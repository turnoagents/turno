import {
  IconBan,
  IconBuildingBank,
  IconBulb,
  IconChecks,
  IconChevronRight,
  IconDeviceDesktop,
  IconKey,
  IconLayoutGrid,
  IconListDetails,
  IconLockAccess,
  IconPlug,
  IconRadar,
  IconSlash,
  IconSparkles,
  IconUserPlus,
  IconUsers,
  IconZoomQuestion,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { SettingsPage } from "@/components/settings/settings-page";
import { SettingsSection } from "@/components/settings/settings-template";
import { SetupChecklist } from "@/components/setup/setup-checklist";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import {
  deploymentCapabilitiesQueryOptions,
  offersIntelligence,
} from "@/lib/deployment/queries";

type Row = {
  title: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
  to: string;
  hash?: string;
  /** A row whose page sends the person back when the deployment has no Intelligence. */
  needsIntelligence?: boolean;
};

export const COMPANY_OVERVIEW_SECTIONS: { title: string; rows: Row[] }[] = [
  {
    title: "What agents can reach",
    rows: [
      {
        title: "Credentials",
        description: "The company’s keys and tokens.",
        icon: IconKey,
        to: "/settings/passwords",
        hash: "empresa",
      },
      {
        title: "Limits",
        description: "Actions that no agent may take.",
        icon: IconBan,
        to: "/settings/company-rules",
        hash: "limites",
      },
      {
        title: "Approval rules",
        description: "When agents ask before they act.",
        icon: IconChecks,
        to: "/settings/company-rules",
        hash: "aprovacoes",
      },
      {
        title: "Computers",
        description: "The agents’ computers and their network.",
        icon: IconDeviceDesktop,
        to: "/settings/computer",
        hash: "empresa",
      },
    ],
  },
  {
    title: "What agents can do",
    rows: [
      {
        title: "Connections",
        description: "The company’s apps and services.",
        icon: IconPlug,
        to: "/admin/plugins",
      },
      {
        title: "Company AI accounts",
        description: "The accounts and the models.",
        icon: IconSparkles,
        to: "/settings/ai",
        hash: "empresa",
      },
      {
        title: "Company skills",
        description: "Instructions people run with /.",
        icon: IconSlash,
        to: "/settings/skills",
        hash: "empresa",
      },
      {
        title: "Automatic learning",
        description: "Suggestions from conversations.",
        icon: IconBulb,
        needsIntelligence: true,
        to: "/settings/memory",
        hash: "empresa",
      },
      {
        title: "Check-ins",
        description: "Agents tell you when something needs you.",
        icon: IconRadar,
        to: "/settings/company-rules",
        hash: "acompanhamentos",
      },
      {
        title: "UI components",
        description: "What each agent may show.",
        icon: IconLayoutGrid,
        to: "/settings/skills",
        hash: "empresa",
      },
    ],
  },
  {
    title: "Who can get in",
    rows: [
      {
        title: "People",
        description: "Members, admins and access.",
        icon: IconUsers,
        to: "/settings/people",
      },
      {
        title: "Waitlist and guests",
        description: "Invitations and access requests.",
        icon: IconUserPlus,
        to: "/settings/invitations",
      },
      {
        title: "Permissions",
        description: "What each role may use.",
        icon: IconLockAccess,
        to: "/settings/permissions",
      },
      {
        title: "Single sign-on",
        description: "The company’s sign-in provider.",
        icon: IconBuildingBank,
        to: "/settings/sso",
      },
    ],
  },
  {
    title: "What happened",
    rows: [
      {
        title: "Log",
        description: "Everything the agents did.",
        icon: IconListDetails,
        to: "/settings/activity",
        hash: "empresa",
      },
      {
        title: "Try a rule",
        description: "What Turno would do for an action.",
        icon: IconZoomQuestion,
        to: "/settings/company-rules",
        hash: "limites",
      },
    ],
  },
];

/**
 * Company overview (/settings/company): overview directory and setup checklist as titled sections
 * without tabs.
 */
export function CompanyOverviewPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const offersLearning =
    capabilities.data === undefined || offersIntelligence(capabilities.data);

  return (
    <SettingsPage pageId="company" title={t("Overview")}>
      <div className="flex flex-col gap-8" id="visao-geral">
        {COMPANY_OVERVIEW_SECTIONS.map((section) => (
          <PageSection key={section.title} title={t(section.title)}>
            <PageRows>
              {section.rows
                .filter((row) => offersLearning || !row.needsIntelligence)
                .map((row, index) => (
                  <div key={row.title}>
                    {index > 0 ? <Separator /> : null}
                    <Item
                      render={(props) => (
                        <Link {...props} hash={row.hash} to={row.to as never} />
                      )}
                      size="sm"
                    >
                      <ItemMedia variant="icon">
                        <row.icon />
                      </ItemMedia>
                      <ItemContent>
                        <ItemTitle>{t(row.title)}</ItemTitle>
                        <ItemDescription>{t(row.description)}</ItemDescription>
                      </ItemContent>
                      <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                    </Item>
                  </div>
                ))}
            </PageRows>
          </PageSection>
        ))}
      </div>

      <SettingsSection
        description={t(
          "See what is ready and what is still missing. After changing a setting and restarting, check again here.",
        )}
        id="configuracao"
        title={t("Setup")}
      >
        <SetupChecklist
          openPage={(target) => void navigate({ to: target.path as never })}
        />
      </SettingsSection>
    </SettingsPage>
  );
}
