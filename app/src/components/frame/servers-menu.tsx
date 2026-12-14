import {
  IconCheck,
  IconChevronDown,
  IconCirclePlus,
  IconDeviceLaptop,
  IconServer2,
  IconTrash,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { wsIconButton } from "@/components/frame/workspace-parts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  chooseServerMutationOptions,
  serversQueryOptions,
} from "@/lib/desktop/servers";
import { desktopShell } from "@/lib/desktop/shell";
import {
  type AccountServer,
  accountServersQueryOptions,
  removeAccountServerMutationOptions,
} from "@/lib/servers/queries";
import { cn } from "@/lib/utils";

type MergedDesktopServer = {
  key: string;
  address: string;
  label: string;
  current: boolean;
  online: boolean;
  accountServer: AccountServer | null;
};

/**
 * The Servers menu (#387, #392, #103).
 *
 * Where Turno runs, reached from the workspace's own button. Two shapes, one menu:
 *
 * - In the Mac app, "Este Mac" first, then a deduplicated merge of servers from desktop
 *   `connection.json` and the account's `GET /api/servers`. Choosing any row switches inside the
 *   Mac app via `chooseServerMutationOptions` (never `window.location.assign`).
 * - In a browser, the server the page is already on comes first and is marked, then the account's
 *   own servers from `GET /api/servers`, each with a dot when it is online.
 *
 * Any server stored on the account can be removed with a short confirmation dialog.
 */
