import { IconBrandSlack, IconLink } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/layout/confirm-dialog";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { VendorMark } from "@/components/plugins/vendor-mark";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { appConfig } from "@/lib/generated/application-config";
import {
  connectGithubMutationOptions,
  issueSlackCodeMutationOptions,
  type SlackLinkCode,
  startGithubDeviceMutationOptions,
  unlinkMutationOptions,
} from "@/lib/identity/mutations";
import {
  type GithubDevice,
  githubDeviceStatusQueryOptions,
  type IdentityProviders,
  identityKeys,
  identityProvidersQueryOptions,
  type LinkedAccount,
  linkedAccountsQueryOptions,
} from "@/lib/identity/queries";

export function linkedAccountDescription(
  account: LinkedAccount,
  translate: (key: string) => string = (key) => key,
): string {
  if (account.status === "needs_reconnect") {
    const reconnect = translate("Needs reconnecting");
    return account.handle ? `${reconnect} · @${account.handle}` : reconnect;
  }
  return account.handle ? `@${account.handle}` : translate("Linked");
}

/** GitHub's own mark, not a line icon: the account row and the card must use the same artwork. */
export function GithubMark() {
  return <VendorMark id="github" name="GitHub" />;
}

const providerIcons = {
  slack: IconBrandSlack,
  github: GithubMark,
} as const;

/** A provider this build has no mark for gets a neutral link icon rather than someone else's logo. */
export function providerIcon(provider: string) {
  // Own keys only: "constructor" or "toString" would otherwise find an Object prototype member.
  return Object.hasOwn(providerIcons, provider)
    ? providerIcons[provider as keyof typeof providerIcons]
    : IconLink;
}

/** The account types a person can link from here, in the order their cards are drawn. */
const linkableProviders = [
  { provider: "slack", title: "Slack" },
  { provider: "github", title: "GitHub" },
] as const;

export type LinkableProvider = (typeof linkableProviders)[number]["provider"];

/** The name a linkable provider is shown under. */
export function linkableProviderTitle(provider: LinkableProvider): string {
  return (
    linkableProviders.find((entry) => entry.provider === provider)?.title ??
    provider
  );
}

export type LinkedAccountsEntry =
  | { kind: "linked"; account: LinkedAccount }
  | {
      kind: "available";
      provider: LinkableProvider;
      title: string;
    };

/**
 * What the section draws: one card per account type, then an error if the list failed.
 *
 * Each account type is either the account linked there, with its disconnect, or — when this
 * deployment can link it — an unlinked card to connect from. Links stay listed even when their type
 * can no longer be linked, so they can still be disconnected; links of a type this build does not
 * know come last. Connect cards need the list: with no list loaded there is no knowing whether the
 * account is already linked. Hidden when there is nothing to list, nothing to connect and nothing
 * to report. A failed refetch keeps the stale entries on screen with the error under them. A failed
 * providers check is reported too, so a missing Connect card is never unexplained.
 */
export function linkedAccountsSectionState({
  data,
  error,
  only,
  providers,
  providersError = null,
}: {
  data: LinkedAccount[] | undefined;
  error: Error | null;
  /** One provider's page draws only that provider's links and offer. */
  only?: LinkableProvider;
  providers?: IdentityProviders;
  providersError?: Error | null;
}): {
  entries: LinkedAccountsEntry[];
  error: string | null;
  providersError: string | null;
} | null {
  const links = data ?? [];
  const entries: LinkedAccountsEntry[] = [];
  // GitHub may be offered by the browser redirect or by the device flow (#571); either way the
  // person sees one Connect card.
  const canLink = (provider: LinkableProvider): boolean =>
    provider === "github"
      ? Boolean(providers?.github || providers?.githubDevice)
      : Boolean(providers?.[provider]);
  for (const { provider, title } of linkableProviders) {
    if (only && provider !== only) continue;
    const linked = links.filter((account) => account.provider === provider);
    for (const account of linked) entries.push({ kind: "linked", account });
    if (linked.length === 0 && data !== undefined && canLink(provider)) {
      entries.push({ kind: "available", provider, title });
    }
  }
  for (const account of only ? [] : links) {
    if (
      !linkableProviders.some(({ provider }) => provider === account.provider)
    )
      entries.push({ kind: "linked", account });
  }
  if (entries.length === 0 && !error && !providersError) return null;
  return {
    entries,
    error: error ? error.message : null,
    providersError: providersError ? providersError.message : null,
  };
}

/**
 * Whether the GitHub Connect button is disabled.
 *
 * The mutation settles before the browser has left for GitHub, so a success keeps the button
 * disabled too: the page is about to navigate away and a second click would start a second sign-in.
 */
