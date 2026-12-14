import {
  IconCheck,
  IconCopy,
  IconDots,
  IconKey,
  IconPlus,
  IconSearch,
  IconWorld,
  IconX,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/layout/confirm-dialog";
import { BrandMark } from "@/components/marks/brand-mark";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LoadError, LoadingRows } from "@/components/ui/load-state";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { revokeCredentialMutationOptions } from "@/lib/credentials/mutations";
import { credentialListQueryOptions } from "@/lib/credentials/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { useManagePaths } from "@/lib/manage-paths";
import { markFor } from "@/lib/marks";
import {
  copySavedPassword,
  deleteSavedLoginMutationOptions,
} from "@/lib/passwords/mutations";
import {
  type SavedLogin,
  savedLoginsQueryOptions,
} from "@/lib/passwords/queries";
import {
  removeSecret,
  replaceSecret,
  secretKeys,
  secretsQueryOptions,
} from "@/lib/secrets/queries";
import { cn } from "@/lib/utils";

/**
 * "Senhas e chaves" inside Conexões (Figma 10 and 10b, CEO 05/12, #745).
 *
 * THE VISUAL IS THE FIGMA CODE of frames 202:388262 (Chaves) and 206:389638 (Senhas e logins): the
 * 640 px window, radius 16, the 24 px padding, the 17/13 header, the line tabs, the 32 px search and
 * button, the list that scrolls INSIDE the window (header and footer stay put) and the dark notice
 * at the bottom of the page. Data and actions are the existing ones: saved logins, credentials and
 * secrets, with the one new verb, Copy, which never shows the password (see `copySavedPassword`).
 */

/** The brand a saved login's site belongs to: `www.notion.so` → `notion`, when a mark exists. */
export function siteMarkId(origin: string): string | null {
  let host: string;
  try {
    host = new URL(origin).hostname;
  } catch {
    return null;
  }
  const labels = host.split(".").filter(Boolean);
  // From the label before the suffix leftwards: accounts.google.com → google, then accounts.
  for (let index = labels.length - 2; index >= 0; index -= 1) {
    const label = labels[index];
    if (label && label !== "www" && markFor(label)) return label;
  }
  return null;
}

/** What the row calls a site: its host without `www.`. The data, never a made-up brand name. */
export function siteName(origin: string): string {
  try {
    return new URL(origin).hostname.replace(/^www\./, "");
  } catch {
    return origin;
  }
}

const ROW_TEXT = "flex min-w-0 flex-1 flex-col gap-px leading-[normal]";
const OUTLINE_BUTTON =
  "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[8px] border border-border-default bg-bg-canvas pr-3 pl-2.5 font-medium text-[13px] text-text-strong hover:bg-bg-hover";
const TEXT_BUTTON =
  "inline-flex h-7 shrink-0 items-center rounded-[6px] px-2 font-medium text-[12.5px] text-text-strong hover:bg-bg-hover disabled:opacity-50";

