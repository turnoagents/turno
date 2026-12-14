import {
  IconCloud,
  IconLink,
  IconServer2,
  IconServerBolt,
} from "@tabler/icons-react";
import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { PageShell } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { addServerMutationOptions } from "@/lib/desktop/servers";
import { desktopShell } from "@/lib/desktop/shell";
import { appConfig } from "@/lib/generated/application-config";
import { queryClient } from "@/query-client";
import { OtherComputerDialog } from "./new-server-dialog";

/**
 * "Adicionar servidor" from the servers menu (CEO, 13/12: "está abrindo essa tela e não uma aba de
 * fato para adicionar um servidor"). The menu used to open the cloud plans, so adding a server
 * meant buying one. Here the first thing is the add itself: the address of a server that already
 * exists. Below it, the two ways to make a new one: on another computer (the one-command install)
 * and in the Turno cloud (the plans page, `/servers`).
 *
 * The landing is the one every tab shares (Projetos and Business): 780 px, 6vh from the top, 18 px
 * title, 36 px button, cards of 60 px.
 */
export function AddServerTab() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [address, setAddress] = useState("");
  const [otherOpen, setOtherOpen] = useState(false);
  const add = useMutation(addServerMutationOptions(queryClient));
  const desktop = desktopShell();
  const ready = address.trim() !== "" && !add.isPending && desktop;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (ready) add.mutate(address.trim());
  };

  return (
    <PageShell title={t("Add server")}>
      <div className="mx-auto flex w-full max-w-[780px] flex-col items-center px-2 pt-[6vh] pb-12 text-center sm:px-4">
        <span
          aria-hidden
          className="mb-3 grid size-10 place-items-center rounded-[10px] bg-(--bg-muted) text-(--text-muted)"
        >
          <IconServer2 className="size-5" />
        </span>
        <h2 className="font-semibold text-(--text-strong) text-[18px] leading-6">
          {t("Add server")}
        </h2>
        <p className="mt-2 max-w-[460px] text-balance text-[13.5px] text-(--text-muted) leading-5">
          {t(
            "Type the address of a {{product}} that already exists. You sign in with your account there and it shows up in the servers menu.",
            { product: appConfig.brand.productName },
          )}
        </p>

        <form
          className="mt-4 flex w-full max-w-[460px] flex-col gap-2 sm:flex-row"
          data-testid="add-server-form"
          onSubmit={submit}
        >
          <Input
            aria-label={t("Server address")}
            autoFocus
            className="h-9 flex-1 text-[13px]"
            onChange={(event) => setAddress(event.target.value)}
            placeholder="app.turnoagents.com"
            value={address}
          />
          <Button
            aria-busy={add.isPending}
            className="h-9 px-4 text-[13px]"
            disabled={!ready}
            size="sm"
            type="submit"
          >
            <IconLink />
            {t("Add")}
          </Button>
        </form>
        {add.error ? (
          <p className="mt-2 text-[12.5px] text-destructive" role="alert">
            {t("Couldn't reach that server. Check the address and try again.")}
          </p>
        ) : null}
        {desktop ? null : (
          <p className="mt-2 text-[12.5px] text-(--text-muted)">
            {t("Adding a server works in the desktop app.")}
          </p>
        )}

        <p className="mt-8 mb-3 text-[12.5px] text-(--text-muted)">
          {t("Don't have a server yet?")}
        </p>
        <ul className="grid w-full grid-cols-1 gap-2.5 sm:grid-cols-2">
          <li>
            <Choice
              description={t("Your Linux box or VPS, with one command.")}
              icon={IconServerBolt}
              onClick={() => setOtherOpen(true)}
              title={t("New server on another computer")}
            />
          </li>
          <li>
            <Choice
              description={t("Always on, in the cloud.")}
              icon={IconCloud}
              onClick={() => void navigate({ to: "/servers" })}
              title={t("Turno Cloud")}
            />
          </li>
        </ul>
      </div>
      <OtherComputerDialog onOpenChange={setOtherOpen} open={otherOpen} />
    </PageShell>
  );
}

function Choice({
  description,
  icon: Icon,
  onClick,
  title,
}: {
  description: string;
  icon: typeof IconCloud;
  onClick: () => void;
  title: string;
}) {
  return (
    <button
      className="flex h-full w-full items-center gap-3 rounded-xl border border-(--border-default) bg-(--bg-surface) px-3.5 py-3 text-left transition-colors hover:border-(--border-strong) hover:bg-(--bg-hover)"
      onClick={onClick}
      type="button"
    >
      <span
        aria-hidden
        className="grid size-8 shrink-0 place-items-center rounded-lg bg-(--bg-muted) text-(--text-muted)"
      >
        <Icon className="size-4" />
      </span>
      <span className="min-w-0">
        <span className="block truncate font-medium text-(--text-strong) text-[13px] leading-4">
          {title}
        </span>
        <span className="mt-0.5 block truncate text-[12px] text-(--text-muted) leading-4">
          {description}
        </span>
      </span>
    </button>
  );
}