export function connectGithubPending(mutation: {
  isPending: boolean;
  isSuccess: boolean;
}): boolean {
  return mutation.isPending || mutation.isSuccess;
}

/**
 * Who you are in the chat apps and code hosts this deployment talks to.
 *
 * Separate from the connector rows above it: those are services a Bot reads as you, these are how
 * this deployment recognises you when a message or an event arrives from somewhere else.
 */
/**
 * The person's own account at one provider, on that provider's Connections page: the link with a
 * Disconnect button, or Connect where this deployment can link it.
 */
export function LinkedAccountSection({
  provider,
}: {
  provider: LinkableProvider;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const links = useQuery(linkedAccountsQueryOptions());
  const providers = useQuery(identityProvidersQueryOptions());
  const issueCode = useMutation(issueSlackCodeMutationOptions());
  const connectGithub = useMutation(connectGithubMutationOptions());
  const [issued, setIssued] = useState<SlackLinkCode | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  /*
   * The device flow (#571): the code the person is typing on github.com, and the poll that turns
   * into the same linked-account row the web flow produces. The browser only holds the short code
   * and the sealed flow id; the device code never leaves the server.
   */
  const startDevice = useMutation(startGithubDeviceMutationOptions());
  const [device, setDevice] = useState<GithubDevice | null>(null);
  const [deviceCopied, setDeviceCopied] = useState(false);
  const [deviceCopyFailed, setDeviceCopyFailed] = useState(false);
  const deviceFlow = providers.data?.githubDevice === true;
  const deviceStatus = useQuery({
    ...githubDeviceStatusQueryOptions(device?.flowId ?? ""),
    enabled: device !== null,
  });
  const deviceStatusValue = deviceStatus.data?.status;
  /*
   * The poll is scheduled here rather than by the query's own interval: a background tab has to
   * finish the login, and this keeps the wait the flow's own `interval` (plus the extra room a
   * `slow_down` asks for).
   */
  useEffect(() => {
    if (!device || deviceStatus.error) return;
    if (
      deviceStatusValue !== undefined &&
      deviceStatusValue !== "pending" &&
      deviceStatusValue !== "slow_down"
    )
      return;
    if (deviceStatus.isFetching) return;
    const seconds =
      deviceStatusValue === "slow_down"
        ? (deviceStatus.data?.interval ?? device.interval + 5)
        : device.interval;
    const timer = window.setTimeout(
      () => void deviceStatus.refetch(),
      Math.max(1, seconds) * 1000,
    );
    return () => window.clearTimeout(timer);
  }, [
    device,
    deviceStatus.data,
    deviceStatus.error,
    deviceStatus.isFetching,
    deviceStatus.refetch,
    deviceStatusValue,
  ]);
  useEffect(() => {
    if (deviceStatusValue !== "connected") return;
    setDevice(null);
    setDeviceCopied(false);
    setDeviceCopyFailed(false);
    void queryClient.invalidateQueries({ queryKey: identityKeys.links() });
    void queryClient.invalidateQueries({
      queryKey: identityKeys.githubRepositories(),
    });
  }, [deviceStatusValue, queryClient.invalidateQueries]);
  // Back from GitHub can restore this page from the back/forward cache with the successful
  // connect still in memory, which would leave Connect disabled; a restored page starts over.
  const resetConnect = connectGithub.reset;
  useEffect(() => {
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) resetConnect();
    };
    window.addEventListener("pageshow", restored);
    return () => window.removeEventListener("pageshow", restored);
  }, [resetConnect]);
  const closeDialog = () => {
    setIssued(null);
    setCopied(false);
    setCopyFailed(false);
    // A link may have completed while the dialog was open.
    queryClient.invalidateQueries({ queryKey: identityKeys.links() });
  };
  // Wait for the list so people with links never see the empty state while /providers answers first.
  if (links.isPending) return null;
  const state = linkedAccountsSectionState({
    data: links.data,
    error: links.error,
    only: provider,
    providers: providers.data,
    providersError: providers.error,
  });
  if (!state) {
    return (
      <PageSection title={t("Your account")}>
        <PageEmpty icon={IconLink} title={t("Not set up yet")}>
          {t(
            "You can't link a {{provider}} account yet. An admin has to set it up first.",
            { provider: linkableProviderTitle(provider) },
          )}
        </PageEmpty>
      </PageSection>
    );
  }
  const connect = {
    slack: {
      pending: issueCode.isPending,
      start: () =>
        issueCode.mutate(undefined, { onSuccess: (code) => setIssued(code) }),
    },
    github: {
      pending: connectGithubPending(connectGithub) || startDevice.isPending,
      start: () => {
        if (deviceFlow) {
          startDevice.mutate(undefined, {
            onSuccess: (value) => {
              setDevice(value);
              setDeviceCopied(false);
              setDeviceCopyFailed(false);
            },
          });
          return;
        }
        connectGithub.mutate(undefined, {
          onSuccess: (url) => window.location.assign(url),
        });
      },
    },
  };
  const deviceMessage = (() => {
    if (deviceStatus.error) return deviceStatus.error.message;
    switch (deviceStatus.data?.status) {
      case "pending":
        return t("Waiting for you to authorize on GitHub…");
      case "slow_down":
        return t("GitHub asked to wait a little longer…");
      case "expired":
        return t("The code expired. Get a new one.");
      case "denied":
        return t("The authorization was cancelled.");
      case "taken":
        return t("This GitHub account is linked to another person.");
      case "connected":
        return "";
      default:
        return t("Waiting for you to authorize on GitHub…");
    }
  })();
  const deviceDone =
    deviceStatus.data?.status === "expired" ||
    deviceStatus.data?.status === "denied" ||
    deviceStatus.data?.status === "taken" ||
    deviceStatus.error !== null;
  return (
    <PageSection title={t("Your account")}>
      {state.entries.length > 0 ? (
        <PageRows>
          {state.entries.map((entry, index) => (
            <div
              key={entry.kind === "linked" ? entry.account.id : entry.provider}
            >
              {index > 0 ? <Separator /> : null}
              {entry.kind === "linked" ? (
                <LinkedAccountRow account={entry.account} />
              ) : (
                <AvailableAccountRow
                  provider={entry.provider}
                  title={entry.title}
                  pending={connect[entry.provider].pending}
                  onConnect={connect[entry.provider].start}
                />
              )}
            </div>
          ))}
        </PageRows>
      ) : null}
      {state.error ? (
        <p className="mt-2 text-destructive text-sm" role="alert">
          Couldn't load your account: {state.error}
        </p>
      ) : null}
      {state.providersError ? (
        <p className="mt-2 text-destructive text-sm" role="alert">
          Couldn't check whether you can link this account:{" "}
          {state.providersError}
        </p>
      ) : null}
      {issueCode.error ? (
        <p className="mt-2 text-destructive text-sm" role="alert">
          Couldn't create a Slack code: {issueCode.error.message}
        </p>
      ) : null}
      {connectGithub.error || startDevice.error ? (
        <p className="mt-2 text-destructive text-sm" role="alert">
          Couldn't connect GitHub:{" "}
          {(connectGithub.error ?? startDevice.error)?.message}
        </p>
      ) : null}
      {device ? (
        <div
          className="mt-4 rounded-xl border border-border bg-card p-4"
          data-testid="github-device"
        >
          <p className="text-sm">
            {t("On GitHub, open github.com/login/device and enter this code:")}
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <code
              className="rounded bg-muted px-3 py-2 font-mono text-2xl tracking-[0.2em]"
              data-testid="github-device-code"
            >
              {device.userCode}
            </code>
            <Button
              aria-label={t("Copy code")}
              size="sm"
              variant="outline"
              onClick={async () => {
                const ok = await copyText(device.userCode, navigator.clipboard);
                setDeviceCopied(ok);
                setDeviceCopyFailed(!ok);
              }}
            >
              {deviceCopied ? t("Copied") : t("Copy code")}
            </Button>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              size="sm"
              onClick={async () => {
                const ok = await copyText(device.userCode, navigator.clipboard);
                setDeviceCopied(ok);
                setDeviceCopyFailed(!ok);
                window.open(device.verificationUri, "_blank", "noopener");
              }}
            >
              {t("Copy and open GitHub")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              render={(props) => (
                <a
                  href={device.verificationUri}
                  target="_blank"
                  rel="noreferrer"
                  {...props}
                />
              )}
            >
              {t("Open github.com/login/device")}
            </Button>
            {deviceDone ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setDevice(null);
                  setDeviceCopied(false);
                  setDeviceCopyFailed(false);
                  startDevice.mutate(undefined, {
                    onSuccess: (value) => {
                      setDevice(value);
                      setDeviceCopied(false);
                      setDeviceCopyFailed(false);
                    },
                  });
                }}
              >
                {t("Get a new code")}
              </Button>
            ) : null}
          </div>
          <p
            className={
              deviceStatus.error || deviceDone
                ? "mt-2 text-destructive text-sm"
                : "mt-2 text-muted-foreground text-sm"
            }
            role="status"
          >
            {deviceMessage}
          </p>
          {deviceCopyFailed ? (
            <p className="mt-2 text-destructive text-sm" role="alert">
              Couldn't copy. Select the code and copy it yourself.
            </p>
          ) : null}
        </div>
      ) : null}
      <Dialog
        open={issued !== null}
        onOpenChange={(open) => {
          if (!open) closeDialog();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Link your Slack account")}</DialogTitle>
          </DialogHeader>
          <DialogBody className="mt-4">
            {issued ? (
              <div className="grid gap-3 text-sm">
                <p>{issued.instruction}</p>
                <div className="flex items-center gap-2">
                  <code className="min-w-0 flex-1 break-all rounded bg-muted px-2 py-1">
                    link {issued.code}
                  </code>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={async () => {
                      const ok = await copyText(
                        `link ${issued.code}`,
                        navigator.clipboard,
                      );
                      setCopied(ok);
                      setCopyFailed(!ok);
                    }}
                  >
                    {copied ? "Copied" : "Copy"}
                  </Button>
                </div>
                {copyFailed ? (
                  <p className="text-destructive" role="alert">
                    Couldn't copy. Select the code and copy it yourself.
                  </p>
                ) : null}
                <p className="text-muted-foreground">
                  The code works once and expires in 10 minutes.
                </p>
              </div>
            ) : null}
          </DialogBody>
          <DialogFooter className="mt-4">
            <Button size="sm" onClick={closeDialog}>
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageSection>
  );
}

