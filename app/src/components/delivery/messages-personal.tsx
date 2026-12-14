import { IconKey, IconLock, IconPlus, IconQrcode } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { BrandMark } from "@/components/marks/brand-mark";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useBotNames } from "@/lib/agents/bot-names";
import { deliveryKey, deliveryQueryOptions } from "@/lib/delivery";
import {
  type DeliveryAccount,
  disconnectWhatsAppAgent,
  removeDeliveryAccount,
} from "@/lib/delivery-accounts";
import { queryClient } from "@/query-client";
import {
  ACTION,
  AgentSelect,
  CARD,
  CONNECT,
  ConversationSelect,
  SectionTitle,
  statusTag,
  Tag,
  useAnswering,
  useRetarget,
} from "./message-account-ui";
import {
  deliveryErrors,
  deliveryStates,
  MobileConnect,
  PairingSheet,
} from "./mobile-accounts";
import { WhatsAppAgentConnect } from "./whatsapp-agent-connect";

type Platform = "whatsapp" | "telegram";
const platformName = { whatsapp: "WhatsApp", telegram: "Telegram" } as const;

/**
 * Conexões › Mensagens › Você: the numbers a person brings for their own agents.
 *
 * It is the same pairing the old Settings › Personal WhatsApp screen offered — the QR, the
 * BotFather token and the choice of who answers — presented as the one card the design draws. The
 * connection choices stay in the same sheet (`MobileConnect`), so nothing about the pairing is
 * reimplemented here.
 */
