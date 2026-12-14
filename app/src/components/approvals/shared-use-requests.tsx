import { IconShare } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { LoadError, LoadingRows } from "@/components/ui/load-state";
import { Separator } from "@/components/ui/separator";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import {
  decideSharedUseMutationOptions,
  describeApproval,
  type SharedUseRequestReason,
  sharedUseRequestsQueryOptions,
} from "@/lib/plugins/shared-use";

const WHY: Record<SharedUseRequestReason, string> = {
  refused_call:
    "An action was blocked. This agent reaches more people than approved.",
  publish: "Its owner widened who can reach it.",
  trigger: "Its owner added a trigger that lets outside messages steer it.",
  grant: "It was given the app's actions.",
};

/**
 * Requests to use a shared account, for an administrator to approve or decline: one row each,
 * saying what is approved now against what is asked, with the decision beneath. Nothing is drawn
 * for anyone else, or when nothing is waiting.
 */
export function SharedUseRequests() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const me = useQuery(currentUserQueryOptions()).data;
  const isAdmin = me?.role === "admin";
  const requests = useQuery(sharedUseRequestsQueryOptions(isAdmin));
  const decide = useMutation(decideSharedUseMutationOptions(queryClient));
  if (!isAdmin) return null;
  if (requests.isPending)
    return (
      <PageSection title={t("Shared account requests")}>
        <LoadingRows rows={2} />
      </PageSection>
    );
  if (requests.error)
    return (
      <PageSection title={t("Shared account requests")}>
        <LoadError
          message={requests.error.message}
          onRetry={() => void requests.refetch()}
          retrying={requests.isFetching}
        />
      </PageSection>
    );
  if (!requests.data?.length) return null;

  return (
    <PageSection title={t("Shared account requests")}>
      {decide.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {decide.error.message}
        </p>
      ) : null}
      <PageRows>
        {requests.data.map((request, index) => (
          <Fragment key={request.id}>
            {index > 0 ? <Separator /> : null}
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconShare />
              </ItemMedia>
              <ItemContent>
                <ItemTitle className="line-clamp-none">
                  {t("{{bot}} wants the shared {{app}} account", {
                    bot: request.botName,
                    app: request.title,
                  })}
                </ItemTitle>
                <ItemDescription className="line-clamp-none">
                  {t(
                    WHY[request.reason as SharedUseRequestReason] ??
                      request.reason,
                  )}
                </ItemDescription>
                <p className="text-sm">
                  {t("Now:")}{" "}
                  {request.current
                    ? describeApproval(request.current)
                    : t("Not approved")}
                </p>
                <p className="text-sm">
                  {t("Asked:")} {describeApproval(request.proposed)}
                </p>
              </ItemContent>
              <ItemFooter className="justify-start">
                <Button
                  disabled={decide.isPending}
                  onClick={() =>
                    decide.mutate({ id: request.id, decision: "approve" })
                  }
                  size="sm"
                >
                  {decide.isPending &&
                  decide.variables?.id === request.id &&
                  decide.variables?.decision === "approve"
                    ? t("Approving…")
                    : t("Approve")}
                </Button>
                <Button
                  disabled={decide.isPending}
                  onClick={() =>
                    decide.mutate({ id: request.id, decision: "decline" })
                  }
                  size="sm"
                  variant="outline"
                >
                  {decide.isPending &&
                  decide.variables?.id === request.id &&
                  decide.variables?.decision === "decline"
                    ? t("Declining…")
                    : t("Decline")}
                </Button>
              </ItemFooter>
            </Item>
          </Fragment>
        ))}
      </PageRows>
    </PageSection>
  );
}