/** An account type this deployment can link and the person has not linked yet. */
function AvailableAccountRow({
  provider,
  title,
  pending,
  onConnect,
}: {
  provider: string;
  title: string;
  pending: boolean;
  onConnect: () => void;
}) {
  // Its own hook: this is a component of its own, and a `t` from the caller's scope is not in
  // scope here at all — which the browser surfaced as `ReferenceError: t is not defined` and the
  // page rendered as "O Turno não conseguiu abrir esta página".
  const { t } = useTranslation();
  const Icon = providerIcon(provider);
  return (
    <Item size="sm">
      <ItemMedia variant="icon">
        {provider === "github" ? (
          <VendorMark id="github" name={title} className="size-5" />
        ) : (
          <Icon />
        )}
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{title}</ItemTitle>
        <ItemDescription>{t("Not linked")}</ItemDescription>
      </ItemContent>
      <ItemActions>
        <Button
          aria-label={`Connect ${title}`}
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={onConnect}
        >
          {t("Connect")}
        </Button>
      </ItemActions>
    </Item>
  );
}

/**
 * One linked account with its own disconnect, so a second click elsewhere neither re-enables this
 * row mid-request nor overwrites its error.
 */
function LinkedAccountRow({ account }: { account: LinkedAccount }) {
  // Its own hook: this is a separate component, so the caller's `t` is not in scope here.
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const unlink = useMutation(unlinkMutationOptions(queryClient));
  const [asking, setAsking] = useState(false);
  const Icon = providerIcon(account.provider);
  return (
    <>
      <Item size="sm">
        <ItemMedia variant="icon">
          {account.provider === "github" ? (
            <VendorMark id="github" name={account.title} className="size-5" />
          ) : (
            <Icon />
          )}
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{account.title}</ItemTitle>
          <ItemDescription>
            {linkedAccountDescription(account, t)}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <Button
            aria-label={`${t("Disconnect")} ${account.title}`}
            size="sm"
            variant="outline"
            disabled={unlink.isPending}
            onClick={() => {
              unlink.reset();
              setAsking(true);
            }}
          >
            {t("Disconnect")}
          </Button>
        </ItemActions>
      </Item>
      <ConfirmDialog
        action={t("Disconnect")}
        error={unlink.error}
        onConfirm={() =>
          unlink.mutate(account.id, { onSuccess: () => setAsking(false) })
        }
        onOpenChange={setAsking}
        open={asking}
        pending={unlink.isPending}
        pendingAction={t("Disconnecting…")}
        title={t("Disconnect your {{account}} account?", {
          account: account.title,
        })}
      >
        <p>
          {t(
            "{{product}} forgets that {{account}} is yours. You can connect it again.",
            {
              product: appConfig.brand.productName,
              account: account.handle
                ? `@${account.handle}`
                : t("this account"),
            },
          )}
          {account.provider === "github"
            ? ` ${t("GitHub keeps {{product}}'s access until you remove it from the applications in your GitHub settings.", { product: appConfig.brand.productName })}`
            : null}
        </p>
      </ConfirmDialog>
      {!asking && unlink.error ? (
        <p className="px-3 pb-2 text-destructive text-sm" role="alert">
          {t("Couldn't disconnect {{account}}: {{reason}}", {
            account: account.title,
            reason: unlink.error.message,
          })}
        </p>
      ) : null}
    </>
  );
}

/**
 * Write text to the clipboard, answering whether it landed. The clipboard is missing on plain-http
 * hosts and a write is refused when permission is denied; both are a "no", not an exception.
 */
export async function copyText(
  text: string,
  clipboard: Pick<Clipboard, "writeText"> | undefined,
): Promise<boolean> {
  if (!clipboard) return false;
  try {
    await clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
