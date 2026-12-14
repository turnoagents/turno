import { DOESNT_UPDATE_ITSELF } from "@openbot/shared/desktop-updates";
import {
  IconBox,
  IconBrandDocker,
  IconCpu,
  IconFileText,
  IconFolder,
  IconInfoCircle,
  IconServer,
  IconSparkles,
  IconTerminal2,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import * as React from "react";
import { useTranslation } from "react-i18next";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { RowMark } from "@/components/layout/row-mark";
import { describe } from "@/components/layout/update-banner";
import {
  ConnectInsteadSection,
  ConnectionSections,
} from "@/components/settings/connection-sections";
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
import { branded } from "@/lib/brand";
import {
  checkAppUpdateMutationOptions,
  installAppUpdateMutationOptions,
  intelligenceMutationOptions,
  openLogFolderMutationOptions,
  restartOpenBotMutationOptions,
  stopOpenBotMutationOptions,
} from "@/lib/desktop/mutations";
import { type PartGroup, partLabel } from "@/lib/desktop/part-names";
import {
  type DesktopAppUpdateCheck,
  type DesktopPart,
  type DesktopStatus,
  desktopAppUpdateQueryOptions,
  desktopConnectionQueryOptions,
  desktopStatusQueryOptions,
  diagnostics,
  formatBytes,
  type IntelligenceReadiness,
  intelligenceReadinessQueryOptions,
  totalMemory,
} from "@/lib/desktop/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { appConfig } from "@/lib/generated/application-config";
import { queryClient } from "@/query-client";

const READINESS: Record<IntelligenceReadiness, string> = {
  ready: "Ready",
  starting: "Starting",
  stopped: "Stopped",
  degraded: "Not fully working",
  unknown: "Running",
};

/**
 * What OpenBot runs on this computer, what each part costs in memory, and Restart and Stop for each.
 *
 * Only inside OpenBot Desktop: the desktop app is what can see and control the containers, Docker and
 * the local Intelligence stack. In a browser there is nothing here to read.
 */
export function ThisComputerPage() {
  const { t } = useTranslation();
  const inDesktop = desktopShell() !== null;
  /*
   * Inside the desktop app: whether Turno runs on this computer or the app is connected to one that
   * runs somewhere else. Until the app has said which, neither is drawn, so the wrong one never shows.
   */
  const connection = useQuery({
    ...desktopConnectionQueryOptions(),
    enabled: inDesktop,
  }).data;
  const connected = connection?.mode === "connected";
  return (
    <SettingsPage
      description={
        connected
          ? t(
              "See where this app runs {{product}}, and its version and logs.",
              { product: appConfig.brand.productName },
            )
          : t(
              "What {{product}} runs on this computer and how much memory it uses. Restart a part when it gets stuck.",
              { product: appConfig.brand.productName },
            )
      }
      title={t("This computer")}
    >
      {!inDesktop ? (
        <PageSection>
          <PageEmpty>
            {t("This page is only in the {{product}} desktop app.", {
              product: appConfig.brand.productName,
            })}
          </PageEmpty>
        </PageSection>
      ) : !connection ? null : connection.mode === "connected" ? (
        <ConnectionSections
          address={connection.address}
          details={<ConnectedDetails />}
        />
      ) : (
        /*
         * The design's order: the app and its parts, then where it runs, then the back end and the
         * details (#358, Iris 28/11, frame "Este computador").
         */
        <ComputerSections
          whereRuns={connection.canConnect ? <ConnectInsteadSection /> : null}
        />
      )}
    </SettingsPage>
  );
}

/** Connected: nothing of Turno runs here, so only the app's own facts: its log folder and version. */
function ConnectedDetails() {
  const { t } = useTranslation();
  const status = useQuery(desktopStatusQueryOptions({ memory: false }));
  if (!status.data) return null;
  return (
    <PageSection title={t("Details")}>
      <PageRows>
        {status.data.logFolder && (
          <>
            <LogsRow folder={status.data.logFolder} />
            <Separator />
          </>
        )}
        <VersionRow status={status.data} />
      </PageRows>
    </PageSection>
  );
}

function ComputerSections({ whereRuns }: { whereRuns?: React.ReactNode }) {
  const { t } = useTranslation();
  // The quick read draws the page at once; the measured one fills the memory figures in after.
  const listed = useQuery(desktopStatusQueryOptions({ memory: false }));
  const measured = useQuery(desktopStatusQueryOptions({ memory: true }));
  const data = measured.data ?? listed.data;
  const readiness = useQuery({
    ...intelligenceReadinessQueryOptions(),
    enabled: Boolean(data?.intelligenceStack),
  });

  if (!data && (listed.isPending || measured.isPending))
    return <LoadingRows className="mt-4" rows={4} />;
  if (!data)
    return (
      <LoadError
        className="mt-4"
        message={t("Could not read what {{product}} runs on this computer.", {
          product: appConfig.brand.productName,
        })}
        onRetry={() => {
          void listed.refetch();
          void measured.refetch();
        }}
        retrying={listed.isFetching || measured.isFetching}
      />
    );
  const isMeasured = measured.data !== undefined;
  return (
    <>
      <TurnoSection measured={isMeasured} status={data} />
      {whereRuns}
      {data.intelligenceStack && (
        <IntelligenceSection
          measured={isMeasured}
          readiness={readiness.data}
          status={data}
        />
      )}
      <MachineSection readiness={readiness.data} status={data} />
    </>
  );
}

function TurnoSection({
  measured,
  status,
}: {
  /** Container memory has been read; before that a total would count the processes alone. */
  measured: boolean;
  status: DesktopStatus;
}) {
  const { t } = useTranslation();
  const restart = useMutation(restartOpenBotMutationOptions(queryClient));
  const stop = useMutation(stopOpenBotMutationOptions());
  const memory = totalMemory([...status.processes, ...status.containers]);
  const busy = restart.isPending || stop.isPending;
  return (
    <PageSection
      description={t(
        "What {{product}} runs on this computer and how much memory it uses. Restart a part when it gets stuck.",
        { product: appConfig.brand.productName },
      )}
      title={t("App")}
    >
      <PageRows>
        <Item size="sm">
          <RowMark>
            <IconCpu className="size-4" />
          </RowMark>
          <ItemContent>
            <ItemTitle>
              {status.openbotRunning ? t("Running") : t("Stopped")}
            </ItemTitle>
            <ItemDescription>
              {restart.isPending
                ? t("Restarting…")
                : stop.isPending
                  ? t("Stopping…")
                  : [
                      // Nothing until the containers are measured: a total of the processes alone
                      // would be a smaller number that then jumps.
                      // Turno's own machine has no containers to measure from here.
                      !measured || (status.vmState && memory === null)
                        ? null
                        : memory !== null
                          ? t("{{size}} in use", {
                              size: formatBytes(memory),
                            })
                          : t("Memory could not be measured."),
                      // Restart is the desktop app's supervisor bringing its own processes back.
                      status.openbotRunning && !status.openbotHeld
                        ? t(
                            "Started before the desktop app last opened; Stop it and start again to restart.",
                          )
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" ")}
            </ItemDescription>
            {restart.error || stop.error ? (
              <ItemDescription
                className="line-clamp-none text-destructive"
                role="alert"
              >
                {(restart.error ?? stop.error)?.message}
              </ItemDescription>
            ) : null}
          </ItemContent>
          {status.openbotRunning && (
            <ItemActions>
              {status.openbotHeld && (
                <Button
                  disabled={busy}
                  onClick={() => restart.mutate()}
                  size="sm"
                  variant="outline"
                >
                  {t("Restart")}
                </Button>
              )}
              <Button
                disabled={busy}
                onClick={() => stop.mutate()}
                size="sm"
                variant="outline"
              >
                {t("Stop")}
              </Button>
            </ItemActions>
          )}
        </Item>
        <PartRows
          group="bots"
          icon={IconTerminal2}
          parts={status.processes}
          separatorFirst
        />
        <PartRows
          group="bots"
          icon={IconBox}
          parts={status.containers}
          separatorFirst
        />
      </PageRows>
    </PageSection>
  );
}

function IntelligenceSection({
  measured,
  readiness,
  status,
}: {
  /** Container memory has been read. */
  measured: boolean;
  readiness: IntelligenceReadiness | undefined;
  status: DesktopStatus;
}) {
  const { t } = useTranslation();
  const intelligence = useMutation(intelligenceMutationOptions(queryClient));
  const running =
    status.intelligenceContainers.length > 0 && readiness !== "stopped";
  const memory = totalMemory(status.intelligenceContainers);
  return (
    <PageSection
      description={t(
        "Keeps your agents' conversations, skills and what they remember. {{product}} uses it while it runs.",
        { product: appConfig.brand.productName },
      )}
      title={t("Back end")}
    >
      <PageRows>
        <Item size="sm">
          <RowMark>
            <IconSparkles className="size-4" />
          </RowMark>
          <ItemContent>
            <ItemTitle>
              {running ? t(READINESS[readiness ?? "unknown"]) : t("Stopped")}
            </ItemTitle>
            <ItemDescription>
              {intelligence.isPending
                ? intelligence.variables === "start"
                  ? t("Starting…")
                  : t("Stopping…")
                : intelligence.error
                  ? intelligence.error.message
                  : !running
                    ? t("Not using memory while stopped.")
                    : !measured
                      ? null
                      : memory !== null
                        ? t("{{size}} in use", {
                            size: formatBytes(memory),
                          })
                        : t("Memory could not be measured.")}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            {running ? (
              <>
                <Button
                  disabled={intelligence.isPending}
                  onClick={async () => {
                    try {
                      await intelligence.mutateAsync("stop");
                      intelligence.mutate("start");
                    } catch {
                      // Error is shown via intelligence.error.
                    }
                  }}
                  size="sm"
                  variant="outline"
                >
                  {t("Restart")}
                </Button>
                <Button
                  disabled={intelligence.isPending}
                  onClick={() => intelligence.mutate("stop")}
                  size="sm"
                  variant="outline"
                >
                  {t("Stop")}
                </Button>
              </>
            ) : (
              <Button
                disabled={intelligence.isPending}
                onClick={() => intelligence.mutate("start")}
                size="sm"
                variant="outline"
              >
                {t("Start")}
              </Button>
            )}
          </ItemActions>
        </Item>
        <PartRows
          group="back-end"
          icon={IconBox}
          parts={status.intelligenceContainers}
          separatorFirst
        />
      </PageRows>
    </PageSection>
  );
}

function MachineSection({
  readiness,
  status,
}: {
  readiness: IntelligenceReadiness | undefined;
  status: DesktopStatus;
}) {
  const { t } = useTranslation();
  const [copied, setCopied] = React.useState(false);
  const [copyError, setCopyError] = React.useState<string | null>(null);
  return (
    <PageSection
      action={
        <div className="flex flex-col items-end gap-1">
          <Button
            onClick={async () => {
              setCopyError(null);
              try {
                await navigator.clipboard.writeText(
                  diagnostics(status, readiness),
                );
                setCopied(true);
                window.setTimeout(() => setCopied(false), 2000);
              } catch {
                setCopyError(t("Couldn't copy diagnostics."));
              }
            }}
            size="sm"
            variant="outline"
          >
            {copied ? t("Copied") : t("Copy diagnostics")}
          </Button>
          {copyError ? (
            <span className="text-destructive text-xs" role="alert">
              {copyError}
            </span>
          ) : null}
        </div>
      }
      title={t("Details")}
    >
      <PageRows>
        <Item size="sm">
          <RowMark>
            {status.vmState ? (
              <IconServer className="size-4" />
            ) : (
              <IconBrandDocker className="size-4" />
            )}
          </RowMark>
          <ItemContent>
            <ItemTitle>
              {status.vmState
                ? t("Turno machine")
                : status.engine === "podman"
                  ? "Podman"
                  : "Docker"}
            </ItemTitle>
          </ItemContent>
          <ItemActions>
            <span className="text-muted-foreground text-sm">
              {status.vmState === "starting"
                ? t("Starting…")
                : status.vmState === "running" ||
                    (!status.vmState && status.engine)
                  ? t("Running")
                  : t("Not running")}
            </span>
          </ItemActions>
        </Item>
        <Separator />
        <Item size="sm">
          <RowMark>
            <IconFolder className="size-4" />
          </RowMark>
          <ItemContent>
            <ItemTitle>{t("Installed in")}</ItemTitle>
            <ItemDescription className="line-clamp-none break-all">
              {status.root}
            </ItemDescription>
          </ItemContent>
        </Item>
        {status.logFolder && (
          <>
            <Separator />
            <LogsRow folder={status.logFolder} />
          </>
        )}
        <Separator />
        <VersionRow status={status} />
      </PageRows>
    </PageSection>
  );
}

/**
 * Where the desktop app keeps its log, with Open log folder, so a person can share the file when
 * they ask for help. The desktop app opens its own folder; nothing here names a path to open.
 */
function LogsRow({ folder }: { folder: string }) {
  const { t } = useTranslation();
  const open = useMutation(openLogFolderMutationOptions());
  return (
    <Item size="sm">
      <RowMark>
        <IconFileText className="size-4" />
      </RowMark>
      <ItemContent>
        <ItemTitle>{t("Logs")}</ItemTitle>
        <ItemDescription className="line-clamp-none">
          {t(
            "Logs stay on this computer and leave out your keys and messages. Share them when you ask for help.",
          )}
        </ItemDescription>
        <ItemDescription className="line-clamp-none break-all">
          {folder}
        </ItemDescription>
        {open.error && (
          <ItemDescription
            className="line-clamp-none text-destructive"
            role="alert"
          >
            {t("Couldn't open the log folder. Find it at the path above.")}
          </ItemDescription>
        )}
      </ItemContent>
      <ItemActions>
        <Button
          disabled={open.isPending}
          onClick={() => open.mutate()}
          size="sm"
          variant="outline"
        >
          {t("Open log folder")}
        </Button>
      </ItemActions>
    </Item>
  );
}

/**
 * The desktop app's version, with Check for updates. The same check as Check for Updates… in the
 * tray: the app reads its update feed at once and says what it found. On Windows, which has no menu
 * bar, this and the tray are the places to ask.
 *
 * A build that never updates itself (internal, candidate, or without the updater) says so up front
 * in the setup window's words, with no button: the tray and the menus don't offer the check either.
 */
function VersionRow({ status }: { status: DesktopStatus }) {
  const { t } = useTranslation();
  const check = useMutation(checkAppUpdateMutationOptions(queryClient));
  const install = useMutation(installAppUpdateMutationOptions(queryClient));
  // The download's progress, asked twice a second from the click on, as the banner asks once it
  // sees an install under way.
  const offer = useQuery({
    ...desktopAppUpdateQueryOptions(),
    refetchInterval: install.isPending ? 500 : false,
  });
  const progress = offer.data?.installing ?? null;
  const installing = install.isPending || progress !== null;
  const found = check.data;
  // An older desktop app doesn't say, and its check answers for itself. No button until the first
  // answer, so a build that doesn't update itself never shows one for a moment.
  const updatesItself = offer.data?.updatesItself !== false;
  return (
    <Item size="sm">
      <RowMark>
        <IconInfoCircle className="size-4" />
      </RowMark>
      <ItemContent>
        <ItemTitle>
          {t("Version {{version}}", { version: status.version })}
        </ItemTitle>
        <ItemDescription className="line-clamp-none">
          {status.build}
        </ItemDescription>
        {!updatesItself && (
          <ItemDescription className="line-clamp-none text-foreground">
            {t(branded(DOESNT_UPDATE_ITSELF))}
          </ItemDescription>
        )}
        {found && !check.isPending && (
          <ItemDescription
            className="line-clamp-none text-foreground"
            role="status"
          >
            {checked(found, t)}
          </ItemDescription>
        )}
        {check.error && (
          <ItemDescription
            className="line-clamp-none text-destructive"
            role="alert"
          >
            {reason(check.error)}
          </ItemDescription>
        )}
        {install.error && !installing && (
          <ItemDescription
            className="line-clamp-none text-destructive"
            role="alert"
          >
            {t("Couldn't install the update: {{reason}}", {
              reason: reason(install.error),
            })}
          </ItemDescription>
        )}
      </ItemContent>
      {updatesItself && !offer.isLoading && (
        <ItemActions>
          {found?.found === "available" ? (
            <Button
              disabled={installing && !progress?.waitingConversations}
              onClick={() =>
                install.mutate(Boolean(progress?.waitingConversations))
              }
              size="sm"
            >
              {progress?.waitingConversations
                ? t("Update now")
                : installing
                  ? t(describe(progress))
                  : t("Update and restart")}
            </Button>
          ) : (
            <Button
              disabled={check.isPending}
              onClick={() => check.mutate()}
              size="sm"
              variant="outline"
            >
              {check.isPending ? t("Checking…") : t("Check for updates")}
            </Button>
          )}
        </ItemActions>
      )}
    </Item>
  );
}

/** What a check found, in a sentence. */
function checked(found: DesktopAppUpdateCheck, t: TFunction): string {
  switch (found.found) {
    case "available":
      return t("{{product}} {{version}} is available.", {
        product: appConfig.brand.productName,
        version: found.version,
      });
    case "upToDate":
      return t("{{product}} {{version}} is up to date.", {
        product: appConfig.brand.productName,
        version: found.current,
      });
    case "installing":
      return t(
        "{{product}} is downloading {{version}} and restarts when it's done.",
        {
          product: appConfig.brand.productName,
          version: found.version,
        },
      );
    case "notOffered":
      return t(branded(DOESNT_UPDATE_ITSELF));
  }
}

/** The desktop app refuses with its own sentence, as a plain string. */
function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Each container or process as a read-only row: what it is for, and its memory as the value. */
function PartRows({
  icon: Icon,
  parts,
  group,
  separatorFirst = false,
}: {
  icon: React.ComponentType<{ className?: string }>;
  parts: DesktopPart[];
  group: PartGroup;
  separatorFirst?: boolean;
}) {
  const { t } = useTranslation();
  return parts.map((part, index) => (
    <React.Fragment key={part.name}>
      {(separatorFirst || index > 0) && <Separator />}
      <Item size="sm">
        <RowMark>
          <Icon className="size-4" />
        </RowMark>
        <ItemContent>
          <ItemTitle className="font-normal">
            {t(partLabel(part.name, group))}
          </ItemTitle>
        </ItemContent>
        <ItemActions>
          <span className="text-muted-foreground text-sm tabular-nums">
            {part.memoryBytes === null ? "—" : formatBytes(part.memoryBytes)}
          </span>
        </ItemActions>
      </Item>
    </React.Fragment>
  ));
}