export function PasswordsAndKeysDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<"logins" | "keys">("logins");
  const [copied, setCopied] = useState<{
    site: string;
    clears: boolean;
  } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const notify = (site: string, clears: boolean) => {
    setCopied({ site, clears });
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(null), 4000);
  };

  return (
    <>
      <Dialog onOpenChange={onOpenChange} open={open}>
        <DialogContent
          className="max-h-[calc(100svh-2rem)] w-[calc(100%-2rem)] max-w-[640px] gap-0 leading-[normal] rounded-[16px] border-0 bg-bg-canvas p-0 text-text-strong shadow-[0px_16px_48px_0px_rgba(0,0,0,0.18)]"
          showCloseButton={false}
        >
          <div className="flex shrink-0 items-start gap-2 px-6 pt-6">
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <DialogTitle className="font-semibold text-[17px] text-text-strong leading-[normal]">
                {t("Passwords and keys")}
              </DialogTitle>
              <p className="text-[13px] text-text-muted leading-[18px]">
                {t("Website logins and the keys of your apps and models.")}
              </p>
            </div>
            <button
              aria-label={t("Close")}
              className="-m-1 rounded-[6px] p-1 text-text-strong hover:bg-bg-hover"
              onClick={() => onOpenChange(false)}
              type="button"
            >
              <IconX className="size-[18px]" />
            </button>
          </div>
          <div
            className="mt-[14px] flex shrink-0 items-start gap-5 px-6"
            role="tablist"
          >
            {(
              [
                ["logins", t("Passwords and logins")],
                ["keys", t("Keys")],
              ] as const
            ).map(([value, label]) => (
              <button
                aria-selected={tab === value}
                className={cn(
                  "border-b-2 pb-2 text-[13.5px] leading-[normal]",
                  tab === value
                    ? "border-text-strong font-medium text-text-strong"
                    : "border-transparent text-text-muted hover:text-text-strong",
                )}
                key={value}
                onClick={() => setTab(value)}
                role="tab"
                type="button"
              >
                {label}
              </button>
            ))}
          </div>
          {tab === "logins" ? (
            <LoginsTab onCopied={notify} />
          ) : (
            <KeysTab onLeave={() => onOpenChange(false)} />
          )}
        </DialogContent>
      </Dialog>
      {copied
        ? createPortal(
            <output
              aria-live="polite"
              className="-translate-x-1/2 fixed bottom-6 left-1/2 z-[60] flex max-w-[calc(100%-2rem)] items-center gap-2.5 rounded-[10px] bg-action-primary py-2.5 pr-3.5 pl-3 text-action-on-primary"
            >
              <IconCheck className="size-[15px] shrink-0" />
              <span className="truncate font-medium text-[13px]">
                {t("{{site}} password copied", { site: copied.site })}
              </span>
              {copied.clears ? (
                <span className="shrink-0 text-[12.5px]">
                  {t("gone in 30 s")}
                </span>
              ) : null}
            </output>,
            document.body,
          )
        : null}
    </>
  );
}

