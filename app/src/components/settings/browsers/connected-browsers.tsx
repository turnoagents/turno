import type { ListedRecorderConnection } from "@openbot/shared/recorder-api";
import { IconBrowser } from "@tabler/icons-react";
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
import { LoadError, LoadingRows } from "@/components/ui/load-state";
import { Separator } from "@/components/ui/separator";
import { appConfig } from "@/lib/generated/application-config";
import { revokeRecorderConnectionMutationOptions } from "@/lib/recorder/mutations";
import { recorderConnectionsQueryOptions } from "@/lib/recorder/queries";
import { relativeTime } from "@/lib/relative-time";
import { queryClient } from "@/query-client";

/** When a browser connected, to the minute: two copies with the same name (two Chrome profiles) stay told apart. */
const connectedAt = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

/** The browsers signed in to this OpenBot as you, each with a Disconnect that revokes its sign-in. The row of the copy
 * in this browser (`thisInstallId`, from This browser) says so. */
export function ConnectedBrowsers({
  thisInstallId,
}: {
  thisInstallId?: string;
} = {}) {
  const { t } = useTranslation();
  const connections = useQuery(
    recorderConnectionsQueryOptions({ listed: true }),
  );
  return (
    <PageSection title={t("Connected browsers")}>
      {connections.isPending ? (
        <LoadingRows rows={2} />
      ) : connections.error ? (
        <LoadError
          message={t("Couldn't load your connected browsers.")}
          onRetry={() => void connections.refetch()}
          retrying={connections.isFetching}
        />
      ) : connections.data.connections.length === 0 ? (
        <PageEmpty icon={IconBrowser} title={t("No browsers connected yet.")} />
      ) : (
        <PageRows>
          {connections.data.connections.map((connection, index) => (
            <Fragment key={connection.id}>
              {index > 0 ? <Separator /> : null}
              <ConnectedBrowserRow
                connection={connection}
                here={
                  thisInstallId !== undefined &&
                  connection.installId === thisInstallId
                }
              />
            </Fragment>
          ))}
        </PageRows>
      )}
    </PageSection>
  );
}

/**
 * One connected browser, with its own Disconnect: asked first in a dialog, because it signs that browser's Recorder out
 * and stops a recording running there, and pending for this row alone, so disconnecting one browser leaves every other
 * row's button as it was. A refusal is said in the dialog, where the person asked.
 */
function ConnectedBrowserRow({
  connection,
  here,
}: {
  connection: ListedRecorderConnection;
  /** The copy of the Recorder in the browser this page is open in. */
  here: boolean;
}) {
  const { t } = useTranslation();
  const [asking, setAsking] = useState(false);
  const revoke = useMutation(
    revokeRecorderConnectionMutationOptions(queryClient),
  );
  const name = here
    ? `${connection.label} · ${t("This browser")}`
    : connection.label;
  // The browser the dialog is about, by the name the row shows: "this browser" only for the copy in the browser this page
  // is open in, which every row's dialog used to say.
  const which = here
    ? t("this browser")
    : connection.via === "openbot-browser"
      ? t("your {{product}} browser", {
          product: appConfig.brand.productName,
        })
      : connection.label;
  return (
    <>
      <Item size="sm">
        <ItemMedia variant="icon">
          <IconBrowser />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{name}</ItemTitle>
          <ItemDescription>
            {connection.via === "openbot-browser"
              ? t("Your {{product}} browser, connected", {
                  product: appConfig.brand.productName,
                })
              : t("Connected")}{" "}
            {connectedAt.format(new Date(connection.createdAt))}
            {connection.via === "desktop"
              ? ` ${t("from {{product}} Desktop", { product: appConfig.brand.productName })}`
              : connection.via === "web"
                ? ` ${t("from {{product}}", { product: appConfig.brand.productName })}`
                : ""}
            ,{" "}
            {/* A recording streams to the gateway, not to OpenBot, so its last use lags: it says so instead. */}
            {connection.recording
              ? t("recording now")
              : connection.lastUsedAt
                ? t("last used {{when}}", {
                    when: relativeTime(connection.lastUsedAt),
                  })
                : t("never used")}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <Button
            aria-label={t("Disconnect {{name}}", { name })}
            size="sm"
            variant="ghost"
            disabled={revoke.isPending}
            onClick={() => {
              revoke.reset();
              setAsking(true);
            }}
          >
            {revoke.isPending ? t("Disconnecting…") : t("Disconnect")}
          </Button>
        </ItemActions>
      </Item>
      <ConfirmDialog
        action={t("Disconnect")}
        error={revoke.error}
        onConfirm={() =>
          revoke.mutate(connection.id, { onSuccess: () => setAsking(false) })
        }
        onOpenChange={setAsking}
        open={asking}
        pending={revoke.isPending}
        pendingAction={t("Disconnecting…")}
        title={t("Disconnect {{name}}?", { name: connection.label })}
      >
        <p>
          {t(
            "Turno signs the Recorder in {{which}} out. It records nothing for you until you connect it again, and a recording running there stops.",
            { which },
          )}
        </p>
      </ConfirmDialog>
    </>
  );
}
