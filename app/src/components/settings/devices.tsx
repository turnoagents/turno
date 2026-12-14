import { IconDeviceMobile, IconDevices, IconSend } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/layout/confirm-dialog";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { LoadError } from "@/components/ui/load-state";
import { Separator } from "@/components/ui/separator";
import {
  deliveryQueryOptions,
  type Reachability,
  removePushDeviceMutationOptions,
} from "@/lib/delivery";
import { appConfig } from "@/lib/generated/application-config";
import { queryClient } from "@/query-client";

const PLATFORM: Record<"ios" | "android", string> = {
  ios: "iOS",
  android: "Android",
};

type Delivery = Reachability["deliveries"][number];

/** Each channel as the switches under "Where updates go" name it. */
const CHANNEL: Record<Delivery["transport"], string> = {
  push: "Push",
  slack: "Slack",
  teams: "Microsoft Teams",
  sms: "SMS",
};

/**
 * What a delivery was about, as the kind of update it was routed under in "Where updates go", so a
 * row can be matched to the switch that let it through: a Bot's reply goes out as Progress, an
 * approval as a Decision, and a check-in ping as Something needs you.
 */
const KIND: Record<Delivery["kind"], string> = {
  reply: "Progress",
  approval: "Decision",
  question: "Question",
  attention: "Something needs you",
};

/**
 * Where a delivery got to. `accepted` is the provider taking it without saying yet that it arrived,
 * and `unknown` is a send that may or may not have gone; the error under the row says which.
 */
const STATE: Record<Delivery["state"], string> = {
  queued: "Waiting to send",
  running: "Sending",
  accepted: "Sending",
  sent: "Sent",
  delivered: "Delivered",
  failed: "Failed",
  unknown: "Not confirmed",
  opted_out: "Not sent",
};

/** The phones that receive push notifications for every one of the person's Bots. */
export function NativeDevices() {
  const { t } = useTranslation();
  const reach = useQuery(deliveryQueryOptions());
  const remove = useMutation(removePushDeviceMutationOptions(queryClient));
  /** The phone asked about before it is removed, kept while the dialog closes. */
  const [dropping, setDropping] = useState<{ id: string; name: string } | null>(
    null,
  );
  const [asking, setAsking] = useState(false);
  // While the answer is out there is nothing to list yet; a title alone is not a state.
  if (reach.isPending) return null;
  /*
   * The phone app is not out yet, so with push not set up and no device on file this section only
   * sends somebody looking for an app that does not exist. It comes back with the first device or
   * once the server serves push.
   */
  if (
    reach.data &&
    !reach.data.available.push &&
    reach.data.devices.length === 0
  )
    return null;
  return (
    <PageSection
      description={t(
        "Phones with the {{product}} app appear here after you turn on alerts in the app. Alerts for this browser are in “Alerts on this device”.",
        { product: appConfig.brand.productName },
      )}
      title={t("Your devices")}
    >
      {reach.error ? (
        <LoadError
          className="mt-4"
          message={reach.error.message}
          onRetry={() => void reach.refetch()}
          retrying={reach.isFetching}
        />
      ) : null}
      {remove.error && !asking ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {remove.error.message}
        </p>
      ) : null}
      {reach.isPending || !reach.data ? null : reach.data.devices.length ===
        0 ? (
        <PageEmpty icon={IconDevices} title={t("No devices yet")}>
          {t("Phones and computers you sign in on show up here.")}
        </PageEmpty>
      ) : (
        <PageRows>
          {reach.data.devices.map((device, index) => (
            <Fragment key={device.id}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                <ItemMedia variant="icon">
                  <IconDeviceMobile />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{PLATFORM[device.platform]}</ItemTitle>
                </ItemContent>
                <ItemActions>
                  <Button
                    disabled={remove.isPending}
                    onClick={() => {
                      remove.reset();
                      setDropping({
                        id: device.id,
                        name: PLATFORM[device.platform],
                      });
                      setAsking(true);
                    }}
                    size="sm"
                    variant="outline"
                  >
                    {remove.isPending ? t("Removing…") : t("Remove")}
                  </Button>
                </ItemActions>
              </Item>
            </Fragment>
          ))}
        </PageRows>
      )}
      <ConfirmDialog
        action={t("Remove")}
        error={remove.error}
        onConfirm={() => {
          if (!dropping) return;
          remove.mutate(dropping.id, { onSuccess: () => setAsking(false) });
        }}
        onOpenChange={setAsking}
        open={asking}
        pending={remove.isPending}
        pendingAction={t("Removing…")}
        title={t("Remove this {{name}} device?", {
          name: dropping?.name ?? "",
        })}
      >
        <p>
          {t(
            "It stops getting notifications from your Bots. Turn on notifications in the {{product}} app on it to add it again.",
            { product: appConfig.brand.productName },
          )}
        </p>
      </ConfirmDialog>
    </PageSection>
  );
}

/** What was sent to the person outside the web app, most recent first, with any failure. */
export function RecentDeliveries() {
  const { t } = useTranslation();
  const reach = useQuery(deliveryQueryOptions());
  // A title alone while the answer is on its way is not a state; it comes back with the first row.
  if (reach.isPending) return null;
  // Nothing was ever sent outside the app, and nothing can be: the list would only say "none yet".
  if (
    reach.data &&
    reach.data.deliveries.length === 0 &&
    !(["push", "slack", "teams", "sms"] as const).some(
      (channel) => reach.data.available[channel],
    )
  )
    return null;
  return (
    <PageSection title={t("Recent deliveries")}>
      {reach.error ? (
        <LoadError
          className="mt-4"
          message={reach.error.message}
          onRetry={() => void reach.refetch()}
          retrying={reach.isFetching}
        />
      ) : null}
      {reach.isPending || !reach.data ? null : reach.data.deliveries.length ===
        0 ? (
        <PageEmpty icon={IconSend} title={t("No deliveries yet")}>
          {t("Notifications sent to your devices show up here.")}
        </PageEmpty>
      ) : (
        <PageRows>
          {reach.data.deliveries.map((delivery, index) => (
            <Fragment key={delivery.id}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                <ItemMedia variant="icon">
                  <IconSend />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{t(KIND[delivery.kind])}</ItemTitle>
                  <ItemDescription>
                    {t(CHANNEL[delivery.transport])} ·{" "}
                    {t(STATE[delivery.state])} ·{" "}
                    {new Date(delivery.createdAt).toLocaleString()}
                  </ItemDescription>
                  {delivery.error ? (
                    <ItemDescription className="line-clamp-none text-destructive">
                      {delivery.error}
                    </ItemDescription>
                  ) : null}
                </ItemContent>
              </Item>
            </Fragment>
          ))}
        </PageRows>
      )}
    </PageSection>
  );
}
