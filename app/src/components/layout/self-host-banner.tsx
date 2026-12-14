import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Button, buttonVariants } from "@/components/ui/button";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { appConfig } from "@/lib/generated/application-config";
import { icons } from "@/lib/icons";
import { businessLinks } from "@/lib/openbot-for-business";
import {
  dismissSelfHostBannerMutationOptions,
  useUserPreferences,
} from "@/lib/settings/message-list";
import { cn } from "@/lib/utils";

/**
 * A slim bar offering help self-hosting OpenBot, until this person closes it.
 *
 * Hidden until both answers are in, so it never flashes on and then off: the deployment has to say
 * the banner is on (a fork running OpenBot for its own people turns it off), and this person's
 * preferences have to say they have not closed it.
 */
export function SelfHostBanner() {
  const { t, i18n } = useTranslation();
  const { sales } = businessLinks(i18n.language);
  const queryClient = useQueryClient();
  const { data: capabilities } = useQuery(deploymentCapabilitiesQueryOptions());
  const { data: preferences, userId } = useUserPreferences();
  const dismiss = useMutation(
    dismissSelfHostBannerMutationOptions(queryClient, userId),
  );

  if (!capabilities?.selfHostBanner) return null;
  if (!preferences || preferences.selfHostBannerDismissed) return null;

  return (
    <aside
      aria-label={t("Self-host {{product}}", {
        product: appConfig.brand.productName,
      })}
      className="flex shrink-0 flex-wrap items-center gap-x-2 border-b border-border bg-muted/60 px-4 py-1.5 text-sm"
    >
      {/*
       * Packed from the left rather than pushing Dismiss to the far right: on localhost the chat
       * dev inspector floats over the top-right corner, which is where somebody trying OpenBot first
       * sees this, and a Dismiss under it cannot be clicked.
       *
       * Wraps rather than truncates, so a phone reads the whole sentence. The link and Dismiss stay
       * together and drop to the next line as one, which keeps Dismiss on the left there too.
       */}
      <p className="text-foreground">
        Self-host {appConfig.brand.productName} for your organization.
      </p>
      <span className="flex items-center gap-2">
        {/* An anchor, not Button: Base UI gives a rendered anchor role="button", and this is a link. */}
        <a
          // Foreground, not the link variant's primary, which is a mid grey on the dark bar.
          className={cn(
            buttonVariants({ size: "sm", variant: "link" }),
            "px-0 text-foreground underline",
          )}
          href={sales}
          rel="noopener noreferrer"
          target="_blank"
        >
          Book a call
        </a>
        <Button
          aria-label={t("Dismiss")}
          onClick={() => dismiss.mutate()}
          size="icon-xs"
          variant="ghost"
        >
          <icons.action.close />
        </Button>
      </span>
    </aside>
  );
}