export function MessagesPersonal() {
  const { t } = useTranslation();
  const names = useBotNames();
  const reach = useQuery(deliveryQueryOptions());
  const answering = useAnswering();
  const retarget = useRetarget();
  const [platform, setPlatform] = useState<Platform | null>(null);
  const [confirm, setConfirm] = useState<DeliveryAccount | null>(null);
  const [resume, setResume] = useState<DeliveryAccount | null>(null);
  // #816: the official WhatsApp window, to connect (`{}`) or to paste a new key for one account.
  const [official, setOfficial] = useState<{ accountId?: string } | null>(null);
  const remove = useMutation({
    mutationFn: (account: DeliveryAccount) =>
      account.transport === "whatsapp_agent"
        ? disconnectWhatsAppAgent(account.id)
        : removeDeliveryAccount(account.id),
    onSuccess: () => {
      setConfirm(null);
      void queryClient.invalidateQueries({ queryKey: deliveryKey });
    },
  });
  const accounts = (reach.data?.accounts ?? []).filter(
    (account) => account.mode === "personal",
  );
  const connect = (item: Platform) => setPlatform(item);

  return (
    <>
      {reach.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {t("Couldn't load your numbers. Reload the page.")}
        </p>
      ) : null}
      <div className="flex flex-col gap-[22px]">
        <SectionTitle
          description={t(
            "Send a message on WhatsApp or Telegram. The agent replies in the same place.",
          )}
          title={t("Talk to your agents from your phone")}
        />
        {(["whatsapp", "telegram"] as const).map((item) => {
          const held = accounts.filter((account) =>
            item === "telegram"
              ? account.transport === "telegram"
              : account.transport === "whatsapp" ||
                account.transport === "whatsapp_cloud" ||
                account.transport === "whatsapp_agent",
          );
          const available =
            item === "whatsapp"
              ? reach.data?.available.whatsappPersonal
              : reach.data?.available.telegram;
          const officialReady =
            item === "whatsapp" && !!reach.data?.available.whatsappAgent;
          if (!held.length && officialReady)
            return (
              <ChannelCard
                action={
                  <Button className={CONNECT} onClick={() => setOfficial({})}>
                    <IconPlus className="size-4" />
                    {t("Connect")}
                  </Button>
                }
                key={item}
                line={t(
                  "Create an agent in WhatsApp and paste the API key. Takes 1 minute.",
                )}
                platform={item}
                tag={<Tag tone="neutral">{t("Official")}</Tag>}
              >
                {reach.data?.available.whatsappPersonal ? (
                  <div className="flex items-center gap-1.5 border-(--border-default) border-t bg-(--bg-sunken) px-4 py-2.5 text-[12.5px] max-sm:flex-wrap">
                    <IconQrcode
                      aria-hidden
                      className="size-3.5 shrink-0 text-(--text-muted)"
                    />
                    <span className="text-(--text-muted)">
                      {t("Rather use the number on your phone, with no key?")}
                    </span>
                    <button
                      className="rounded-sm font-medium text-(--text-strong) outline-none hover:underline focus-visible:ring-2 focus-visible:ring-(--border-focus)"
                      onClick={() => connect("whatsapp")}
                      type="button"
                    >
                      {t("Connect with a QR code")}
                    </button>
                    <span className="ml-auto text-(--text-faint) text-xs max-sm:ml-0 max-sm:basis-full">
                      {t("The old way, the number can get blocked.")}
                    </span>
                  </div>
                ) : null}
              </ChannelCard>
            );
          if (!held.length)
            return (
              <ChannelCard
                action={
                  <Button
                    className={CONNECT}
                    disabled={!available}
                    onClick={() => connect(item)}
                  >
                    <IconPlus className="size-4" />
                    {t("Connect")}
                  </Button>
                }
                key={item}
                line={
                  item === "whatsapp"
                    ? t(
                        "Scan a QR code with the number your agent will answer on.",
                      )
                    : t(
                        "Create a bot in BotFather and paste the token. Takes 1 minute.",
                      )
                }
                platform={item}
              />
            );
          return held.map((account) => {
            const binding = reach.data?.bindings.find(
              (candidate) => candidate.accountId === account.id,
            );
            const isOfficial = account.transport === "whatsapp_agent";
            const busy =
              !isOfficial &&
              (account.status === "pairing" ||
                account.status === "action_required");
            const line = [
              isOfficial
                ? account.status === "action_required"
                  ? null
                  : t("{{agent}} on Turno · key kept in the Vault", {
                      agent: binding ? names(binding.agentId) : account.label,
                    })
                : account.label,
              item === "whatsapp" && account.transport === "whatsapp"
                ? t("regular number, no Meta account")
                : null,
              isOfficial && account.errorCode === "whatsapp_agent_token_invalid"
                ? t(
                    "Meta no longer accepts the key. It was deleted or replaced in WhatsApp.",
                  )
                : account.errorCode && deliveryErrors[account.errorCode]
                  ? t(deliveryErrors[account.errorCode] as string)
                  : null,
            ]
              .filter(Boolean)
              .join(" · ");
            return (
              <ChannelCard
                action={
                  isOfficial ? (
                    account.status === "action_required" ? (
                      <Button
                        className={CONNECT}
                        onClick={() => setOfficial({ accountId: account.id })}
                      >
                        <IconKey className="size-4" />
                        {t("Paste a new key")}
                      </Button>
                    ) : (
                      <div className="flex shrink-0 gap-2">
                        {account.status === "connected" ? (
                          <Button
                            className={ACTION}
                            onClick={() =>
                              setOfficial({ accountId: account.id })
                            }
                            variant="outline"
                          >
                            {t("Change key")}
                          </Button>
                        ) : null}
                        <Button
                          className={ACTION}
                          onClick={() => setConfirm(account)}
                          variant="outline"
                        >
                          {t("Disconnect")}
                        </Button>
                      </div>
                    )
                  ) : busy ? (
                    <Button
                      className={ACTION}
                      onClick={() => setResume(account)}
                      variant="outline"
                    >
                      {t("Continue")}
                    </Button>
                  ) : account.status === "connected" ? (
                    <Button
                      className={ACTION}
                      onClick={() => setConfirm(account)}
                      variant="outline"
                    >
                      {t("Disconnect")}
                    </Button>
                  ) : (
                    <Button className={CONNECT} onClick={() => connect(item)}>
                      <IconPlus className="size-4" />
                      {t("Connect")}
                    </Button>
                  )
                }
                key={account.id}
                line={line}
                platform={item}
                tag={
                  <>
                    {isOfficial ? (
                      <Tag tone="neutral">{t("Official")}</Tag>
                    ) : null}
                    <Tag tone={statusTag[account.status]}>
                      {account.status === "connected"
                        ? t("Connected")
                        : t(deliveryStates[account.status])}
                    </Tag>
                  </>
                }
              >
                {binding ? (
                  <div className="flex items-center gap-4 bg-(--bg-sunken) px-4 pt-3 pb-3.5 text-[12.5px] max-sm:flex-col max-sm:items-stretch max-sm:gap-2.5">
                    <div className="flex min-w-0 flex-1 items-center gap-2 max-sm:justify-between">
                      <span className="shrink-0 text-(--text-muted)">
                        {t("Answers")}
                      </span>
                      <AgentSelect
                        className="w-[180px] max-sm:w-[200px]"
                        disabled={
                          retarget.isPending || account.status !== "connected"
                        }
                        onChange={(agentId) => {
                          const channel = answering.defaultFor(agentId);
                          if (channel)
                            retarget.mutate({
                              id: account.id,
                              agentId,
                              channelId: channel.id,
                            });
                        }}
                        reachable={answering.reachable}
                        value={binding.agentId}
                      />
                    </div>
                    <div className="flex min-w-0 flex-1 items-center gap-2 max-sm:justify-between">
                      <span className="shrink-0 text-(--text-muted)">
                        {t("Appears in")}
                      </span>
                      <ConversationSelect
                        agentName={names(binding.agentId)}
                        className="w-[200px]"
                        conversations={answering.conversationsOf(
                          binding.agentId,
                        )}
                        disabled={
                          retarget.isPending || account.status !== "connected"
                        }
                        onChange={(channelId) =>
                          retarget.mutate({
                            id: account.id,
                            agentId: binding.agentId,
                            channelId,
                          })
                        }
                        value={binding.channelId}
                      />
                    </div>
                  </div>
                ) : null}
              </ChannelCard>
            );
          });
        })}
        <p className="flex items-center gap-2 px-1 text-(--text-faint) text-[12.5px] leading-[normal]">
          <IconLock aria-hidden className="size-3.5 shrink-0" />
          {t("Only you talk here. To answer customers, use Company.")}
        </p>
      </div>

      {official ? (
        <WhatsAppAgentConnect
          close={() => setOfficial(null)}
          replace={
            official.accountId ? { accountId: official.accountId } : undefined
          }
        />
      ) : null}
      {platform ? (
        <MobileConnect close={() => setPlatform(null)} platform={platform} />
      ) : null}
      {resume ? (
        <PairingSheet
          account={resume}
          close={() => setResume(null)}
          restart={() => {
            const next =
              resume.transport === "telegram" ? "telegram" : "whatsapp";
            setResume(null);
            setPlatform(next);
          }}
          target={reach.data?.bindings.find(
            (binding) => binding.accountId === resume.id,
          )}
        />
      ) : null}
      <Sheet
        open={!!confirm}
        onOpenChange={(open) => {
          if (!open) setConfirm(null);
        }}
      >
        <SheetContent side="bottom">
          <SheetHeader>
            <SheetTitle>{t("Disconnect this account?")}</SheetTitle>
            <SheetDescription>
              {t("The connection stops, but the conversation history stays.")}
            </SheetDescription>
          </SheetHeader>
          <SheetFooter>
            <Button variant="outline" onClick={() => setConfirm(null)}>
              {t("Cancel")}
            </Button>
            <Button
              disabled={remove.isPending}
              onClick={() => {
                if (confirm) remove.mutate(confirm);
              }}
            >
              {t("Disconnect")}
            </Button>
            {remove.isError ? (
              <p role="alert">{t("Could not disconnect. Try again.")}</p>
            ) : null}
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </>
  );
}

/** One app's card: the 32 px logo, the name and its tag, the line under it and the one action. */
function ChannelCard({
  platform,
  tag,
  line,
  action,
  children,
}: {
  platform: Platform;
  tag?: React.ReactNode;
  line: string;
  action: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div className={CARD}>
      <div className="flex items-center gap-3 p-4 max-sm:flex-wrap">
        <BrandMark
          className="size-8"
          id={platform}
          name={platformName[platform]}
        />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5 leading-[normal]">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-semibold text-(--text-strong) text-[14.5px]">
              {platformName[platform]}
            </span>
            {tag}
          </div>
          <p className="text-(--text-muted) text-[12.5px]">{line}</p>
        </div>
        {/* On a phone the answer goes under the words, the full width of the card (Figma 390). */}
        <div className="flex shrink-0 max-sm:basis-full max-sm:pl-11 max-sm:[&_button]:flex-1 max-sm:[&>*]:flex-1">
          {action}
        </div>
      </div>
      {children}
    </div>
  );
}
