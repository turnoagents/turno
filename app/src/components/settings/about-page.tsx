import { DOESNT_UPDATE_ITSELF } from "@openbot/shared/desktop-updates";
import {
  IconArrowUp,
  IconCopy,
  IconInfoCircle,
  IconPower,
  IconRefresh,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import * as React from "react";
import { useTranslation } from "react-i18next";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { RowMark } from "@/components/layout/row-mark";
import { RestartDialog } from "@/components/settings/restart-dialog";
import { SettingsPage } from "@/components/settings/settings-page";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { LoadError, LoadingRows } from "@/components/ui/load-state";
import { Separator } from "@/components/ui/separator";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { branded } from "@/lib/brand";
import { type AppUpdateState, appUpdateState } from "@/lib/desktop/app-update";
import {
  checkAppUpdateMutationOptions,
  installAppUpdateMutationOptions,
  restartOpenBotMutationOptions,
} from "@/lib/desktop/mutations";
import {
  buildDetails,
  type DesktopStatus,
  desktopAppUpdateQueryOptions,
  desktopConnectionQueryOptions,
  desktopStatusQueryOptions,
} from "@/lib/desktop/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { appConfig } from "@/lib/generated/application-config";
import { queryClient } from "@/query-client";

/**
 * Settings > About and updates: the version, whether a newer one is out, and one click to update or
 * to restart. Inside the desktop app the desktop answers (it reads the feed); anywhere else this only
 * says which version runs and that the administrator updates it, with no button that could not work.
 */
export function AboutPage() {
  const { t } = useTranslation();
  const product = appConfig.brand.productName;
  return (
    <SettingsPage
      description={t(
        "Which version of {{product}} you have, and how to update or restart it.",
        { product },
      )}
      title={t("About and updates")}
      titleIcon={IconInfoCircle}
    >
      <PageSection title={t("Version")}>
        {desktopShell() ? <DesktopUpdate /> : <HostedVersion />}
      </PageSection>
    </SettingsPage>
  );
}

/** A browser on a server: the version the server runs, and who updates it. */
function HostedVersion() {
  const { t } = useTranslation();
  const { data: user } = useQuery(currentUserQueryOptions());
  const version = user?.openbotVersion;
  const product = appConfig.brand.productName;
  return (
    <PageRows>
      <Item size="sm">
        <RowMark>
          <IconInfoCircle className="size-4" />
        </RowMark>
        <ItemContent>
          <ItemTitle>
            {version
              ? `${product} ${/^\d/.test(version) ? `v${version}` : version}`
              : product}
          </ItemTitle>
          <ItemDescription className="line-clamp-none">
            {t("Updates are made by the administrator.")}
          </ItemDescription>
        </ItemContent>
      </Item>
    </PageRows>
  );
}

function DesktopUpdate() {
  const { t } = useTranslation();
  const check = useMutation(checkAppUpdateMutationOptions(queryClient));
  const install = useMutation(installAppUpdateMutationOptions(queryClient));
  const offer = useQuery(desktopAppUpdateQueryOptions());
  // The build the app was compiled from: shown as the date, copied in full when support asks.
  const status = useQuery(desktopStatusQueryOptions({ memory: false }));
  // Connected to a server, no Turno runs on this computer: there are no services to restart.
  const connection = useQuery(desktopConnectionQueryOptions());
  if (offer.isPending) return <LoadingRows rows={2} />;
  if (offer.error) {
    return (
      <LoadError
        message={t("Couldn't check for updates.")}
        onRetry={() => void offer.refetch()}
        retrying={offer.isFetching}
      />
    );
  }
  if (!offer.data) return null;
  const state = appUpdateState(offer.data, check.data);
  const waiting = state.kind === "downloading" ? state.waiting : null;
  const busy = state.kind === "downloading" || state.kind === "readyToRestart";
  const updating = state.kind === "available" || busy;
  const product = appConfig.brand.productName;
  return (
    <>
      {/*
       * The design's first card: the version that is installed, whether it is current, and the
       * check. The news of a newer one is its own section below, as `When there's an update`.
       */}
      <PageRows>
        <Item size="sm">
          <RowMark>
            <IconInfoCircle className="size-4" />
          </RowMark>
          <ItemContent>
            <ItemTitle>
              {product} {state.current}
            </ItemTitle>
            <ItemDescription className="line-clamp-none" role="status">
              {state.kind === "upToDate"
                ? t("You are up to date.")
                : state.kind === "notOffered"
                  ? t(branded(DOESNT_UPDATE_ITSELF))
                  : updating
                    ? t("A newer version is ready below.")
                    : describeState(state, t)}
            </ItemDescription>
            {status.data ? (
              <ItemDescription className="line-clamp-none">
                {status.data.build}
              </ItemDescription>
            ) : null}
            {check.error ? (
              <ItemDescription
                className="line-clamp-none text-destructive"
                role="alert"
              >
                {reason(check.error)}
              </ItemDescription>
            ) : null}
          </ItemContent>
          {state.kind === "notOffered" ? null : (
            <ItemActions className="w-full @min-[40rem]:w-auto">
              <Button
                disabled={check.isPending}
                onClick={() => check.mutate()}
                size="sm"
                variant="outline"
              >
                <IconRefresh />
                {check.isPending ? t("Checking…") : t("Look for an update")}
              </Button>
            </ItemActions>
          )}
        </Item>
        {status.data ? (
          <>
            <Separator />
            <TechnicalDetailsRow status={status.data} />
          </>
        ) : null}
        {connection.data?.mode === "connected" ? null : (
          <>
            <Separator />
            <RestartRow />
          </>
        )}
      </PageRows>
      <p className="mt-3 text-muted-foreground text-sm">
        {t(
          "Only in the desktop app. In the browser, updates are made by the administrator.",
        )}
      </p>
      {updating ? (
        <PageSection title={t("When there's an update")}>
          <PageRows>
            <Item size="sm">
              <RowMark>
                <IconArrowUp className="size-4" />
              </RowMark>
              <ItemContent>
                <ItemTitle>
                  {state.kind === "available" ||
                  state.kind === "downloading" ||
                  state.kind === "readyToRestart"
                    ? state.version
                      ? t("Version {{version}} is available.", {
                          version: state.version,
                        })
                      : t("A new version is on its way.")
                    : null}
                </ItemTitle>
                <ItemDescription className="line-clamp-none" role="status">
                  {state.kind === "available" ? null : describeState(state, t)}
                </ItemDescription>
                {state.kind === "downloading" ? (
                  <Progress percent={state.percent} />
                ) : null}
                {install.error && !busy ? (
                  <ItemDescription
                    className="line-clamp-none text-destructive"
                    role="alert"
                  >
                    {t("Couldn't install the update: {{reason}}", {
                      reason: reason(install.error),
                    })}
                  </ItemDescription>
                ) : null}
              </ItemContent>
              {state.kind === "available" || waiting ? (
                // On a phone the design puts the button on its own line under the words.
                <ItemActions className="w-full @min-[40rem]:w-auto">
                  <Button
                    disabled={install.isPending && !waiting}
                    onClick={() => install.mutate(Boolean(waiting))}
                    size="sm"
                  >
                    {waiting ? t("Update now") : t("Update and restart")}
                  </Button>
                </ItemActions>
              ) : null}
            </Item>
          </PageRows>
        </PageSection>
      ) : null}
    </>
  );
}

/**
 * The commit and branch, for a bug report, never in the words on the screen (#568). A channel build
 * shows only its version and date above; this copies the full identity the log keeps.
 */
function TechnicalDetailsRow({ status }: { status: DesktopStatus }) {
  const { t } = useTranslation();
  const [copied, setCopied] = React.useState(false);
  const [copyError, setCopyError] = React.useState<string | null>(null);
  return (
    <Item size="sm">
      <RowMark>
        <IconCopy className="size-4" />
      </RowMark>
      <ItemContent>
        <ItemTitle>{t("Technical details")}</ItemTitle>
        <ItemDescription className="line-clamp-none">
          {t("The version, the date, the commit and the branch, for support.")}
        </ItemDescription>
        {copyError ? (
          <ItemDescription
            className="line-clamp-none text-destructive"
            role="alert"
          >
            {copyError}
          </ItemDescription>
        ) : null}
      </ItemContent>
      <ItemActions className="w-full @min-[40rem]:w-auto">
        <Button
          onClick={async () => {
            setCopyError(null);
            try {
              if (!navigator.clipboard?.writeText) {
                throw new Error("Clipboard unavailable");
              }
              await navigator.clipboard.writeText(buildDetails(status));
              setCopied(true);
              window.setTimeout(() => setCopied(false), 2000);
            } catch {
              setCopyError(t("Couldn't copy technical details."));
            }
          }}
          size="sm"
          variant="outline"
        >
          {copied ? t("Copied") : t("Copy technical details")}
        </Button>
      </ItemActions>
    </Item>
  );
}

/** Restart Turno on the same version, after a confirmation: it stops the agents that are running. */
function RestartRow() {
  const { t } = useTranslation();
  const [asking, setAsking] = React.useState(false);
  const restart = useMutation(restartOpenBotMutationOptions(queryClient));
  const product = appConfig.brand.productName;
  return (
    <Item size="sm">
      <RowMark>
        <IconPower className="size-4" />
      </RowMark>
      <ItemContent>
        <ItemTitle>{t("Restart {{product}}", { product })}</ItemTitle>
        <ItemDescription className="line-clamp-none">
          {restart.isPending
            ? t("Restarting…")
            : t(
                "Restarts the services without changing the version. Use it when something gets stuck.",
              )}
        </ItemDescription>
        {restart.error ? (
          <ItemDescription
            className="line-clamp-none text-destructive"
            role="alert"
          >
            {reason(restart.error)}
          </ItemDescription>
        ) : null}
      </ItemContent>
      <ItemActions className="w-full @min-[40rem]:w-auto">
        <Button
          disabled={restart.isPending}
          onClick={() => setAsking(true)}
          size="sm"
          variant="outline"
        >
          {t("Restart {{product}}", { product })}
        </Button>
      </ItemActions>
      <RestartDialog
        onConfirm={() => restart.mutate()}
        onOpenChange={setAsking}
        open={asking}
      />
    </Item>
  );
}

function Progress({ percent }: { percent: number | null }) {
  return (
    <div
      aria-valuemax={100}
      aria-valuemin={0}
      aria-valuenow={percent ?? undefined}
      className="mt-2 h-1.5 w-full max-w-sm overflow-hidden rounded-full bg-muted"
      role="progressbar"
    >
      <div
        className={
          percent === null
            ? "h-full w-1/3 animate-pulse rounded-full bg-primary"
            : "h-full rounded-full bg-primary transition-[width]"
        }
        style={percent === null ? undefined : { width: `${percent}%` }}
      />
    </div>
  );
}

function describeState(state: AppUpdateState, t: TFunction): string {
  const product = appConfig.brand.productName;
  switch (state.kind) {
    case "upToDate":
      return t("You are up to date.");
    case "available":
      return t("Version {{version}} is available.", {
        version: state.version,
      });
    case "downloading":
      if (state.waiting)
        return state.waiting === 1
          ? t("Waiting for 1 conversation to finish")
          : t("Waiting for {{count}} conversations to finish", {
              count: state.waiting,
            });
      return state.percent === null
        ? t("Downloading the update…")
        : t("Downloading the update… {{percent}}%", {
            percent: state.percent,
          });
    case "readyToRestart":
      return t("The update is ready. {{product}} is restarting.", { product });
    case "notOffered":
      return t(branded(DOESNT_UPDATE_ITSELF));
  }
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