function LoginsTab({
  onCopied,
}: {
  onCopied: (site: string, clears: boolean) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const logins = useQuery(savedLoginsQueryOptions());
  const remove = useMutation(deleteSavedLoginMutationOptions(queryClient));
  const [query, setQuery] = useState("");
  const [failed, setFailed] = useState<string | null>(null);
  /** The login asked about before it is deleted, kept while the dialog closes. */
  const [forgetting, setForgetting] = useState<{
    id: string;
    origin: string;
  } | null>(null);
  const [asking, setAsking] = useState(false);
  const inDesktop = desktopShell() !== null;
  const rows = logins.data?.logins ?? [];
  const needle = query.trim().toLowerCase();
  const shown = needle
    ? rows.filter(
        (login) =>
          login.origin.toLowerCase().includes(needle) ||
          login.username.toLowerCase().includes(needle),
      )
    : rows;

  const copy = async (login: SavedLogin) => {
    setFailed(null);
    try {
      const { clears } = await copySavedPassword(login.id);
      onCopied(siteName(login.origin), clears);
    } catch (error) {
      setFailed(
        error instanceof Error && error.message
          ? error.message
          : t("Couldn't copy the password. Try again."),
      );
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-[14px] px-6 pt-[14px] pb-4">
      <div className="flex shrink-0 items-center gap-2">
        <label className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-[8px] border border-border-default px-2.5">
          <IconSearch className="size-[14px] shrink-0 text-text-muted" />
          <input
            aria-label={t("Search logins")}
            className="min-w-0 flex-1 bg-transparent text-[13px] text-text-strong outline-none placeholder:text-text-muted"
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("Search {{count}} logins", { count: rows.length })}
            value={query}
          />
        </label>
        <Popover>
          <PopoverTrigger
            render={
              <button className={OUTLINE_BUTTON} type="button">
                <IconPlus className="size-4" />
                {t("Add login")}
              </button>
            }
          />
          <PopoverContent align="end" className="w-72 text-[13px]">
            {t(
              "Choose Save to Passwords when you sign an agent in to a website.",
            )}
          </PopoverContent>
        </Popover>
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden rounded-[12px] border border-border-default">
        <div className="max-h-[372px] overflow-y-auto">
          {logins.isPending ? (
            <div className="p-3.5">
              <LoadingRows rows={3} />
            </div>
          ) : logins.error ? (
            <LoadError
              className="p-3.5"
              message={t("Couldn't load your passwords.")}
              onRetry={() => void logins.refetch()}
              retrying={logins.isFetching}
            />
          ) : !logins.data.passwordManager ? (
            <p className="px-3.5 py-3 text-[13px] text-text-muted">
              {t("Saved passwords are off")}
            </p>
          ) : shown.length === 0 ? (
            <p className="px-3.5 py-3 text-[13px] text-text-muted">
              {rows.length === 0
                ? t("No saved logins yet")
                : t("No login matches.")}
            </p>
          ) : (
            shown.map((login) => {
              const mark = siteMarkId(login.origin);
              const name = siteName(login.origin);
              return (
                <div
                  className="group flex items-center gap-3 border-border-default border-b py-2.5 pr-2.5 pl-3.5 last:border-b-0 hover:bg-bg-hover"
                  key={login.id}
                >
                  {mark ? (
                    <BrandMark className="size-5" id={mark} name={name} />
                  ) : (
                    <IconWorld className="size-5 shrink-0 text-text-muted" />
                  )}
                  <div className={ROW_TEXT}>
                    <span className="truncate font-medium text-[13.5px] text-text-strong">
                      {name}
                    </span>
                    <span className="truncate text-[12px] text-text-muted">
                      {login.username}
                    </span>
                  </div>
                  <span
                    aria-hidden="true"
                    className="shrink-0 font-medium text-[13px] text-text-muted max-[420px]:hidden"
                  >
                    ••••••••••
                  </span>
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <button
                          aria-label={t("Copy the password for {{site}}", {
                            site: name,
                          })}
                          className="shrink-0 rounded-[6px] border border-transparent p-[7px] text-text-strong hover:border-border-default hover:bg-bg-canvas"
                          onClick={() => void copy(login)}
                          type="button"
                        >
                          <IconCopy className="size-[15px]" />
                        </button>
                      }
                    />
                    <TooltipContent
                      className="rounded-[6px] bg-action-primary px-2 py-[5px] font-medium text-[12px] text-action-on-primary [&>div:last-child]:hidden"
                      side="bottom"
                    >
                      {t("Copy password")}
                    </TooltipContent>
                  </Tooltip>
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <button
                          aria-label={t("More for {{site}}", { site: name })}
                          className="shrink-0 rounded-[6px] p-1 text-text-strong hover:bg-bg-canvas"
                          type="button"
                        >
                          <IconDots className="size-4" />
                        </button>
                      }
                    />
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem
                        disabled={remove.isPending}
                        onClick={() => {
                          remove.reset();
                          setForgetting({
                            id: login.id,
                            origin: login.origin,
                          });
                          setAsking(true);
                        }}
                        variant="destructive"
                      >
                        {t("Delete")}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              );
            })
          )}
        </div>
      </div>
      {failed || (remove.error && !asking) ? (
        <p className="shrink-0 text-[12px] text-status-danger" role="alert">
          {failed ?? remove.error?.message}
        </p>
      ) : null}
      <p className="shrink-0 text-[12px] text-text-muted leading-[normal]">
        {inDesktop
          ? t(
              "The password goes straight to the clipboard, without appearing on screen. In the desktop app, it leaves there after 30 s.",
            )
          : t(
              "The password goes straight to the clipboard, without appearing on screen.",
            )}
      </p>
      <ConfirmDialog
        action={t("Delete")}
        error={remove.error}
        onConfirm={() => {
          if (!forgetting) return;
          remove.mutate(forgetting.id, { onSuccess: () => setAsking(false) });
        }}
        onOpenChange={setAsking}
        open={asking}
        pending={remove.isPending}
        pendingAction={t("Deleting…")}
        stacked
        title={t("Delete your login for {{origin}}?", {
          origin: forgetting?.origin ?? t("this site"),
        })}
      >
        <p>
          {t(
            "Bots can't sign in with it anymore. You can't undo this, but you can save it again the next time you sign a Bot in.",
          )}
        </p>
      </ConfirmDialog>
    </div>
  );
}

