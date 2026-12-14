import { isPersonBrowserId } from "@openbot/shared/openbot-browser";
import {
  IconBolt,
  IconDeviceDesktop,
  IconDeviceDesktopOff,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ClearBrowserDialog,
  useClearBrowserData,
} from "@/components/browser/browser-bar";
import { ConfirmDialog } from "@/components/layout/confirm-dialog";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { StaggerItem } from "@/components/layout/stagger";
import { UnavailableState } from "@/components/layout/unavailable";
import { FolderPath } from "@/components/manage/folder-path";
import { SettingsPage } from "@/components/settings/settings-page";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { LoadError, LoadingRows } from "@/components/ui/load-state";
import { Separator } from "@/components/ui/separator";
import i18n from "@/i18n";
import { useBotNames } from "@/lib/agents/bot-names";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { clearBrowserMutationOptions } from "@/lib/browser/mutations";
import { isServiceUnavailable } from "@/lib/client";
import {
  type HostAccessPendingOperation,
  type HostFolderGrant,
  hostAccessQueryOptions,
  requestHostFolderGrantMutationOptions,
  revokeHostFolderGrantMutationOptions,
  stopHostAccessMutationOptions,
} from "@/lib/computers/host-access";
import { setComputerStateMutationOptions } from "@/lib/computers/mutations";
import {
  type ComputerProfile,
  computerFleetQueryOptions,
} from "@/lib/computers/queries";
import {
  deploymentCapabilitiesQueryOptions,
  useNoBotComputers,
} from "@/lib/deployment/queries";
import { useManagePaths } from "@/lib/manage-paths";

/** One row's identity: the computer, and on a shared computer the Bot's seat on it. */
function rowId(computer: ComputerProfile): string {
  return `${computer.computer}|${computer.botId ?? ""}`;
}

/**
 * A person's own OpenBot browser, the one Teach a Bot records in. It is listed beside the Bots' browsers, under an id
 * that is no Bot's, so it read "A Bot no longer here" until it was named for what it is.
 */
function isOwnBrowser(computer: ComputerProfile): boolean {
  return computer.botId !== undefined && isPersonBrowserId(computer.botId);
}

/**
 * `children` are sections only the team edition's Admin adds below the page's own (the admin's
 * controls for these). The personal edition's Settings renders this page with none.
 *
 * In the personal edition this is one person's one computer. What only a team can act on goes: the
 * notice about giving each person a computer of their own, whose seat a row is, and where its
 * traffic leaves. Each Bot's browser stays, with Stop and Reset, because this is the one place the
 * person can sign a Bot out of everything.
 */