export function ServersMenu({
  onNavigate,
  compact = false,
}: {
  onNavigate?: () => void;
  /** #692: the 24px pill of the sidebar's workspace row, rather than a bare 24px glyph. */
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [removing, setRemoving] = useState<AccountServer | null>(null);
  const desktop = desktopShell() !== null;
  const servers = useQuery({
    ...serversQueryOptions(),
    enabled: desktop,
  });
  const account = useQuery({
    ...accountServersQueryOptions(),
    enabled: true,
  });
  const choose = useMutation(chooseServerMutationOptions(qc));
  const remove = useMutation(removeAccountServerMutationOptions(qc));

  const rows = servers.data ?? [];
  const current = rows.find((row) => row.current);
  const here = currentHost();
  const accountServers = account.data ?? [];

  const accountByHost = new Map<string, AccountServer>();
  for (const server of accountServers) {
    accountByHost.set(hostOf(server.address), server);
  }

  const desktopMerged: MergedDesktopServer[] = [];
  const seenHosts = new Set<string>();
  for (const row of rows) {
    if (row.address === null) continue;
    const host = hostOf(row.address);
    seenHosts.add(host);
    const matched = accountByHost.get(host) ?? null;
    desktopMerged.push({
      key: matched?.id ?? row.address,
      address: row.address,
      label: matched?.name || host,
      current: row.current,
      online: matched ? matched.online || row.signedIn : row.signedIn,
      accountServer: matched,
    });
  }
  for (const server of accountServers) {
    const host = hostOf(server.address);
    if (seenHosts.has(host)) continue;
    seenHosts.add(host);
    desktopMerged.push({
      key: server.id,
      address: server.address,
      label: server.name || host,
      current: false,
      online: server.online,
      accountServer: server,
    });
  }

  const others = accountServers.filter(
    (server) => hostOf(server.address) !== here,
  );

  /**
   * One row. The press is acted on at once and the menu closes; a switch that fails says so in the
   * menu, under the row that failed, rather than in a spinner on a button that already closed.
   */
  async function pick(address: string | null) {
    setOpen(false);
    choose.mutate(address, {
      onError: () => setOpen(true),
    });
  }

  function requestRemove(
    event: React.MouseEvent<HTMLButtonElement>,
    server: AccountServer,
  ) {
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
    remove.reset();
    setRemoving(server);
  }

  function confirmRemove() {
    if (!removing) return;
    remove.mutate(removing.id, {
      onSuccess: () => setRemoving(null),
    });
  }

  return (
    <>
      <DropdownMenu onOpenChange={setOpen} open={open}>
        <DropdownMenuTrigger
          render={
            <button
              aria-label={t("Servers")}
              className={cn(
                wsIconButton,
                "shrink-0",
                compact &&
                  "flex h-6 w-auto items-center gap-0.5 rounded-full px-1 hover:bg-(--bg-hover)",
              )}
              data-testid="ws-servers"
              type="button"
            />
          }
        >
          <span className="relative flex items-center gap-0.5">
            <IconServer2
              aria-hidden="true"
              className="app-icon"
              size={compact ? 14 : 16}
            />
            <IconChevronDown
              aria-hidden="true"
              className={
                compact
                  ? "app-icon size-2.5 text-(--ws-chevron)"
                  : "app-icon absolute -right-2 -bottom-1 size-2.5 text-(--ws-chevron)"
              }
              stroke={2.4}
            />
          </span>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="w-64 p-1.5"
          data-testid="ws-servers-menu"
          side="bottom"
        >
          <DropdownMenuGroup>
            <p className="px-2 pt-1 pb-1.5 text-[12px] leading-4 font-medium text-muted-foreground">
              {t("Servers")}
            </p>
            {desktop ? (
              <DropdownMenuItem
                className="gap-2 px-2 py-1.5"
                data-testid="ws-server-this-mac"
                disabled={choose.isPending}
                onClick={() => void pick(null)}
              >
                <span className="grid size-5 shrink-0 place-items-center">
                  {current === undefined || current.address === null ? (
                    <IconCheck
                      aria-hidden="true"
                      className="size-4"
                      stroke={2.4}
                    />
                  ) : (
                    <IconDeviceLaptop
                      aria-hidden="true"
                      className="size-4 text-muted-foreground"
                      stroke={1.8}
                    />
                  )}
                </span>
                <span className="min-w-0 flex-1 truncate">
                  {t("This computer")}
                </span>
              </DropdownMenuItem>
            ) : (
              /*
               * The server this page is on: no action, but not greyed out. A disabled menu row
               * drops to half opacity, and the one row that says where you ARE became the hardest
               * to read in the whole menu (#387). It keeps no action and says so to assistive
               * technology; its name keeps the text's own colour and its check the accent, so it
               * reads as the current place rather than as an unavailable one.
               */
              <DropdownMenuItem
                aria-disabled="true"
                className="gap-2 px-2 py-1.5 text-foreground hover:bg-transparent focus:bg-transparent data-highlighted:bg-transparent"
                data-testid="ws-server-here"
                onClick={(event) => event.preventDefault()}
              >
                <span className="grid size-5 shrink-0 place-items-center text-(--brand-accent)">
                  <IconCheck
                    aria-hidden="true"
                    className="size-4"
                    stroke={2.4}
                  />
                </span>
                <span
                  className="min-w-0 flex-1 truncate"
                  data-testid="ws-server-here-name"
                >
                  {here}
                </span>
              </DropdownMenuItem>
            )}
            {desktop
              ? desktopMerged.map((row) => (
                  <div className="flex items-center gap-0.5" key={row.key}>
                    <DropdownMenuItem
                      className="min-w-0 flex-1 gap-2 px-2 py-1.5"
                      data-testid="ws-server-row"
                      disabled={choose.isPending}
                      onClick={() => void pick(row.address)}
                    >
                      <span className="grid size-5 shrink-0 place-items-center">
                        {row.current ? (
                          <IconCheck
                            aria-hidden="true"
                            className="size-4"
                            stroke={2.4}
                          />
                        ) : (
                          <span
                            aria-hidden="true"
                            className={cn(
                              "size-2 rounded-full",
                              row.online
                                ? "bg-(--status-online)"
                                : "border border-(--ws-chevron)",
                            )}
                          />
                        )}
                      </span>
                      <span className="min-w-0 flex-1 truncate">
                        {row.label}
                      </span>
                    </DropdownMenuItem>
                    {row.accountServer ? (
                      <button
                        aria-label={t("Remove {{name}}", { name: row.label })}
                        className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring"
                        data-testid={`ws-server-remove-${row.accountServer.id}`}
                        onClick={(event) =>
                          requestRemove(
                            event,
                            row.accountServer as AccountServer,
                          )
                        }
                        type="button"
                      >
                        <IconTrash
                          aria-hidden="true"
                          className="size-3.5"
                          stroke={1.8}
                        />
                      </button>
                    ) : null}
                  </div>
                ))
              : others.map((server) => (
                  <div className="flex items-center gap-0.5" key={server.id}>
                    <DropdownMenuItem
                      className="min-w-0 flex-1 gap-2 px-2 py-1.5"
                      data-testid="ws-server-row"
                      onClick={() => {
                        setOpen(false);
                        // Another server is another site: this tab goes there, as a link would.
                        window.location.assign(server.address);
                      }}
                      render={(props) => <a {...props} href={server.address} />}
                    >
                      <span className="grid size-5 shrink-0 place-items-center">
                        <span
                          aria-hidden="true"
                          className={cn(
                            "size-2 rounded-full",
                            server.online
                              ? "bg-(--status-online)"
                              : "border border-(--ws-chevron)",
                          )}
                        />
                      </span>
                      <span className="min-w-0 flex-1 truncate">
                        {hostOf(server.address)}
                      </span>
                    </DropdownMenuItem>
                    <button
                      aria-label={t("Remove {{name}}", {
                        name: server.name || hostOf(server.address),
                      })}
                      className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring"
                      data-testid={`ws-server-remove-${server.id}`}
                      onClick={(event) => requestRemove(event, server)}
                      type="button"
                    >
                      <IconTrash
                        aria-hidden="true"
                        className="size-3.5"
                        stroke={1.8}
                      />
                    </button>
                  </div>
                ))}
          </DropdownMenuGroup>
          {choose.error ? (
            <p
              className="px-2 py-1.5 text-[12px] leading-4 text-destructive"
              role="alert"
            >
              {t("Couldn't switch servers. Try again.")}
            </p>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            className="gap-2 px-2 py-1.5"
            data-testid="ws-add-server"
            onClick={() => {
              setOpen(false);
              // The add itself, not the cloud plans (CEO, 13/12).
              void navigate({ to: "/servers/add" });
              onNavigate?.();
            }}
          >
            <IconCirclePlus
              aria-hidden="true"
              className="size-4 text-muted-foreground"
              stroke={1.8}
            />
            {t("Add server")}
          </DropdownMenuItem>
          <DropdownMenuItem
            className="gap-2 px-2 py-1.5"
            render={(props) => (
              <Link
                {...props}
                to={desktop ? "/settings/this-computer" : "/settings/computer"}
              />
            )}
          >
            <IconServer2
              aria-hidden="true"
              className="size-4 text-muted-foreground"
              stroke={1.8}
            />
            {t("Server settings")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog
        onOpenChange={(next) => {
          if (!next && !remove.isPending) {
            setRemoving(null);
            remove.reset();
          }
        }}
        open={removing !== null}
      >
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle>{t("Remove server")}</DialogTitle>
            <DialogDescription>
              {t(
                "Remove {{name}} from your account? The server itself keeps running, but its connection token is revoked.",
                {
                  name: removing
                    ? removing.name || hostOf(removing.address)
                    : "",
                },
              )}
            </DialogDescription>
          </DialogHeader>
          {remove.error ? (
            <DialogBody>
              <p className="text-[13px] text-destructive" role="alert">
                {t("Couldn't remove that server. Try again.")}
              </p>
            </DialogBody>
          ) : null}
          <DialogFooter>
            <Button
              disabled={remove.isPending}
              onClick={() => setRemoving(null)}
              variant="ghost"
            >
              {t("Cancel")}
            </Button>
            <Button
              data-testid="ws-server-remove-confirm"
              disabled={remove.isPending}
              onClick={confirmRemove}
              variant="destructive"
            >
              {remove.isPending ? t("Removing…") : t("Remove server")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** The address without its scheme, which is what a menu row shows. */
export function hostOf(address: string): string {
  return address.replace(/^https?:\/\//, "").replace(/\/$/, "");
}

/** The server this page is being served from, as a menu row names it. */
function currentHost(): string {
  if (typeof window === "undefined") return "";
  return hostOf(window.location.origin);
}
