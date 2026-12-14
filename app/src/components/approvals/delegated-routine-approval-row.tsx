import { IconShieldCheck, IconUserCheck } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Switch } from "@/components/ui/switch";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { client } from "@/lib/client";
import {
  saveUserPreferencesMutationOptions,
  useUserPreferences,
} from "@/lib/settings/message-list";
import { ApprovalHelp, SlimRowTitle } from "./approval-help";

export function DelegatedRoutineApprovalRow({
  slim = false,
}: {
  /** Settings' quieter row (#595): the sentence is in the "?" and the lock is a badge. */
  slim?: boolean;
}) {
  const { t } = useTranslation();
  const preferences = useUserPreferences();
  const queryClient = useQueryClient();
  const me = useQuery(currentUserQueryOptions());
  const policy = useQuery({
    queryKey: ["delegated-routine-policy"],
    queryFn: () =>
      client(
        "/api/settings/preferences/delegated-routine-policy",
        "required",
      ) as Promise<boolean>,
  });
  const save = useMutation(
    saveUserPreferencesMutationOptions(queryClient, preferences.userId),
  );
  const enforce = useMutation({
    mutationFn: (value: boolean) =>
      client("/api/admin/enterprise/settings/delegatedRoutineRequireApproval", {
        method: "PUT",
        body: { value },
        fallback: "Could not save approval setting",
      }),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ["delegated-routine-policy"] }),
  });
  const locked = policy.data === true;
  const description = (
    <>
      {locked ? `${t("An admin requires this.")} ` : ""}
      {t("Ask before a team leader creates a routine for a member.")}
    </>
  );
  return (
    <>
      <Item size="sm">
        <ItemMedia
          data-testid="delegated-routine-icon"
          variant={slim ? "default" : "icon"}
        >
          <IconUserCheck className={slim ? "size-5" : undefined} />
        </ItemMedia>
        <ItemContent>
          {slim ? (
            <SlimRowTitle
              help={
                <ApprovalHelp
                  title={t("Approve routines assigned to team members")}
                >
                  {description}
                </ApprovalHelp>
              }
            >
              {t("Approve routines assigned to team members")}
            </SlimRowTitle>
          ) : (
            <ItemTitle id="delegated-routine-title">
              {t("Approve routines assigned to team members")}
            </ItemTitle>
          )}
          {locked ? (
            <Badge className="mt-1 self-start sm:hidden">
              {t("An admin requires this")}
            </Badge>
          ) : null}
          <ItemDescription
            className={locked || slim ? "sr-only" : undefined}
            id="delegated-routine-description"
          >
            {description}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          {locked ? (
            <Badge className="max-sm:hidden">
              {t("An admin requires this")}
            </Badge>
          ) : null}
          <Switch
            aria-labelledby="delegated-routine-title"
            aria-describedby="delegated-routine-description"
            checked={
              locked ||
              (preferences.data?.delegatedRoutineRequiresApproval ?? false)
            }
            disabled={
              policy.isPending ||
              policy.isError ||
              preferences.isPending ||
              locked ||
              save.isPending
            }
            onCheckedChange={(delegatedRoutineRequiresApproval) =>
              save.mutate({ delegatedRoutineRequiresApproval })
            }
          />
        </ItemActions>
      </Item>
      {me.data?.role === "admin" && (
        <Item size="sm">
          <ItemMedia data-testid="delegated-routine-admin-icon" variant="icon">
            <IconShieldCheck />
          </ItemMedia>
          <ItemContent>
            <ItemTitle id="delegated-routine-admin">
              {t("Require this approval for everyone")}
            </ItemTitle>
          </ItemContent>
          <ItemActions>
            <Switch
              aria-labelledby="delegated-routine-admin"
              checked={locked}
              disabled={policy.isPending || policy.isError || enforce.isPending}
              onCheckedChange={(value) => enforce.mutate(value)}
            />
          </ItemActions>
        </Item>
      )}
      {(save.error || enforce.error || policy.error) && (
        <p role="alert">{t("Could not save or read the approval setting.")}</p>
      )}
    </>
  );
}
