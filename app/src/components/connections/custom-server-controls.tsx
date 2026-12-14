import { IconServer2, IconTrash, IconX } from "@tabler/icons-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  removePluginServerMutationOptions,
  setServerVisibilityMutationOptions,
} from "@/lib/plugins/mutations";
import type { PluginServer } from "@/lib/plugins/queries";
import { cn } from "@/lib/utils";

/*
 * Figma "Conexões · servidor personalizado: para quem é e excluir" (479:483355), quadros 11–13b: a
 * server added by its address, open in the column beside the list, says who it is for and can be
 * deleted. "Só eu" and Delete ask first (12, 13, 13b); opening it to everyone takes no question,
 * because it takes nobody's access away. On a phone the same question is a sheet from the bottom.
 */

const HEADING =
  "font-semibold text-(--text-muted) text-[11px] uppercase tracking-[0.05em]";

export function CustomServerAudience({
  server,
  canChange,
}: {
  server: PluginServer;
  canChange: boolean;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const isPrivate = server.visibility === "private";
  const [asking, setAsking] = useState(false);
  const setVisibility = useMutation({
    ...setServerVisibilityMutationOptions(queryClient),
    onSuccess: () => setAsking(false),
  });

  return (
    <section
      className="flex flex-col gap-2"
      data-testid="added-server-audience"
    >
      <h3 className={HEADING}>{t("Who it's for")}</h3>
      {canChange ? (
        <SegmentedControl
          aria-label={t("Who it's for")}
          dense
          onValueChange={(next) => {
            if (next === "private" && !isPrivate) setAsking(true);
            else if (next === "public" && isPrivate)
              setVisibility.mutate({
                serverId: server.id,
                visibility: "public",
              });
          }}
          options={[
            { id: "private", label: t("Just me") },
            { id: "public", label: t("Everyone here") },
          ]}
          stretch
          value={isPrivate ? "private" : "public"}
        />
      ) : null}
      <p className="text-(--text-muted) text-[12.5px]">
        {isPrivate
          ? t("Only you and your agents can use this server.")
          : t(
              "Everyone in this deployment can use this server. Each person connects their own account.",
            )}
      </p>
      {setVisibility.error && !asking ? (
        <p className="text-(--text-danger) text-[12px]" role="alert">
          {setVisibility.error.message}
        </p>
      ) : null}
      <ServerQuestion
        action={setVisibility.isPending ? t("Saving…") : t("Make just for me")}
        busy={setVisibility.isPending}
        error={setVisibility.error?.message}
        onConfirm={() =>
          setVisibility.mutate({ serverId: server.id, visibility: "private" })
        }
        onOpenChange={setAsking}
        open={asking}
        subtitle={t("Custom server")}
        title={t("Make {{title}} just for you?", { title: server.title })}
      >
        {t(
          "Everyone else loses access to {{title}} and their connections to it are removed. The server stays here for you.",
          { title: server.title },
        )}
      </ServerQuestion>
    </section>
  );
}

export function CustomServerDelete({
  server,
  onDeleted,
  personal,
}: {
  server: PluginServer;
  onDeleted: () => void;
  personal: boolean;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const justYou = personal || server.visibility === "private";
  const [asking, setAsking] = useState(false);
  const remove = useMutation({
    ...removePluginServerMutationOptions(queryClient),
    onSuccess: () => {
      setAsking(false);
      onDeleted();
    },
  });
  const title = server.title;

  return (
    <section
      className="flex flex-col items-start gap-2 pt-2"
      data-testid="added-server-delete"
    >
      <h3 className={HEADING}>{t("Server")}</h3>
      <button
        className="flex items-center gap-1.5 py-1.5 font-medium text-(--text-danger) text-[13px] hover:underline"
        onClick={() => setAsking(true)}
        type="button"
      >
        <IconTrash className="size-3.5" />
        {t("Delete server")}
      </button>
      <p className="text-(--text-faint) text-[12px]">
        {justYou
          ? t("Removes this server and your agents' access to its tools.")
          : t("Removes this server for everyone in this deployment.")}
      </p>
      <ServerQuestion
        action={
          remove.isPending
            ? t("Deleting…")
            : justYou
              ? t("Delete server")
              : t("Delete for everyone")
        }
        busy={remove.isPending}
        danger
        error={remove.error?.message}
        onConfirm={() => remove.mutate(server.id)}
        onOpenChange={setAsking}
        open={asking}
        subtitle={
          justYou
            ? t("Custom server · just you")
            : t("Custom server · everyone")
        }
        testid="added-server-delete-who"
        title={
          justYou
            ? t("Delete {{title}}?", { title })
            : t("Delete {{title}} for everyone?", { title })
        }
      >
        {justYou
          ? t(
              "Only you lose access to {{title}}. Your agents lose access to its tools. You can't undo this.",
              { title },
            )
          : t(
              "Everyone in this deployment loses access to {{title}}, along with every agent's access to its tools and every connected account. You can't undo this.",
              { title },
            )}
      </ServerQuestion>
    </section>
  );
}

/*
 * Quadros 12, 13 e 13b: a 460px window on the computer (radius 16, padding 24, gap 18) and, below
 * 768px, a sheet from the bottom with a grabber and the two buttons side by side.
 */
function ServerQuestion({
  open,
  onOpenChange,
  title,
  subtitle,
  children,
  action,
  onConfirm,
  busy,
  danger = false,
  error,
  testid,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  subtitle: string;
  children: ReactNode;
  action: string;
  onConfirm: () => void;
  busy: boolean;
  danger?: boolean;
  error?: string;
  testid?: string;
}) {
  const { t } = useTranslation();
  const button = "h-8 rounded-lg px-3 font-medium text-[13px] max-md:flex-1";
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        className={cn(
          "max-w-[460px] gap-[18px] rounded-2xl border-(--border-default) bg-(--bg-canvas) p-6 shadow-(--shadow-modal)",
          "max-md:top-auto max-md:bottom-0 max-md:left-0 max-md:w-full max-md:max-w-none max-md:translate-x-0 max-md:translate-y-0 max-md:gap-3.5 max-md:rounded-none max-md:rounded-t-2xl max-md:border-x-0 max-md:border-b-0 max-md:px-5 max-md:pt-2.5 max-md:pb-[34px]",
        )}
        showCloseButton={false}
      >
        <span
          aria-hidden="true"
          className="mx-auto h-[5px] w-9 shrink-0 rounded-[3px] bg-(--border-strong) md:hidden"
        />
        <div className="flex items-center gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-(--border-default) bg-(--bg-canvas)">
            <IconServer2
              className="size-[22px] text-(--text-muted)"
              stroke={1.6}
            />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <DialogTitle className="font-semibold text-(--text-strong) text-[17px] leading-[21px]">
              {title}
            </DialogTitle>
            <p className="text-(--text-muted) text-[12.5px]">{subtitle}</p>
          </div>
          <DialogClose
            aria-label={t("Close")}
            className="shrink-0 self-start pt-[11px] text-(--text-faint) hover:text-(--text-strong) max-md:self-center max-md:pt-0"
          >
            <IconX className="size-[18px]" />
          </DialogClose>
        </div>
        <DialogDescription
          className="text-(--text-faint) text-[13px] leading-[19px]"
          data-testid={testid}
        >
          {children}
        </DialogDescription>
        {error ? (
          <p className="text-(--text-danger) text-[12.5px]" role="alert">
            {error}
          </p>
        ) : null}
        <div className="flex items-center justify-end gap-2 pt-1 max-md:gap-2.5 max-md:pt-2">
          <Button
            className={cn(
              button,
              "border border-(--border-default) bg-(--bg-canvas) text-(--text-strong) hover:bg-(--bg-muted)",
            )}
            onClick={() => onOpenChange(false)}
            type="button"
            variant="ghost"
          >
            {t("Cancel")}
          </Button>
          <Button
            className={cn(
              button,
              danger
                ? "bg-(--status-danger) text-white hover:bg-(--status-danger)/90 dark:text-(--action-on-primary)"
                : undefined,
            )}
            disabled={busy}
            onClick={onConfirm}
            type="button"
          >
            {action}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
