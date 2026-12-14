import { IconShieldCheck } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  approvalInboxOptions,
  approvalMode,
  approvalPreferencesMutationOptions,
} from "@/lib/approvals";
import { queryClient } from "@/query-client";

/**
 * The approval step's one setting (#625): Auto or Manual, the same choice and the same preference
 * as the shield and Settings › Approvals. It takes effect when picked, and a change that fails is
 * said under it.
 *
 * The step is still a picture of what a Bot asks; the choice sits with the words, outside the
 * picture's frame, because it is the one real control here.
 */
export function AskFirstSwitch() {
  const { t } = useTranslation();
  // Read once: the inbox's own polling is for the approvals page, not for one control.
  const inbox = useQuery({ ...approvalInboxOptions(), refetchInterval: false });
  const preferences = useMutation(
    approvalPreferencesMutationOptions(queryClient),
  );
  const mode = approvalMode(inbox.data);
  return (
    <div className="flex w-full flex-col gap-2 text-left">
      <Item size="sm" variant="outline">
        <ItemMedia variant="icon">
          <IconShieldCheck />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{t("Approval mode")}</ItemTitle>
          <ItemDescription className="line-clamp-none">
            {t(
              "Auto lets the agent work on its own and stops only for what is risky. Manual asks the first time for each kind of action in a conversation.",
            )}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <SegmentedControl
            aria-label={t("Approval mode")}
            onValueChange={(next) => preferences.mutate({ mode: next })}
            options={[
              { id: "auto", label: t("Auto") },
              { id: "manual", label: t("Manual") },
            ]}
            value={mode}
          />
        </ItemActions>
      </Item>
      {preferences.error ? (
        <p className="text-sm text-destructive" role="alert">
          {t("Couldn't change it. Try again, or change it later in Settings.")}
        </p>
      ) : inbox.error ? (
        <p className="text-sm text-muted-foreground" role="status">
          {t(
            "Couldn't load this setting. You can change it later in Settings.",
          )}
        </p>
      ) : null}
    </div>
  );
}
