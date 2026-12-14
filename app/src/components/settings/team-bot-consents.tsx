import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ApprovalHelp } from "@/components/approvals/approval-help";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { clearTeamBotConsentsMutationOptions } from "@/lib/team-bots";

/**
 * A Bot someone shared with you uses its owner's connected apps unless you let it use yours on the
 * card it shows you. This forgets every one of those answers, so each such Bot asks again.
 *
 * On Approvals rather than Connections because it is an answer to "may this Bot use my apps",
 * which is the question every other row on Approvals answers, not a connection of its own.
 *
 * The paragraph moved into the section's "?" (#595): the row is the title and the Reset button, and
 * after a reset it says so where the sentence used to be.
 */
export function TeamBotConsents() {
  const { t } = useTranslation();
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const clear = useMutation(clearTeamBotConsentsMutationOptions());
  if (personal) return null;
  return (
    <PageSection
      compact
      help={
        <ApprovalHelp title={t("Shared agents")}>
          {t(
            "An agent shared with you uses its owner's apps. It uses yours only where you said yes in a conversation.",
          )}
        </ApprovalHelp>
      }
      title={t("Shared agents")}
    >
      {clear.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {clear.error.message}
        </p>
      ) : null}
      <PageRows compact>
        <Item size="sm">
          <ItemContent>
            <ItemTitle className="line-clamp-none">
              {t("Apps you let shared agents use")}
            </ItemTitle>
            {clear.isSuccess ? (
              <ItemDescription>
                {t("Reset. Each shared agent will ask again.")}
              </ItemDescription>
            ) : null}
          </ItemContent>
          <ItemActions>
            <Button
              disabled={clear.isPending}
              onClick={() => clear.mutate()}
              size="sm"
              variant="outline"
            >
              {t("Reset")}
            </Button>
          </ItemActions>
        </Item>
      </PageRows>
    </PageSection>
  );
}
