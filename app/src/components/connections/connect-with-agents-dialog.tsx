import {
  IconCheck,
  IconExternalLink,
  IconLock,
  IconSearch,
  IconX,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { VendorMark } from "@/components/plugins/vendor-mark";
import { copyText } from "@/components/settings/linked-accounts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  type AppCapabilities,
  useConnectWithAgents,
} from "@/lib/connections/use-connect-with-agents";
import { startGithubDeviceMutationOptions } from "@/lib/identity/mutations";
import {
  type GithubDevice,
  githubDeviceStatusQueryOptions,
  identityKeys,
  identityProvidersQueryOptions,
} from "@/lib/identity/queries";
import { invalidateAppConnection } from "@/lib/plugins/mutations";
import type { CatalogueItem, PluginServer } from "@/lib/plugins/queries";
import { cn } from "@/lib/utils";

/*
 * Figma "Conexões" 5 (200:340468), 5b (200:341012) and 5c (481:500641): "Connect" on an app you
 * sign in to asks which agents may use it before the vendor's own consent screen opens.
 *
 * - The chosen agents start reading only; writing is turned on later, in the app's column, and
 *   deleting always asks. The server enforces that (it grants read tools only, after the sign-in is
 *   recorded): these lines only say it.
 * - Up to 8 agents the window shows only the pills. Past 8 it adds a search, the chosen agents come
 *   first and the pills scroll inside three rows, so the window never grows (5c).
 * - While the person signs in, the window waits and closes by itself when the app is connected (5b).
 */

/** Past this many agents the window adds the search and the count (Figma 5c). */
const MANY_AGENTS = 8;

const HEADING =
  "font-semibold text-(--text-muted) text-[11px] uppercase tracking-[0.05em]";

type Mode = "all" | "pick";

