import {
  IconAlertTriangle,
  IconBrandWhatsapp,
  IconPlus,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { CloudApiSheet } from "@/components/delivery/cloud-api-sheet";
import { MobileConnect } from "@/components/delivery/mobile-accounts";
import { PageEmpty } from "@/components/layout/page-shell";
import { BrandMark } from "@/components/marks/brand-mark";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/toast";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { deliveryKey, deliveryQueryOptions } from "@/lib/delivery";
import { removeDeliveryAccount } from "@/lib/delivery-accounts";
import {
  type CompanyAccount,
  companyDeliveryQueryOptions,
  type RefusedDelivery,
  refusalSentence,
} from "@/lib/delivery-admin";
import { deliveryWindow } from "@/lib/delivery-window";
import { desktopShell } from "@/lib/desktop/shell";
import { queryClient } from "@/query-client";
import {
  ACTION,
  AgentSelect,
  CARD,
  CONNECT,
  SectionTitle,
  statusTag,
  Tag,
  useAnswering,
  useRetarget,
} from "./message-account-ui";

const statusLabel: Record<CompanyAccount["status"], string> = {
  connected: "Active",
  pairing: "Waiting",
  action_required: "Needs your attention",
  error: "Didn't work",
  disabled: "Off",
};
/** Account failures are their own sentences; the guard refusals are for messages. */
const accountError: Record<string, string> = {
  whatsapp_pairing_expired: "The QR code expired. Generate another one.",
  whatsapp_logged_out: "WhatsApp disconnected this number. Scan a new QR code.",
  whatsapp_bridge_unavailable:
    "Could not start WhatsApp on this computer. Try again.",
  whatsapp_cloud_token_invalid:
    "Meta did not accept the token. Check that it is permanent.",
  telegram_token_invalid:
    "Telegram did not accept this token. Copy it again from BotFather.",
  delivery_risk_ack_required: "Confirm the risk notice before connecting.",
};
function AccountMark({
  transport,
}: {
  transport: CompanyAccount["transport"];
}) {
  return transport === "telegram" ? (
    <BrandMark className="size-7" id="telegram" name="Telegram" />
  ) : (
    <BrandMark className="size-7" id="whatsapp" name="WhatsApp" />
  );
}

/** A day as the app's language writes it, without the full stop Portuguese puts after the month. */
function shortDate(value: string, language: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date
        .toLocaleDateString(language, { day: "numeric", month: "short" })
        .replace(" de ", " ")
        .replace(/\.$/, "");
}

function transportLabel(transport: CompanyAccount["transport"]) {
  return transport === "telegram"
    ? "Telegram"
    : transport === "whatsapp_cloud"
      ? "Meta official API"
      : "Regular number";
}

function clientInitials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0];
  if (!first) return "?";
  const last = parts[parts.length - 1];
  if (parts.length === 1 || !last) return first.slice(0, 2).toUpperCase();
  return `${first[0] ?? ""}${last[0] ?? ""}`.toUpperCase();
}

/**
 * Conexões › Mensagens › Empresa: the company's WhatsApp and Telegram accounts, the customers who
 * wrote to them, and the messages the guards refused to send. The page is an administrator's and
 * the server checks the same permission on every route it reads.
 *
 * Connecting opens the same guarded sheets the personal screen uses, in their company path (an
 * admin picks the responsible Bot; the unofficial route needs the risk acceptance).
 */