export function ComputersPage({
  children,
  only,
}: {
  children?: ReactNode;
  /**
   * One half of the page for a tab of the redesign (#358): the folders, or the agents' browsers.
   * Without it, the whole page: the personal edition's folders and browsers together.
   */
  only?: "folders" | "agents";
} = {}) {
  const { t } = useTranslation();
  const paths = useManagePaths();
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  /** The row currently running a stop/reset request. */
  const [busy, setBusy] = useState<string | null>(null);
  /** Reset deletes the browser profiles, so it requires confirmation. */
  const [confirming, setConfirming] = useState<ComputerProfile | null>(null);
  /** Updating restarts a running computer mid-task, so it is confirmed too. */
  const [confirmingUpdate, setConfirmingUpdate] =
    useState<ComputerProfile | null>(null);
  const queryClient = useQueryClient();
  const nameFor = useBotNames();
  /*
   * The person's own OpenBot browser is cleared the way Teach a Bot clears it: a recording in it ends first, and its
   * Recorder connection ends with the profile. A Bot's Reset does neither.
   */
  const clearOwnBrowser = useMutation(clearBrowserMutationOptions(queryClient));
  const clearing = useClearBrowserData(clearOwnBrowser);

  /*
   * An OpenBot with no computers for Bots has no list to read: the server refuses it, and "Couldn't
   * load the computers. Reload the page." sent a person to retry what can never work. So the list
   * waits until the deployment has said whether there are computers, and is not asked for where
   * there are none. (From CopilotKit/OpenBot, MIT, #1676.)
   */
  const noComputers = useNoBotComputers();
  const fleet = useQuery({
    ...computerFleetQueryOptions(),
    enabled: noComputers === false,
  });
  const hostAccess = useQuery(hostAccessQueryOptions());
  const agents = useQuery(agentListQueryOptions());
  const setState = useMutation(setComputerStateMutationOptions(queryClient));
  const requestGrant = useMutation(
    requestHostFolderGrantMutationOptions(queryClient),
  );
  const revokeGrant = useMutation(
    revokeHostFolderGrantMutationOptions(queryClient),
  );
  const stopHostAccess = useMutation(
    stopHostAccessMutationOptions(queryClient),
  );

  const computers = fleet.data?.computers ?? null;
  const isolation = fleet.data?.isolation ?? null;
  const fleetUnavailable = isServiceUnavailable(fleet.error);
  /*
   * A list that could not be read. A refused stop, reset or update is said beside the buttons
   * instead, because the top of this page is a long scroll away from them.
   */
  const problem =
    fleet.error && !fleetUnavailable ? t("Couldn't load the computers.") : null;
  /** The folder revoke or the stop asked about first, kept while the dialog closes. */
  const [hostAsk, setHostAsk] = useState<
    { kind: "revoke"; grant: HostFolderGrant } | { kind: "stop" } | null
  >(null);
  const [askingHost, setAskingHost] = useState(false);
  const askHost = (
    which: { kind: "revoke"; grant: HostFolderGrant } | { kind: "stop" },
  ) => {
    setHostAsk(which);
    setAskingHost(true);
  };
  const hostProblem = requestGrant.error
    ? requestGrant.error.message
    : // A refused revoke or stop is said in the dialog that asked, while it is open.
      askingHost
      ? null
      : revokeGrant.error
        ? revokeGrant.error.message
        : stopHostAccess.error
          ? stopHostAccess.error.message
          : null;
  /* The rows carry `FolderPath` from #206: the real path under the folder name. */
  const foldersSection = (
    <>
      <HostFoldersSection
        botIds={(agents.data ?? []).map((agent) => agent.id)}
        connected={hostAccess.data?.connected ?? false}
        desktop={hostAccess.data?.desktop !== false}
        grants={hostAccess.data?.grants ?? []}
        loadError={hostAccess.error ? hostAccess.error.message : null}
        loading={hostAccess.isPending || agents.isPending}
        onRetryHostAccess={() => void hostAccess.refetch()}
        retryingHostAccess={hostAccess.isFetching}
        nameFor={nameFor}
        onGrant={(botId) => requestGrant.mutate({ botId })}
        onRevoke={(grantId) => {
          const grant = hostAccess.data?.grants.find(
            (one) => one.id === grantId,
          );
          if (!grant) return;
          revokeGrant.reset();
          askHost({ kind: "revoke", grant });
        }}
        onStop={() => {
          stopHostAccess.reset();
          askHost({ kind: "stop" });
        }}
        pending={hostAccess.data?.pending ?? []}
        personal={personal}
        problem={hostProblem}
        requestingBotId={
          requestGrant.isPending
            ? (requestGrant.variables?.botId ?? null)
            : null
        }
        revokingGrantId={
          revokeGrant.isPending
            ? (revokeGrant.variables?.grantId ?? null)
            : null
        }
        stopping={stopHostAccess.isPending}
      />
      <ConfirmDialog
        action={
          hostAsk?.kind === "stop" ? t("Stop folder access") : t("Revoke")
        }
        error={
          hostAsk?.kind === "stop" ? stopHostAccess.error : revokeGrant.error
        }
        onConfirm={() => {
          const done = { onSuccess: () => setAskingHost(false) };
          if (hostAsk?.kind === "stop") stopHostAccess.mutate(undefined, done);
          else if (hostAsk?.kind === "revoke")
            revokeGrant.mutate({ grantId: hostAsk.grant.id }, done);
        }}
        onOpenChange={setAskingHost}
        open={askingHost}
        pending={
          hostAsk?.kind === "stop"
            ? stopHostAccess.isPending
            : revokeGrant.isPending
        }
        pendingAction={
          hostAsk?.kind === "stop" ? t("Stopping…") : t("Revoking…")
        }
        title={
          hostAsk?.kind === "revoke"
            ? t("Revoke {{name}}'s access to {{folder}}?", {
                name: nameFor(hostAsk.grant.botId),
                folder: hostAsk.grant.displayName,
              })
            : t("Stop folder access for every Bot?")
        }
      >
        <p>
          {hostAsk?.kind === "revoke"
            ? t(
                "{{name}} can't read this folder anymore. You can choose it again.",
                { name: nameFor(hostAsk.grant.botId) },
              )
            : t(
                "No Bot can read a folder on this computer until you choose its folders again.",
              )}
        </p>
      </ConfirmDialog>
    </>
  );
  if (only === "folders") return <>{foldersSection}</>;

  const run = (
    computer: ComputerProfile,
    action: "stop" | "reset" | "update",
  ) => {
    setBusy(rowId(computer));
    setConfirming(null);
    setConfirmingUpdate(null);
    setState.mutate(
      {
        action,
        computer: computer.computer,
        ...(computer.botId ? { botId: computer.botId } : {}),
      },
      { onSettled: () => setBusy(null) },
    );
  };

  /**
   * Whose computer a row is, in the words the rest of Admin uses.
   *
   * A person's computer is named for the person. An isolated Bot's is named for the Bot. On a shared
   * computer a row is one person's seat on one Bot, so it names both.
   */
  const titleOf = (computer: ComputerProfile): string => {
    if (isOwnBrowser(computer)) {
      if (personal) return t("Your Turno browser");
      const owner = computer.person?.name ?? computer.person?.email;
      return owner
        ? t("{{owner}}'s Turno browser", { owner })
        : t("A person's Turno browser");
    }
    // One person, so a row is one of their Bots.
    if (personal)
      return computer.botId ? nameFor(computer.botId) : t("Computer");
    const person =
      computer.person?.name ?? computer.person?.email ?? computer.personId;
    if (computer.kind === "person") {
      return computer.botId
        ? `${person} · ${nameFor(computer.botId)}`
        : t("{{person}}'s computer", { person });
    }
    return computer.botId ? nameFor(computer.botId) : computer.computer;
  };

  /** What a row carries, said once before its state. */
  const scopeOf = (computer: ComputerProfile): string => {
    if (isOwnBrowser(computer))
      return t("Their own browser for Teach an agent");
    if (computer.kind === "person") {
      return computer.botId
        ? t("This person's profile and folder for this agent")
        : t("Runs every agent this person uses");
    }
    return isolation === "shared"
      ? t("This agent's profile from before each person had their own")
      : t("Isolated: a computer of its own, shared by everyone who uses it");
  };

  /** Whether its browser runs, and when it starts again. */
  const stateOf = (computer: ComputerProfile): string => {
    const since = computer.running
      ? t("Browser running since {{time}}", {
          time: new Date(computer.startedAt ?? "").toLocaleTimeString(
            i18n.language,
          ),
        })
      : t("No browser running");
    if (!isOwnBrowser(computer))
      return computer.running
        ? since
        : t("{{since}}. It starts when the agent next needs it.", { since });
    // In the team edition the row already says it is that person's browser for Teach a Bot.
    if (!personal) return since;
    return computer.running
      ? t("{{since}}. You record in it with Teach an agent.", { since })
      : t("{{since}}. It opens when you record with Teach an agent.", {
          since,
        });
  };

  return (
    <SettingsPage
      description={
        personal
          ? t(
              "Your agents share one computer. Each agent keeps its own browser profile there, which keeps it signed in. A command one agent runs can still read another agent's files.",
            )
          : t(
              "Each person's computer, and each isolated agent's. Every agent keeps its own browser profile on it, which keeps that agent signed in. Resetting a computer signs every agent on it out of everything.",
            )
      }
      title={personal ? t("Folders and browser") : t("Computers")}
    >
      {personal ? null : isolation === "shared" ? (
        <div className="mt-4 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
          <p>
            <span className="font-medium">
              {t("Every person's agents run on one computer.")}
            </span>{" "}
            {t(
              "Each person keeps their own browser profile and folder for each agent, so logins aren't shared. A command one agent runs can still read another's files.",
            )}
          </p>
          <details className="mt-2 text-xs">
            <summary className="cursor-pointer font-medium text-primary underline-offset-2 outline-none hover:underline focus-visible:underline focus-visible:ring-3 focus-visible:ring-ring">
              {t("See how to configure")}
            </summary>
            <p className="mt-2">
              {t("To give each person a computer of their own, set")}{" "}
              <code className="rounded bg-foreground/5 px-1.5 py-0.5 font-mono text-xs">
                COMPUTER_SUPERVISOR_URL
              </code>{" "}
              {t("on the server, then restart Turno.")}
            </p>
          </details>
        </div>
      ) : isolation === "per-person" ? (
        <p className="mt-4 rounded-md border border-border bg-muted/40 px-3 py-2 text-muted-foreground text-sm">
          {t(
            "Each person has their own computer, and every agent they use runs on it, public agents made by other people included. Each agent keeps its own browser profile and folder there, but a command one agent runs can reach anything else on that person's computer. An isolated agent has a computer of its own.",
          )}
        </p>
      ) : null}

      {only === "agents" ? null : foldersSection}

      <PageSection
        title={
          personal
            ? t("Your agents' browsers")
            : t("Computers in this deployment")
        }
      >
        {setState.error ? (
          <p
            className="mb-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm"
            role="alert"
          >
            {setState.error.message}
          </p>
        ) : null}
        {noComputers ? (
          <PageEmpty
            icon={IconDeviceDesktopOff}
            title={t("No computers for agents")}
          >
            {t(
              "Agents can't browse or run commands on this Turno. Set up computers for agents, and they show up here.",
            )}
          </PageEmpty>
        ) : fleetUnavailable ? (
          <UnavailableState title={t("Computers are unavailable")}>
            {t(
              "This installation doesn't run the computer fleet service, so there are no computers to list here.",
            )}
          </UnavailableState>
        ) : computers === null && problem ? (
          <LoadError
            message={problem}
            onRetry={() => void fleet.refetch()}
            retrying={fleet.isFetching}
          />
        ) : computers === null ? (
          <LoadingRows rows={3} />
        ) : computers.length === 0 ? (
          <PageEmpty
            icon={IconDeviceDesktop}
            title={personal ? t("No browsers yet") : t("No computers yet")}
          >
            {personal
              ? t("One starts the first time an agent opens a page.")
              : t("One shows up the first time an agent opens a page.")}
          </PageEmpty>
        ) : (
          <PageRows>
            {computers.map((computer, index) => (
              <StaggerItem index={index} key={rowId(computer)}>
                <Item className="flex-wrap" size="sm">
                  <ItemContent>
                    <ItemTitle title={computer.computer}>
                      {titleOf(computer)}
                    </ItemTitle>
                    <ItemDescription>
                      {personal ? null : `${scopeOf(computer)} · `}
                      {stateOf(computer)}
                      {personal
                        ? null
                        : ` · ${
                            computer.egress === undefined
                              ? t("Egress not reported")
                              : computer.egress === null
                                ? t("Leaves directly")
                                : t("Leaves through {{egress}}", {
                                    egress: computer.egress,
                                  })
                          }`}
                      {computer.updateAvailable
                        ? ` · ${t("Update available")}`
                        : ""}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions className="max-sm:w-full max-sm:justify-end">
                    {computer.updateAvailable ? (
                      <Button
                        disabled={busy === rowId(computer)}
                        onClick={() => setConfirmingUpdate(computer)}
                        size="sm"
                        variant="outline"
                      >
                        {t("Update computer")}
                      </Button>
                    ) : null}
                    <Button
                      disabled={busy === rowId(computer) || !computer.running}
                      onClick={() => void run(computer, "stop")}
                      size="sm"
                      variant="outline"
                    >
                      {busy === rowId(computer)
                        ? t("Working…")
                        : t("Stop browser")}
                    </Button>
                    {personal && isOwnBrowser(computer) ? (
                      <Button
                        disabled={
                          busy === rowId(computer) || clearOwnBrowser.isPending
                        }
                        onClick={clearing.ask}
                        size="sm"
                        variant="outline"
                      >
                        {t("Clear browser data")}
                      </Button>
                    ) : (
                      <Button
                        disabled={busy === rowId(computer)}
                        onClick={() => setConfirming(computer)}
                        size="sm"
                        variant="outline"
                      >
                        {t("Reset")}
                      </Button>
                    )}
                  </ItemActions>
                </Item>
                {index !== computers.length - 1 && <Separator />}
              </StaggerItem>
            ))}
          </PageRows>
        )}
      </PageSection>

      {/*
       * A DIALOG RATHER THAN AN INLINE CONFIRM. Resetting signs a Bot out of everything it has ever
       * logged into and cannot be undone, and the row it was confirmed on was one of several
       * identical-looking rows. The dialog names whose computer it is, so the sentence somebody
       * agrees to says which computer it destroys.
       */}
      <Dialog
        onOpenChange={(open) => {
          if (!open) setConfirming(null);
        }}
        open={confirming !== null}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {personal
                ? confirming?.botId
                  ? t("Reset {{name}}'s browser?", {
                      name: nameFor(confirming.botId),
                    })
                  : t("Reset the computer?")
                : t("Reset {{name}}?", {
                    name: confirming ? titleOf(confirming) : "",
                  })}
            </DialogTitle>
            <DialogDescription>
              {confirming?.kind === "person" && !confirming.botId
                ? t(
                    "Every agent's profile on this person's computer is deleted. Each is signed out of every service and starts clean.",
                  )
                : confirming && isOwnBrowser(confirming)
                  ? t(
                      "Its profile is deleted. The person is signed out of every site they signed in to in it.",
                    )
                  : t(
                      "Its profile is deleted. The agent is signed out of every service and starts clean.",
                    )}{" "}
              {t("You can't undo this.")}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              onClick={() => setConfirming(null)}
              size="sm"
              variant="ghost"
            >
              {t("Cancel")}
            </Button>
            <Button
              disabled={confirming !== null && busy === rowId(confirming)}
              onClick={() => {
                if (confirming) void run(confirming, "reset");
              }}
              size="sm"
              variant="destructive"
            >
              {confirming !== null && busy === rowId(confirming)
                ? t("Resetting…")
                : t("Reset it")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ClearBrowserDialog
        clear={clearOwnBrowser}
        onOpenChange={clearing.setAsking}
        open={clearing.asking}
      />

      <Dialog
        onOpenChange={(open) => {
          if (!open) setConfirmingUpdate(null);
        }}
        open={confirmingUpdate !== null}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t("Update {{name}}?", {
                name: confirmingUpdate ? titleOf(confirmingUpdate) : "",
              })}
            </DialogTitle>
            <DialogDescription>
              {t(
                "It moves to the computer image {{deployment}} now runs. Its files and sign-ins are kept. If it's running, it restarts and stops what it's doing.",
                { deployment: paths.deploymentName },
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              onClick={() => setConfirmingUpdate(null)}
              size="sm"
              variant="ghost"
            >
              {t("Cancel")}
            </Button>
            <Button
              disabled={
                confirmingUpdate !== null && busy === rowId(confirmingUpdate)
              }
              onClick={() => {
                if (confirmingUpdate) void run(confirmingUpdate, "update");
              }}
              size="sm"
            >
              {confirmingUpdate !== null && busy === rowId(confirmingUpdate)
                ? t("Updating…")
                : t("Update it")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* What Stop, Reset and Update do, which is about computers: not said where there are none. */}
      {noComputers ? null : personal ? (
        <p className="mt-4 text-muted-foreground text-sm">
          <strong>{t("Stop browser")}</strong>{" "}
          {t(
            "closes a browser and keeps its sign-ins. It starts again the next time it's needed.",
          )}{" "}
          <strong>{t("Reset")}</strong>{" "}
          {t(
            "deletes an agent's browser profile and signs it out of everything.",
          )}{" "}
          {computers?.some(isOwnBrowser) ? (
            <>
              <strong>{t("Clear browser data")}</strong>{" "}
              {t("does the same for your Turno browser.")}{" "}
            </>
          ) : null}
          {t("Each shows in")}{" "}
          <Link className="underline" {...paths.audit()}>
            {t(paths.auditLabel)}
          </Link>
          .
        </p>
      ) : (
        <p className="mt-4 text-muted-foreground text-sm">
          <strong>{t("Stop")}</strong>{" "}
          {t(
            "closes the computer's browsers and keeps their logins. It starts again the next time an agent needs it.",
          )}{" "}
          <strong>{t("Reset")}</strong>{" "}
          {t(
            "deletes the profiles and signs every agent on it out of everything.",
          )}{" "}
          <strong>{t("Update computer")}</strong>{" "}
          {t(
            "shows when a computer runs an older image. It moves the computer to the new one and keeps its files and sign-ins. All three show in",
          )}{" "}
          <Link className="underline" {...paths.audit()}>
            {t(paths.auditLabel)}
          </Link>
          .
        </p>
      )}
      {children}
    </SettingsPage>
  );
}

type HostFoldersSectionProps = {
  botIds: string[];
  connected: boolean;
  /** This OpenBot runs in OpenBot Desktop. Without it no folder can ever be chosen here. */
  desktop: boolean;
  grants: HostFolderGrant[];
  loadError: string | null;
  loading: boolean;
  onRetryHostAccess: () => void;
  retryingHostAccess: boolean;
  nameFor: (botId: string) => string;
  onGrant: (botId: string) => void;
  onRevoke: (grantId: string) => void;
  onStop: () => void;
  pending: HostAccessPendingOperation[];
  /**
   * The personal edition, where the person reading is the one OpenBot Desktop asks. In the team
   * edition the desktop's owner may be somebody else, so a waiting request names them instead.
   */
  personal: boolean;
  problem: string | null;
  requestingBotId: string | null;
  revokingGrantId: string | null;
  stopping: boolean;
};

function HostFoldersSection({
  botIds: knownBotIds,
  connected,
  desktop,
  grants,
  loadError,
  loading,
  nameFor,
  onRetryHostAccess,
  retryingHostAccess,
  onGrant,
  onRevoke,
  onStop,
  pending,
  personal,
  problem,
  requestingBotId,
  revokingGrantId,
  stopping,
}: HostFoldersSectionProps) {
  const { t } = useTranslation();
  const paths = useManagePaths();
  const botIds = Array.from(
    new Set([
      ...knownBotIds,
      ...grants.map((grant) => grant.botId),
      // Stop folder access is addressed to every Bot ("*"), not one: it is no Bot's row.
      ...pending.map((one) => one.botId).filter((botId) => botId !== ALL_BOTS),
    ]),
  ).sort((left, right) => nameFor(left).localeCompare(nameFor(right)));

  return (
    <>
      {pending.length > 0 ? (
        <PageSection
          description={t(
            "Each edit and each command in a released folder asks first. This only appears while something is waiting.",
          )}
          title={t("Waiting for you")}
        >
          <PageRows>
            {pending.map((operation) => (
              <Item key={operation.operationId} size="sm">
                <ItemContent>
                  <ItemTitle>
                    {operation.displayName ?? nameFor(operation.botId)}
                  </ItemTitle>
                  <ItemDescription>
                    {t(
                      "The desktop app is asking in a window on this computer.",
                    )}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <span className="rounded-full bg-amber-500/15 px-2 py-0.5 font-medium text-amber-700 text-xs">
                    {t("New request")}
                  </span>
                </ItemActions>
              </Item>
            ))}
          </PageRows>
        </PageSection>
      ) : null}
      <PageSection
        description={t(
          "Choose folders an agent can read on this computer. The desktop app asks before each edit or command. The folder stays allowed until you remove it.",
        )}
        title={t("Folders on this computer")}
      >
        {loadError ? (
          <LoadError
            className="mb-3"
            message={loadError}
            onRetry={onRetryHostAccess}
            retrying={retryingHostAccess}
          />
        ) : null}
        {problem ? (
          <p
            className="mb-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm"
            role="alert"
          >
            {problem}
          </p>
        ) : null}

        {desktop && !connected && !loading ? (
          <p className="mb-3 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
            {t(
              "The desktop app is offline. Open it to approve folders or run commands.",
            )}
          </p>
        ) : null}

        {loading ? (
          <LoadingRows rows={3} />
        ) : !desktop ? (
          <PageEmpty icon={IconDeviceDesktop} title={t("Needs Turno Desktop")}>
            {t(
              "This Turno isn't running in the desktop app. Use Turno Desktop to let agents read folders on this computer.",
            )}
          </PageEmpty>
        ) : botIds.length === 0 ? (
          <PageEmpty icon={IconBolt} title={t("No agents yet")}>
            {t("Create one, then choose its folders.")}
          </PageEmpty>
        ) : (
          <div className="flex flex-col gap-3">
            {botIds.map((botId, index) => (
              <StaggerItem index={index} key={botId}>
                <div className="rounded-lg border border-border bg-background p-3">
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      <p className="truncate font-medium text-sm">
                        {nameFor(botId)}
                      </p>
                      <p className="text-muted-foreground text-sm">
                        {summaryFor(botId, grants, pending)}
                      </p>
                    </div>
                    <Button
                      disabled={!connected || requestingBotId === botId}
                      onClick={() => onGrant(botId)}
                      size="sm"
                      variant="outline"
                    >
                      {requestingBotId === botId
                        ? t("Waiting…")
                        : t("Choose folder")}
                    </Button>
                  </div>
                  <FolderGrantList
                    botId={botId}
                    grants={grants}
                    onRevoke={onRevoke}
                    pending={pending}
                    personal={personal}
                    revokingGrantId={revokingGrantId}
                  />
                </div>
              </StaggerItem>
            ))}
          </div>
        )}

        {desktop ? (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-muted-foreground text-sm">
            <p>
              {t(
                "Folders are read-only. When an agent needs to write, the desktop app asks you first.",
              )}
            </p>
            <div className="flex items-center gap-3">
              <Button
                disabled={!connected || stopping}
                onClick={onStop}
                size="sm"
                variant="outline"
              >
                {stopping ? t("Stopping…") : t("Stop folder access")}
              </Button>
              <Link className="underline" {...paths.audit()}>
                {t("Open {{page}}", { page: t(paths.auditLabel) })}
              </Link>
            </div>
          </div>
        ) : null}
      </PageSection>
    </>
  );
}

function FolderGrantList({
  botId,
  grants,
  onRevoke,
  pending,
  personal,
  revokingGrantId,
}: {
  botId: string;
  grants: HostFolderGrant[];
  onRevoke: (grantId: string) => void;
  pending: HostAccessPendingOperation[];
  personal: boolean;
  revokingGrantId: string | null;
}) {
  const { t } = useTranslation();
  const botGrants = grants.filter(
    (grant) => grant.botId === botId && !grant.revoked,
  );
  const botPending = pending.filter((request) => request.botId === botId);

  if (botGrants.length === 0 && botPending.length === 0) return null;

  return (
    <div className="mt-2 flex flex-col gap-2">
      {botGrants.map((grant) => (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-background px-3 py-2"
          key={grant.id}
        >
          <div className="min-w-0">
            <p className="truncate font-medium text-sm">{grant.displayName}</p>
            {grant.root ? <FolderPath path={grant.root} /> : null}
            <p className="text-muted-foreground text-xs">
              {personal
                ? t("Read-only")
                : t("Approved by {{owner}} · Read-only", {
                    owner: ownerLabel(grant),
                  })}
            </p>
          </div>
          <Button
            disabled={revokingGrantId === grant.id}
            onClick={() => onRevoke(grant.id)}
            size="sm"
            variant="ghost"
          >
            {revokingGrantId === grant.id ? t("Revoking…") : t("Revoke")}
          </Button>
        </div>
      ))}
      {botPending.map((request) => (
        <div
          className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm"
          key={request.operationId}
        >
          {pendingSentence(request, personal)}
        </div>
      ))}
    </div>
  );
}

function summaryFor(
  botId: string,
  grants: HostFolderGrant[],
  pending: HostAccessPendingOperation[],
) {
  const active = grants.filter(
    (grant) => grant.botId === botId && !grant.revoked,
  ).length;
  const waiting = pending.filter((request) => request.botId === botId).length;
  const parts = [];
  if (active > 0)
    parts.push(
      i18n.t(
        active === 1
          ? "{{count}} read-only folder"
          : "{{count}} read-only folders",
        { count: active },
      ),
    );
  if (waiting > 0)
    parts.push(
      i18n.t(
        waiting === 1
          ? "{{count}} pending request"
          : "{{count}} pending requests",
        { count: waiting },
      ),
    );
  return parts.length > 0 ? parts.join(" · ") : i18n.t("No folders approved.");
}

/** The Bot id Stop folder access is addressed to: every Bot at once. */
const ALL_BOTS = "*";

function ownerLabel(grant: { ownerName?: string; ownerEmail?: string }) {
  return grant.ownerName ?? grant.ownerEmail ?? i18n.t("the desktop owner");
}

/**
 * What a folder request still open is waiting on, as a sentence.
 *
 * Reading and listing need nobody's answer, so they say only what is happening. A folder, a file
 * change or a command waits for the person at the computer: in the personal edition that is the
 * person reading, so it says OpenBot Desktop is asking them, in a window. It used to say "waiting for
 * approval from the desktop owner" to the desktop's owner, and "Listing files from the desktop owner".
 */
function pendingSentence(
  request: HostAccessPendingOperation,
  personal: boolean,
): string {
  switch (request.kind) {
    case "list_files":
      return i18n.t("Listing files.");
    case "read_file":
      return i18n.t("Reading a file.");
    case "cancel":
    case "stop":
      return i18n.t("Stopping folder work.");
  }
  if (personal) {
    switch (request.kind) {
      case "write_file":
        return i18n.t(
          "A file change is waiting for you. Turno Desktop is asking you in a window.",
        );
      case "run_command":
        return i18n.t(
          "A command is waiting for you or still running. Turno Desktop asks you in a window.",
        );
      default:
        return i18n.t(
          "Folder access is waiting for you. Turno Desktop is asking you in a window.",
        );
    }
  }
  const owner = ownerLabel(request);
  switch (request.kind) {
    case "write_file":
      return i18n.t(
        "File change waiting for approval from {{owner}}, or to finish.",
        { owner },
      );
    case "run_command":
      return i18n.t(
        "Command waiting for approval from {{owner}}, or to finish.",
        { owner },
      );
    default:
      return i18n.t("Folder access waiting for approval from {{owner}}.", {
        owner,
      });
  }
}