export function ConnectWithAgentsDialog({
  appKey,
  title,
  summary,
  server,
  catalogue,
  open,
  onOpenChange,
  prepare,
}: {
  appKey: string;
  title: string;
  summary?: string;
  server?: PluginServer;
  catalogue?: CatalogueItem;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Add the app if needed; false when the app needs setup first and the page was opened instead. */
  prepare: () => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const agents = useQuery({ ...agentListQueryOptions(), enabled: open });
  const isGithub = appKey === "github-mcp";
  const identityProviders = useQuery({
    ...identityProvidersQueryOptions(),
    enabled: open && isGithub,
  });
  const useGithubDeviceFlow =
    isGithub && identityProviders.data?.githubDevice === true;
  const startDevice = useMutation(startGithubDeviceMutationOptions());
  const [device, setDevice] = useState<GithubDevice | null>(null);
  const [deviceCopied, setDeviceCopied] = useState(false);
  const deviceStatus = useQuery({
    ...githubDeviceStatusQueryOptions(device?.flowId ?? ""),
    enabled: device !== null,
  });
  const deviceStatusValue = deviceStatus.data?.status;

  const flow = useConnectWithAgents({
    serverKey: appKey,
    server,
    catalogue,
    onWindowClosed: () => onOpenChange(false),
  });
  const [mode, setMode] = useState<Mode>("all");
  const [chosen, setChosen] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [preparing, setPreparing] = useState(false);

  const all = agents.data ?? [];
  const many = all.length > MANY_AGENTS;

  // The window closes by itself once the app is connected (Figma 5b).
  const { state, cancel } = flow;
  useEffect(() => {
    if (state === "done") onOpenChange(false);
  }, [state, onOpenChange]);

  // Poll GitHub device flow at the interval requested by GitHub and close automatically once linked.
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
    void queryClient.invalidateQueries({ queryKey: identityKeys.links() });
    void queryClient.invalidateQueries({
      queryKey: identityKeys.githubRepositories(),
    });
    void invalidateAppConnection(queryClient);
    onOpenChange(false);
  }, [deviceStatusValue, onOpenChange, queryClient]);

  // Every opening starts from the question, never from a sign-in left waiting.
  useEffect(() => {
    if (!open) {
      cancel();
      setDevice(null);
      setDeviceCopied(false);
      setQuery("");
    }
  }, [open, cancel]);

  const shown = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    const matching = needle
      ? all.filter((agent) => agent.name.toLocaleLowerCase().includes(needle))
      : all;
    if (!many) return matching;
    // Past 8 the chosen ones come first, so a choice never scrolls out of sight.
    const picked = new Set(chosen);
    return [
      ...matching.filter((agent) => picked.has(agent.id)),
      ...matching.filter((agent) => !picked.has(agent.id)),
    ];
  }, [all, chosen, many, query]);

  const toggle = (id: string) =>
    setChosen((current) =>
      current.includes(id)
        ? current.filter((item) => item !== id)
        : [...current, id],
    );

  const busy = preparing || flow.isPending || startDevice.isPending;
  const canGo = mode === "all" || chosen.length > 0;

  const go = async () => {
    if (useGithubDeviceFlow) {
      startDevice.mutate(undefined, {
        onSuccess: (value) => {
          setDevice(value);
          setDeviceCopied(false);
        },
      });
      return;
    }
    setPreparing(true);
    try {
      if (!(await prepare())) {
        onOpenChange(false);
        return;
      }
      await flow.start(mode === "all" ? "all" : chosen);
    } finally {
      setPreparing(false);
    }
  };

  const waiting = flow.state === "waiting";
  const deviceWaiting = device !== null;
  const deviceDone =
    deviceStatusValue === "expired" ||
    deviceStatusValue === "denied" ||
    deviceStatusValue === "taken" ||
    deviceStatus.error !== null;
  const button = "h-8 rounded-lg font-medium text-[13px] max-md:flex-1";
  const outline =
    "border border-(--border-default) bg-(--bg-canvas) text-(--text-strong) hover:bg-(--bg-muted)";

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        className={cn(
          "max-w-[480px] gap-[18px] rounded-2xl border-(--border-default) bg-(--bg-canvas) p-6 shadow-(--shadow-modal)",
          "max-md:top-auto max-md:bottom-0 max-md:left-0 max-md:w-full max-md:max-w-none max-md:translate-x-0 max-md:translate-y-0 max-md:gap-3.5 max-md:rounded-none max-md:rounded-t-2xl max-md:border-x-0 max-md:border-b-0 max-md:px-5 max-md:pt-2.5 max-md:pb-[34px]",
        )}
        data-testid="connect-with-agents"
        showCloseButton={false}
      >
        <span
          aria-hidden="true"
          className="mx-auto h-[5px] w-9 shrink-0 rounded-[3px] bg-(--border-strong) md:hidden"
        />
        <div className="flex items-center gap-3">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-xl border border-(--border-default) bg-(--bg-muted)">
            <VendorMark className="size-6" id={appKey} name={title} />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <DialogTitle className="truncate font-semibold text-(--text-strong) text-[17px] leading-[21px]">
              {t("Connect {{app}}", { app: title })}
            </DialogTitle>
            {summary ? (
              <p className="truncate text-(--text-muted) text-[12.5px]">
                {summary}
              </p>
            ) : null}
          </div>
          <DialogClose
            aria-label={t("Close")}
            className="shrink-0 text-(--text-faint) hover:text-(--text-strong)"
          >
            <IconX className="size-[18px]" />
          </DialogClose>
        </div>

        {deviceWaiting ? (
          <div
            className="flex flex-col items-center gap-3 pt-2 pb-1 text-center"
            data-testid="connect-github-device"
          >
            <DialogDescription className="text-(--text-muted) text-[13px] leading-[18px]">
              {t(
                "Enter this code on GitHub. When you approve, this window closes by itself.",
              )}
            </DialogDescription>
            <code
              className="rounded-lg bg-(--bg-muted) px-4 py-2.5 font-mono text-2xl font-semibold tracking-[0.2em] text-(--text-strong)"
              data-testid="connect-github-device-code"
            >
              {device.userCode}
            </code>
            <p className="text-(--text-muted) text-[12.5px]" role="status">
              {deviceStatus.error
                ? deviceStatus.error.message
                : deviceStatusValue === "expired"
                  ? t("The code expired. Get a new one.")
                  : deviceStatusValue === "denied"
                    ? t("The authorization was cancelled.")
                    : deviceStatusValue === "taken"
                      ? t("This GitHub account is linked to another person.")
                      : deviceCopied
                        ? t(
                            "Code copied. Waiting for you to authorize on GitHub…",
                          )
                        : t("Waiting for you to authorize on GitHub…")}
            </p>
          </div>
        ) : waiting ? (
          <div
            className="flex flex-col items-center gap-2.5 pt-[18px] pb-2.5 text-center"
            data-testid="connect-with-agents-waiting"
          >
            <span
              aria-hidden="true"
              className="size-8 animate-spin rounded-full border-[3px] border-(--text-brand)/25 border-t-(--text-brand)"
            />
            <DialogDescription className="font-semibold text-(--text-strong) text-[15px]">
              {t("Finish signing in in your browser")}
            </DialogDescription>
            <p className="max-w-[380px] text-(--text-muted) text-[13px] leading-[18px]">
              {t(
                "We opened {{app}}'s page in a browser window. When you approve, this window closes by itself.",
                { app: title },
              )}
            </p>
          </div>
        ) : (
          <>
            <DialogDescription className="sr-only">
              {t("Choose which agents can use {{app}} before you sign in.", {
                app: title,
              })}
            </DialogDescription>
            <section className="flex flex-col gap-2">
              <h3 className={HEADING}>
                {t("What the chosen agents will be able to do")}
              </h3>
              <AbilityLines app={title} capabilities={flow.capabilities} />
            </section>

            <section
              className="flex flex-col gap-2"
              data-testid="connect-with-agents-who"
            >
              <div className="flex items-center justify-between gap-3">
                <h3 className={HEADING}>{t("Who can use it")}</h3>
                {many && mode === "pick" ? (
                  <span className="text-(--text-muted) text-[12px] tabular-nums">
                    {t("{{count}} of {{total}} chosen", {
                      count: chosen.length,
                      total: all.length,
                    })}
                  </span>
                ) : null}
              </div>
              <SegmentedControl
                aria-label={t("Who can use it")}
                dense
                onValueChange={setMode}
                options={[
                  { id: "all", label: t("All agents") },
                  { id: "pick", label: t("Choose") },
                ]}
                stretch
                value={mode}
              />
              {mode === "pick" ? (
                <>
                  {many ? (
                    <label className="flex h-8 items-center gap-2 rounded-lg border border-(--border-default) bg-(--bg-canvas) px-2.5 focus-within:border-(--border-focus)">
                      <IconSearch className="size-4 shrink-0 text-(--text-faint)" />
                      <input
                        aria-label={t("Search agents")}
                        className="min-w-0 flex-1 bg-transparent text-(--text-strong) text-[13px] outline-none placeholder:text-(--text-faint)"
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder={t("Search among {{count}} agents", {
                          count: all.length,
                        })}
                        value={query}
                      />
                    </label>
                  ) : null}
                  <div
                    className={cn(
                      "flex flex-wrap content-start gap-1.5",
                      many && "max-h-[87px] overflow-y-auto",
                    )}
                    data-testid="connect-with-agents-pills"
                  >
                    {shown.map((agent) => {
                      const on = chosen.includes(agent.id);
                      return (
                        <button
                          aria-pressed={on}
                          className={cn(
                            "flex h-[25px] max-w-full items-center gap-1 rounded-full border pr-2.5 pl-2 font-medium text-[12.5px] outline-none focus-visible:ring-2 focus-visible:ring-(--border-focus)/40",
                            on
                              ? "border-(--border-focus) bg-(--bg-selected) text-(--text-strong)"
                              : "border-(--border-default) bg-(--bg-canvas) text-(--text-muted) hover:text-(--text-strong)",
                          )}
                          key={agent.id}
                          onClick={() => toggle(agent.id)}
                          type="button"
                        >
                          {on ? (
                            <IconCheck className="size-3 shrink-0" />
                          ) : null}
                          <span className="truncate">{agent.name}</span>
                        </button>
                      );
                    })}
                    {shown.length === 0 ? (
                      <p className="text-(--text-faint) text-[12.5px]">
                        {query
                          ? t("No agent with that name.")
                          : t("You have no agents yet.")}
                      </p>
                    ) : null}
                  </div>
                </>
              ) : null}
            </section>
          </>
        )}

        {(flow.state === "error" && flow.error) || startDevice.error ? (
          <p className="text-(--text-danger) text-[12.5px]" role="alert">
            {flow.error ?? startDevice.error?.message}
          </p>
        ) : null}

        <div className="flex items-center gap-2 pt-1 max-md:flex-wrap max-md:gap-2.5 max-md:pt-2">
          {waiting || deviceWaiting ? (
            <span className="flex-1 max-md:hidden" />
          ) : (
            <p className="min-w-0 flex-1 text-(--text-faint) text-[12px] max-md:basis-full max-md:text-center">
              {t("You confirm on {{app}}.", { app: title })}
            </p>
          )}
          <Button
            className={cn(button, "px-3", outline)}
            onClick={() => onOpenChange(false)}
            type="button"
            variant="ghost"
          >
            {t("Cancel")}
          </Button>
          {deviceWaiting ? (
            deviceDone ? (
              <Button
                className={cn(button, "gap-1.5 pr-3 pl-2.5")}
                onClick={() => void go()}
                type="button"
              >
                {t("Get a new code")}
              </Button>
            ) : (
              <Button
                className={cn(button, "gap-1.5 pr-3 pl-2.5")}
                onClick={async () => {
                  const ok = await copyText(
                    device.userCode,
                    navigator.clipboard,
                  );
                  setDeviceCopied(ok);
                  window.open(device.verificationUri, "_blank", "noopener");
                }}
                type="button"
              >
                <IconExternalLink className="size-4" />
                {t("Copy and open GitHub")}
              </Button>
            )
          ) : waiting ? (
            <Button
              className={cn(button, "gap-1.5 pr-3 pl-2.5", outline)}
              onClick={flow.reopen}
              type="button"
              variant="ghost"
            >
              <IconExternalLink className="size-4" />
              {t("Open again")}
            </Button>
          ) : (
            <Button
              aria-label={t("Continue on {{app}}", { app: title })}
              className={cn(button, "min-w-0 gap-1.5 pr-3 pl-2.5")}
              disabled={busy || !canGo}
              onClick={() => void go()}
              type="button"
            >
              <IconExternalLink className="size-4 shrink-0" />
              {/* Phone: the app's name is already the title above, and "Continuar no Hos…" was cut. */}
              <span className="truncate max-sm:hidden">
                {t("Continue on {{app}}", { app: title })}
              </span>
              <span className="sm:hidden">{t("Continue")}</span>
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * What the chosen agents may do, in the three steps the server keeps: read at once, write once you
 * turn it on, delete only with your approval. Lines for steps the app has no tool for are left out.
 */
function AbilityLines({
  app,
  capabilities,
}: {
  app: string;
  capabilities: AppCapabilities;
}) {
  const { t } = useTranslation();
  const destructive = capabilities.writes.some((item) => item.destructive);
  const writes = capabilities.writes.some((item) => !item.destructive);
  const unknown = !capabilities.hasCapabilities;
  const line = "flex items-start gap-2 text-(--text-default) text-[13px]";
  return (
    <ul className="flex flex-col gap-2">
      <li className={line}>
        <IconCheck className="mt-0.5 size-3.5 shrink-0 text-(--text-success)" />
        <span>
          {t("Read from {{app}} (on as soon as you connect)", { app })}
        </span>
      </li>
      {writes || (unknown && !capabilities.readOnly) ? (
        <li className={line}>
          <IconLock className="mt-0.5 size-3.5 shrink-0 text-(--text-warning)" />
          <span>
            {t(
              "Create and change in {{app}}: you turn it on later, in the app's column",
              { app },
            )}
          </span>
        </li>
      ) : null}
      {destructive || (unknown && !capabilities.readOnly) ? (
        <li className={line}>
          <IconLock className="mt-0.5 size-3.5 shrink-0 text-(--text-warning)" />
          <span>
            {t("Delete in {{app}}: always asks for your approval", { app })}
          </span>
        </li>
      ) : null}
    </ul>
  );
}