export function ClientChannels() {
  const { t, i18n } = useTranslation();
  const answering = useAnswering();
  const retarget = useRetarget();
  const [details, setDetails] = useState(false);
  const company = useQuery(companyDeliveryQueryOptions());
  const reach = useQuery(deliveryQueryOptions());
  const user = useQuery(currentUserQueryOptions());
  const [cloud, setCloud] = useState(false);
  const [unofficial, setUnofficial] = useState(false);
  const [now, setNow] = useState(Date.now);
  const remove = useMutation({
    mutationFn: removeDeliveryAccount,
    onSettled: () => {
      void queryClient.invalidateQueries({
        queryKey: companyDeliveryQueryOptions().queryKey,
      });
      void queryClient.invalidateQueries({ queryKey: deliveryKey });
    },
  });
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const accounts = company.data?.accounts ?? [];
  const refused = company.data?.refused ?? [];
  const clients = company.data?.clients ?? [];
  const noPublicAddress =
    desktopShell() !== null || reach.data?.available.publicUrl === false;

  const changeAgent = (id: string, agentId: string) => {
    const channel = answering.defaultFor(agentId);
    if (!channel) return;
    retarget.mutate(
      { id, agentId, channelId: channel.id },
      {
        onSuccess: () =>
          toast.add({
            title: t(
              "New customers talk to this agent. Conversations already open stay with theirs.",
            ),
          }),
      },
    );
  };
  const lastMessage = (value: string, at: number) => {
    const date = new Date(value);
    return date.toDateString() === new Date(at).toDateString()
      ? t("Last message today, {{time}}", {
          time: date.toLocaleTimeString(i18n.language, {
            hour: "2-digit",
            minute: "2-digit",
          }),
        })
      : t("Last message on {{date}}", {
          date: shortDate(value, i18n.language),
        });
  };
  const refusalLine = (failure: RefusedDelivery) =>
    `${
      failure.contactName
        ? t("To {{name}}", { name: failure.contactName })
        : (failure.accountLabel ?? t("A customer"))
    }: ${t(refusalSentence(failure.errorCode))}`;

  return (
    <>
      {company.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {t("Could not load the client channels. Try again.")}
        </p>
      ) : null}
      <div className="flex flex-col gap-[22px]">
        <div className="flex items-center gap-3 max-sm:flex-wrap">
          <SectionTitle
            description={t(
              "The customer talks to the company. Each number answers through the agent you choose.",
            )}
            title={t("Numbers that answer customers")}
          />
          {/* Figma 200:342848: one primary "+ Conectar número" opens the two WhatsApp options. */}
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button className={CONNECT} />}>
              <IconPlus className="size-4" />
              {t("Connect number")}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => setCloud(true)}>
                {t("Connect official WhatsApp")}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setUnofficial(true)}>
                {t("Connect unofficial WhatsApp")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {accounts.length === 0 && !company.isPending ? (
          <PageEmpty
            icon={IconBrandWhatsapp}
            title={t("No client channel yet")}
          >
            {t(
              "Connect the company's WhatsApp or Telegram to answer customers from here.",
            )}
          </PageEmpty>
        ) : (
          <ul className={CARD}>
            {accounts.map((account) => {
              const unofficialAccount = account.transport === "whatsapp";
              const own =
                company.data?.source === "own" ||
                (account.ownerId !== undefined &&
                  account.ownerId === user.data?.id);
              return (
                <li
                  className="flex items-center gap-3 border-(--border-default) border-b px-4 py-3.5 last:border-b-0 max-md:flex-wrap"
                  key={account.id}
                >
                  <AccountMark transport={account.transport} />
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5 leading-[normal]">
                    <div className="flex items-center gap-2">
                      <span className="truncate font-semibold text-(--text-strong) text-[14px]">
                        {account.label}
                      </span>
                      {unofficialAccount ? (
                        <Tag tone="warning">{t("Unofficial")}</Tag>
                      ) : null}
                      {!unofficialAccount || account.status !== "connected" ? (
                        <Tag tone={statusTag[account.status]}>
                          {t(statusLabel[account.status])}
                        </Tag>
                      ) : null}
                    </div>
                    <p className="text-(--text-muted) text-[12.5px]">
                      {t(transportLabel(account.transport))}
                      {unofficialAccount && account.riskAcceptedAt
                        ? ` · ${t("accepted by {{name}} on {{date}}", {
                            name:
                              account.riskAcceptedByName ??
                              t("an administrator"),
                            date: shortDate(
                              account.riskAcceptedAt,
                              i18n.language,
                            ),
                          })}`
                        : ""}
                      {account.errorCode
                        ? ` · ${t(
                            accountError[account.errorCode] ??
                              "The connection needs attention.",
                          )}`
                        : ""}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-3 max-md:basis-full max-md:pl-10 max-sm:flex-wrap max-sm:gap-2">
                    {account.agentId ? (
                      <AgentSelect
                        className="w-[150px]"
                        // Another administrator's number is answered from their conversations.
                        disabled={
                          !own ||
                          retarget.isPending ||
                          account.status !== "connected"
                        }
                        fallbackName={account.agentName}
                        onChange={(agentId) => changeAgent(account.id, agentId)}
                        reachable={answering.reachable}
                        value={account.agentId}
                      />
                    ) : null}
                    {account.waLink ? (
                      <Button
                        className={ACTION}
                        render={
                          <a
                            href={account.waLink}
                            rel="noreferrer noopener"
                            target="_blank"
                          />
                        }
                        variant="outline"
                      >
                        {t("Open in WhatsApp")}
                      </Button>
                    ) : null}
                    {unofficialAccount ? (
                      <Button
                        className={ACTION}
                        onClick={() => setCloud(true)}
                        variant="outline"
                      >
                        {t("Migrate to the official API")}
                      </Button>
                    ) : null}
                    {account.transport === "telegram" &&
                    own &&
                    account.status !== "disabled" ? (
                      <Button
                        className={ACTION}
                        disabled={remove.isPending}
                        onClick={() => remove.mutate(account.id)}
                        variant="outline"
                      >
                        {t("Disconnect")}
                      </Button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {remove.isError ? (
          <p className="text-(--text-danger) text-[12.5px]" role="alert">
            {t("Could not disconnect. Try again.")}
          </p>
        ) : null}

        <SectionTitle
          description={t(
            "Who wrote, the last message and the WhatsApp 24 h window.",
          )}
          title={t("Clients")}
        />
        {clients.length === 0 && !company.isPending ? (
          <PageEmpty icon={IconBrandWhatsapp} title={t("No client yet")}>
            {t("A customer appears here after the first message.")}
          </PageEmpty>
        ) : (
          <ul className={CARD}>
            {clients.map((client) => {
              const windowLeft = deliveryWindow(client.windowEndsAt, now);
              return (
                <li
                  className="flex items-center gap-3 border-(--border-default) border-b px-4 py-3 last:border-b-0"
                  key={client.id}
                >
                  <span className="grid size-[30px] shrink-0 place-items-center rounded-full bg-(--bg-muted) font-semibold text-(--text-strong) text-[11.5px]">
                    {clientInitials(client.contactName)}
                  </span>
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5 leading-[normal]">
                    <p className="truncate font-medium text-(--text-strong) text-[14px]">
                      {client.contactName}
                    </p>
                    <p className="text-(--text-muted) text-[12.5px]">
                      {client.lastInboundAt
                        ? lastMessage(client.lastInboundAt, now)
                        : client.accountLabel}
                      {windowLeft
                        ? windowLeft.open
                          ? ` · ${
                              windowLeft.hours > 0
                                ? t("window open, {{hours}} h left", {
                                    hours: windowLeft.hours,
                                  })
                                : t("window open, {{minutes}} min left", {
                                    minutes: windowLeft.minutes,
                                  })
                            }`
                          : ` · ${t("window closed")}`
                        : ""}
                    </p>
                  </div>
                  {windowLeft ? (
                    <Tag tone={windowLeft.open ? "success" : "neutral"}>
                      {windowLeft.open ? t("Window open") : t("Window closed")}
                    </Tag>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}

        {refused[0] ? (
          <div className="rounded-[14px] bg-(--tint-warning) px-4 py-3">
            <div className="flex items-center gap-3 max-sm:flex-wrap max-sm:items-start">
              <IconAlertTriangle
                aria-hidden
                className="size-[18px] shrink-0 text-(--text-warning)"
              />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5 leading-[normal] max-sm:basis-[calc(100%-2.5rem)]">
                <p className="font-semibold text-(--text-strong) text-[14px]">
                  {refused.length === 1
                    ? t("1 message was not sent")
                    : t("{{count}} messages were not sent", {
                        count: refused.length,
                      })}
                </p>
                <p className="text-(--text-default) text-[12.5px]">
                  {refusalLine(refused[0])}
                </p>
              </div>
              <Button
                aria-expanded={details}
                className={`${ACTION} max-sm:ml-[30px]`}
                onClick={() => setDetails((open) => !open)}
                variant="outline"
              >
                {details ? t("Hide details") : t("View details")}
              </Button>
            </div>
            {details ? (
              <ul className="mt-3 flex flex-col gap-2 border-(--border-default) border-t pt-3 pl-[30px] text-(--text-default) text-[12.5px] leading-[17px]">
                {refused.map((failure) => (
                  <li key={failure.id}>
                    {refusalLine(failure)}{" "}
                    <code className="break-all text-(--text-muted) text-[11.5px]">
                      {failure.errorCode}
                    </code>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </div>

      <CloudApiSheet
        desktop={noPublicAddress}
        onOpenChange={setCloud}
        open={cloud}
      />
      {unofficial ? (
        <MobileConnect
          close={() => setUnofficial(false)}
          mode="company"
          platform="whatsapp"
        />
      ) : null}
    </>
  );
}