function KeysTab({ onLeave }: { onLeave: () => void }) {
  const { t } = useTranslation();
  const paths = useManagePaths();
  const queryClient = useQueryClient();
  const credentials = useQuery(credentialListQueryOptions());
  const revoke = useMutation(revokeCredentialMutationOptions(queryClient));
  const secrets = useQuery(secretsQueryOptions());
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: secretKeys.list() });
  const replace = useMutation({
    mutationFn: (input: { id: string; value: string }) =>
      replaceSecret(input.id, input.value),
    onSuccess: () => {
      setEditing(null);
      setDraft("");
      void refresh();
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => removeSecret(id),
    onSuccess: () => void refresh(),
  });
  const failed = revoke.error ?? replace.error ?? remove.error;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-[18px] overflow-y-auto px-6 pt-[18px] pb-6">
      <section className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <h3 className="flex-1 font-semibold text-[14px] text-text-strong leading-[normal]">
            {t("Saved credentials")}
          </h3>
          <Link
            {...paths.newCredential()}
            className={OUTLINE_BUTTON}
            onClick={onLeave}
          >
            <IconPlus className="size-4" />
            {t("Add")}
          </Link>
        </div>
        <p className="text-[12.5px] text-text-muted leading-[17px]">
          {t(
            "API keys and tokens of your apps and models. A saved key doesn't appear again.",
          )}
        </p>
        <div className="overflow-hidden rounded-[12px] border border-border-default">
          {credentials.isPending ? (
            <div className="p-3.5">
              <LoadingRows rows={2} />
            </div>
          ) : credentials.error ? (
            <LoadError
              className="p-3.5"
              message={t("Couldn't load credentials.")}
              onRetry={() => void credentials.refetch()}
              retrying={credentials.isFetching}
            />
          ) : credentials.data.length === 0 ? (
            <p className="px-3.5 py-3 text-[13px] text-text-muted">
              {t("No credentials yet")}
            </p>
          ) : (
            credentials.data.map((credential) => {
              const revoked = Boolean(credential.revokedAt);
              return (
                <div
                  className="flex items-center gap-3 border-border-default border-b px-3.5 py-3 last:border-b-0"
                  key={credential.id}
                >
                  <IconKey className="size-4 shrink-0 text-text-strong" />
                  <div className={cn(ROW_TEXT, "gap-0.5")}>
                    <span className="font-medium text-[13.5px] text-text-strong max-sm:break-words sm:truncate">
                      {credential.provider} · {credential.keyId}
                    </span>
                    <span className="text-[12px] text-text-muted max-sm:break-words sm:truncate">
                      {t(credential.kind === "model" ? "Model" : "Connector")} ·{" "}
                      {revoked ? t("revoked") : t("active")}
                    </span>
                  </div>
                  <span className="shrink-0 rounded-full bg-bg-muted px-2 py-0.5 font-medium text-[11.5px] text-text-muted">
                    {revoked ? t("revoked") : t("active")}
                  </span>
                  {revoked ? null : (
                    <button
                      className={TEXT_BUTTON}
                      disabled={revoke.isPending}
                      onClick={() => revoke.mutate(credential.id)}
                      type="button"
                    >
                      {t("Revoke")}
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>
      </section>
      <section className="flex flex-col gap-2">
        <h3 className="font-semibold text-[14px] text-text-strong leading-[normal]">
          {t("Saved secrets")}
        </h3>
        <p className="text-[12.5px] text-text-muted leading-[17px]">
          {t("Only the agents in its scope receive the value.")}
        </p>
        <div className="overflow-hidden rounded-[12px] border border-border-default">
          {secrets.isPending ? (
            <div className="p-3.5">
              <LoadingRows rows={2} />
            </div>
          ) : secrets.error ? (
            <LoadError
              className="p-3.5"
              message={t("Couldn't load your saved secrets.")}
              onRetry={() => void secrets.refetch()}
              retrying={secrets.isFetching}
            />
          ) : secrets.data.length === 0 ? (
            <p className="px-3.5 py-3 text-[13px] text-text-muted">
              {t("No secrets saved yet")}
            </p>
          ) : (
            secrets.data.map((secret) => (
              <div
                className="flex flex-wrap items-center gap-3 border-border-default border-b px-3.5 py-3 last:border-b-0"
                key={secret.id}
              >
                <IconKey className="size-4 shrink-0 text-text-strong" />
                <div className={cn(ROW_TEXT, "gap-0.5")}>
                  <span className="font-medium text-[13.5px] text-text-strong max-sm:break-all sm:truncate">
                    {secret.name}
                  </span>
                  <span className="text-[12px] text-text-muted max-sm:break-words sm:truncate">
                    {secret.scope === "agent"
                      ? t("This agent only")
                      : t("All your agents")}{" "}
                    ·{" "}
                    {secret.lastUsedAt
                      ? t("used")
                      : t("not used yet", { context: "key" })}
                  </span>
                </div>
                {editing === secret.id ? (
                  <form
                    className="flex w-full items-center gap-2"
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (draft)
                        replace.mutate({ id: secret.id, value: draft });
                    }}
                  >
                    <input
                      aria-label={t("New value for {{name}}", {
                        name: secret.name,
                      })}
                      autoComplete="off"
                      className="h-8 min-w-0 flex-1 rounded-[8px] border border-border-default bg-transparent px-2.5 text-[13px] outline-none"
                      onChange={(event) => setDraft(event.target.value)}
                      placeholder={t("New value")}
                      type="password"
                      value={draft}
                    />
                    <button
                      className={TEXT_BUTTON}
                      disabled={!draft || replace.isPending}
                      type="submit"
                    >
                      {t("Save")}
                    </button>
                    <button
                      className={TEXT_BUTTON}
                      onClick={() => {
                        setEditing(null);
                        setDraft("");
                      }}
                      type="button"
                    >
                      {t("Cancel")}
                    </button>
                  </form>
                ) : (
                  <>
                    <button
                      className={TEXT_BUTTON}
                      onClick={() => {
                        setEditing(secret.id);
                        setDraft("");
                      }}
                      type="button"
                    >
                      {t("Replace")}
                    </button>
                    <button
                      className={TEXT_BUTTON}
                      disabled={remove.isPending}
                      onClick={() => remove.mutate(secret.id)}
                      type="button"
                    >
                      {t("Remove")}
                    </button>
                  </>
                )}
              </div>
            ))
          )}
        </div>
      </section>
      {failed ? (
        <p className="text-[12px] text-status-danger" role="alert">
          {failed.message}
        </p>
      ) : null}
      <div className="flex items-center gap-1.5 pt-1 text-[12.5px] leading-[normal]">
        <p className="min-w-0 flex-1 text-text-muted">
          {t("Website logins are in the Passwords and logins tab.")}
        </p>
        <Link
          className="shrink-0 font-medium text-text-brand"
          onClick={onLeave}
          to="/settings/credentials"
        >
          {t("Open in Settings")}
        </Link>
      </div>
    </div>
  );
}
