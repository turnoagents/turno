import { IconChevronRight } from "@tabler/icons-react";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { QRCodeSVG } from "qrcode.react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { BrandMark } from "@/components/marks/brand-mark";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useWide } from "@/hooks/use-wide";
import { useBotNames } from "@/lib/agents/bot-names";
import { conversationLabel } from "@/lib/channels/label";
import { channelListQueryOptions } from "@/lib/channels/queries";
import { deliveryKey, type Reachability } from "@/lib/delivery";
import {
  connectTelegram,
  type DeliveryAccount,
  DeliveryAccountError,
  removeDeliveryAccount,
  startWhatsApp,
  type TelegramResult,
  type TelegramStatus,
  telegramStatus,
  type WhatsAppResult,
  type WhatsAppStatus,
  whatsappStatus,
} from "@/lib/delivery-accounts";
import { queryClient } from "@/query-client";

type Platform = "whatsapp" | "telegram";
export const deliveryErrors: Record<string, string> = {
  whatsapp_pairing_expired: "The QR code expired. Generate another one.",
  whatsapp_logged_out: "WhatsApp disconnected this number. Scan a new QR code.",
  whatsapp_bridge_unavailable:
    "Could not start WhatsApp on this computer. Try again.",
  telegram_token_invalid:
    "Telegram did not accept this token. Copy it again from BotFather.",
  delivery_risk_ack_required: "Confirm the risk notice before connecting.",
  whatsapp_agent_token_invalid:
    "Meta didn't accept this key. Check it in WhatsApp under Settings › Agents and paste it again.",
  whatsapp_agent_in_use_elsewhere:
    "Another app is reading this key. Create a new agent in WhatsApp for Turno.",
  whatsapp_agent_limit_reached:
    "You already have 5 agents connected on WhatsApp. Disconnect one first.",
};
export const deliveryStates: Record<DeliveryAccount["status"], string> = {
  connected: "Connected",
  pairing: "Waiting",
  action_required: "Needs your attention",
  error: "Didn't work",
  disabled: "Off",
};
function mark(platform: Platform) {
  return (
    <BrandMark
      id={platform}
      name={platform === "whatsapp" ? "WhatsApp" : "Telegram"}
      className="size-5"
    />
  );
}

export function MobileAccounts({
  reach,
  fixedBot,
  showDescription = true,
}: {
  reach: Reachability;
  fixedBot?: string;
  /** Off when the page above already says the same sentence. */
  showDescription?: boolean;
}) {
  const { t } = useTranslation();
  const [platform, setPlatform] = useState<Platform | null>(null);
  const [confirm, setConfirm] = useState<DeliveryAccount | null>(null);
  const [resume, setResume] = useState<DeliveryAccount | null>(null);
  const remove = useMutation({
    mutationFn: removeDeliveryAccount,
    onSuccess: () => {
      setConfirm(null);
      void queryClient.invalidateQueries({ queryKey: deliveryKey });
    },
  });
  const accounts = (reach.accounts ?? []).filter(
    (account) =>
      account.mode === "personal" &&
      (!fixedBot ||
        reach.bindings.some(
          (binding) =>
            binding.accountId === account.id && binding.agentId === fixedBot,
        )),
  );
  return (
    <>
      {showDescription ? (
        <p className="mt-6 text-sm text-muted-foreground">
          {t(
            "Talk to your agent on WhatsApp or Telegram from anywhere. It replies where you wrote.",
          )}
        </p>
      ) : null}
      {accounts.length ? (
        /*
         * The group is named for where the accounts actually are, never "Connected" over one that
         * is only waiting: a section titled "Connected" above "Waiting" reads as done when it is not
         * (the Mac pass, #69).
         */
        <PageSection
          title={
            accounts.every((account) => account.status === "connected")
              ? t("Connected")
              : accounts.some((account) => account.status === "connected")
                ? t("Connected and waiting")
                : t("Waiting for connection")
          }
        >
          <PageRows>
            {accounts.map((account) => (
              <Item key={account.id} size="sm">
                <ItemMedia variant="icon">
                  {mark(
                    account.transport === "telegram" ? "telegram" : "whatsapp",
                  )}
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{account.label}</ItemTitle>
                  <ItemDescription>
                    {t(deliveryStates[account.status])}
                    {account.maskedExternalId
                      ? ` · ${account.maskedExternalId}`
                      : ""}
                    {account.errorCode && deliveryErrors[account.errorCode]
                      ? ` · ${t(deliveryErrors[account.errorCode])}`
                      : ""}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  {account.status !== "connected" ? (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        if (
                          account.status === "pairing" ||
                          account.status === "action_required"
                        ) {
                          setResume(account);
                          return;
                        }
                        setPlatform(
                          account.transport === "telegram"
                            ? "telegram"
                            : "whatsapp",
                        );
                      }}
                    >
                      {t(
                        account.status === "disabled"
                          ? "Connect"
                          : account.status === "pairing" ||
                              account.status === "action_required"
                            ? "Continue"
                            : "Try again",
                      )}
                    </Button>
                  ) : null}
                  {account.status !== "disabled" ? (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setConfirm(account)}
                    >
                      {t("Disconnect")}
                    </Button>
                  ) : null}
                </ItemActions>
              </Item>
            ))}
          </PageRows>
        </PageSection>
      ) : null}
      <PageSection title={t("WhatsApp and Telegram")}>
        <PageRows>
          {(["whatsapp", "telegram"] as const).map((item) => (
            <Item
              key={item}
              size="sm"
              render={
                <button
                  type="button"
                  disabled={
                    item === "whatsapp"
                      ? !reach.available.whatsappPersonal
                      : !reach.available.telegram
                  }
                  onClick={() => setPlatform(item)}
                />
              }
            >
              <ItemMedia variant="icon">{mark(item)}</ItemMedia>
              <ItemContent>
                <ItemTitle>
                  {item === "whatsapp" ? "WhatsApp" : "Telegram"}
                </ItemTitle>
                <ItemDescription>
                  {item === "whatsapp"
                    ? t(
                        "Scan a QR code with the number your agent will answer on.",
                      )
                    : t(
                        "Create a bot with BotFather and paste its token here.",
                      )}
                </ItemDescription>
              </ItemContent>
              {/* The row is the button: the mark says so, and the screen reader gets it from the label. */}
              <ItemActions>
                <IconChevronRight
                  aria-hidden
                  className="size-4 text-muted-foreground"
                />
              </ItemActions>
            </Item>
          ))}
        </PageRows>
      </PageSection>
      {platform ? (
        <MobileConnect
          platform={platform}
          fixedBot={fixedBot}
          close={() => setPlatform(null)}
        />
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
          target={reach.bindings.find(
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
                if (confirm) remove.mutate(confirm.id);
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

/**
 * The pairing a person left half done: the QR or the `/start` command still open, read from the
 * account's status without starting the bridge again. "Continue" used to restart pairing and throw
 * away a QR the person was about to scan; now only the explicit "generate another" does that.
 */
export function PairingSheet({
  account,
  target,
  close,
  restart,
}: {
  account: DeliveryAccount;
  target?: { channelId: string; agentId: string };
  close: () => void;
  restart: () => void;
}) {
  const { t } = useTranslation();
  const wide = useWide();
  const whatsapp = account.transport !== "telegram";
  const [now, setNow] = useState(Date.now);
  const status = useQuery<WhatsAppStatus | TelegramStatus>({
    queryKey: ["delivery", "pairing", account.id],
    queryFn: () =>
      whatsapp ? whatsappStatus(account.id) : telegramStatus(account.id),
    gcTime: 0,
    retry: false,
    refetchInterval: (query) =>
      query.state.data?.account.status === "connected" ? false : 3000,
  });
  const start = useMutation({
    gcTime: 0,
    mutationFn: () =>
      startWhatsApp({
        channelId: target?.channelId ?? "",
        agentId: target?.agentId ?? "",
        mode: "personal",
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["delivery", "pairing", account.id],
      });
      void queryClient.invalidateQueries({ queryKey: deliveryKey });
    },
  });
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const pairing = status.data?.pairing ?? null;
  const expired = !!pairing && Date.parse(pairing.expiresAt) <= now;
  const connected = status.data?.account.status === "connected";
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <SheetContent
        side={wide ? "right" : "bottom"}
        className={wide ? "sm:max-w-md" : "max-h-[90svh]"}
      >
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            {mark(account.transport === "telegram" ? "telegram" : "whatsapp")}
            {account.label}
          </SheetTitle>
          <SheetDescription>
            {connected
              ? t("Connected")
              : expired
                ? t("The code expired. Generate another one.")
                : t("Finish connecting this number.")}
          </SheetDescription>
        </SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4">
          {connected ? (
            <p role="status">{t("Connected")}</p>
          ) : expired ? null : pairing?.kind === "qr" ? (
            <>
              <div className="w-fit rounded-lg bg-white p-3">
                <QRCodeSVG value={pairing.value} size={192} />
              </div>
              <p className="text-sm">{t("Scan this QR code in WhatsApp.")}</p>
              <p className="text-muted-foreground text-sm" role="status">
                {t("QR code expires in {{seconds}} seconds.", {
                  seconds: Math.max(
                    0,
                    Math.ceil((Date.parse(pairing.expiresAt) - now) / 1000),
                  ),
                })}
              </p>
              {(status.data as WhatsAppStatus | undefined)?.linkCommand ? (
                <div>
                  <p className="text-sm">
                    {t(
                      "Then send this message to your agent's number from your own WhatsApp:",
                    )}
                  </p>
                  <code className="break-all">
                    {(status.data as WhatsAppStatus).linkCommand}
                  </code>
                  <Button
                    className="ml-2"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      void navigator.clipboard.writeText(
                        (status.data as WhatsAppStatus).linkCommand ?? "",
                      )
                    }
                  >
                    {t("Copy")}
                  </Button>
                </div>
              ) : null}
            </>
          ) : pairing ? (
            <>
              <p>{t("Open your bot in Telegram and send this command:")}</p>
              <code className="break-all">{pairing.command}</code>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  void navigator.clipboard.writeText(pairing.command)
                }
              >
                {t("Copy")}
              </Button>
              <p className="text-muted-foreground text-sm" role="status">
                {t("Code expires in {{seconds}} seconds.", {
                  seconds: Math.max(
                    0,
                    Math.ceil((Date.parse(pairing.expiresAt) - now) / 1000),
                  ),
                })}
              </p>
            </>
          ) : (
            <p role="status">{t("Waiting for the code…")}</p>
          )}
          {status.error ? (
            <p className="text-destructive text-sm" role="alert">
              {t("Could not read the pairing. Try again.")}
            </p>
          ) : null}
          {expired && whatsapp && target ? (
            <Button disabled={start.isPending} onClick={() => start.mutate()}>
              {t("Generate another QR code")}
            </Button>
          ) : null}
          {expired && (!whatsapp || !target) ? (
            <Button onClick={restart}>{t("Start over")}</Button>
          ) : null}
        </div>
        <SheetFooter>
          <Button variant="outline" onClick={close}>
            {t("Close")}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

export function MobileConnect({
  platform,
  fixedBot,
  close,
  mode = "personal",
}: {
  platform: Platform;
  fixedBot?: string;
  close: () => void;
  mode?: "personal" | "company";
}) {
  const { t } = useTranslation();
  const wide = useWide();
  const names = useBotNames();
  const channels = useInfiniteQuery(channelListQueryOptions());
  const [channelId, setChannelId] = useState("");
  const [pickedBot, setPickedBot] = useState("");
  /*
   * A company channel is chosen by whoever runs it, and the conversation is part of that choice;
   * for one person on their own machine it is a detail, so it starts folded.
   */
  const [advanced, setAdvanced] = useState(mode === "company");
  const [token, setToken] = useState("");
  const [riskAccepted, setRiskAccepted] = useState(false);
  const [wa, setWa] = useState<WhatsAppResult | null>(null);
  const [telegram, setTelegram] = useState<TelegramResult | null>(null);
  const [now, setNow] = useState(Date.now);
  const list =
    channels.data?.filter(
      (channel) =>
        channel.active && (!fixedBot || channel.agentIds.includes(fixedBot)),
    ) ?? [];
  const agentId = fixedBot ?? pickedBot;
  /*
   * Every Bot that can answer here, once each: the same Bot may carry several conversations, and
   * the panel asks which agent, not which of its conversations.
   */
  const agentChoices = (() => {
    const seen = new Map<string, { id: string }>();
    for (const channel of list)
      for (const id of channel.agentIds) {
        if (fixedBot && id !== fixedBot) continue;
        if (!seen.has(id)) seen.set(id, { id });
      }
    return [...seen.values()];
  })();
  /*
   * Where it writes, when nobody said: the conversation the chosen agent already answers in. The
   * server takes an empty one in some paths, but the panel must send a real id, so this picks the
   * agent's own first conversation rather than asking a first-run person to choose from a list of
   * last messages.
   */
  const writing =
    channelId || list.find((c) => c.agentIds.includes(agentId))?.id || "";

  const start = useMutation({
    gcTime: 0,
    mutationFn: () =>
      startWhatsApp({
        channelId: writing,
        agentId,
        mode,
        ...(mode === "company" ? { riskAccepted } : {}),
      }),
    onSuccess: (data) => {
      setNow(Date.now());
      setWa(data);
      start.reset();
      void queryClient.resetQueries({
        queryKey: ["delivery", "pairing", data.account.id],
        exact: true,
      });
      void queryClient.invalidateQueries({ queryKey: deliveryKey });
    },
  });
  const connect = useMutation({
    gcTime: 0,
    mutationFn: () =>
      connectTelegram({
        channelId: writing,
        agentId,
        mode,
        webhook: false,
        botToken: token,
      }),
    onSuccess: (data) => {
      setToken("");
      setTelegram({ ...data, webhookUrl: null, secretToken: null });
      connect.reset();
      void queryClient.invalidateQueries({ queryKey: deliveryKey });
    },
  });
  const status = useQuery({
    queryKey: ["delivery", "pairing", wa?.account.id],
    queryFn: () => whatsappStatus(wa?.account.id ?? ""),
    enabled: !!wa && platform === "whatsapp",
    gcTime: 0,
    retry: false,
    refetchInterval: (query) =>
      query.state.data?.account.status === "connected" ||
      query.state.data?.pairingErrorCode
        ? false
        : 3000,
  });
  useEffect(() => {
    if (!wa) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [wa]);
  const pairing = status.data ? status.data.pairing : wa?.pairing;
  const expired =
    !!status.data?.pairingErrorCode ||
    (!!pairing && Date.parse(pairing.expiresAt) <= now);
  const reason = start.error ?? connect.error ?? status.error;
  const error =
    reason instanceof DeliveryAccountError
      ? reason.code
        ? deliveryErrors[reason.code]
        : null
      : null;
  const ready = !!writing && !!agentId;
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <SheetContent
        side={wide ? "right" : "bottom"}
        className={wide ? "sm:max-w-md" : "max-h-[90svh]"}
      >
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            {mark(platform)}
            {platform === "whatsapp" ? "WhatsApp" : "Telegram"}
          </SheetTitle>
          <SheetDescription>
            {t("Choose the conversation and agent that will answer.")}
          </SheetDescription>
        </SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4">
          {!wa && !telegram ? (
            <>
              {/*
                THE AGENT FIRST, THE CONVERSATION LATER. First run asked for a conversation before it
                would show a QR — and that list names conversations by their last message, which
                says nothing to somebody who has just arrived. The agent is the choice that matters;
                where it writes is a detail, in Advanced, and defaults to the conversation the agent
                already answers in.
              */}
              {!fixedBot ? (
                <label className="text-sm" htmlFor="mobile-account-agent">
                  {t("Which agent answers?")}
                  <Select
                    value={agentId || null}
                    onValueChange={(value) => setPickedBot(value ?? "")}
                    items={Object.fromEntries(
                      agentChoices.map((bot) => [bot.id, names(bot.id)]),
                    )}
                  >
                    <SelectTrigger
                      id="mobile-account-agent"
                      className="mt-1 w-full"
                    >
                      <SelectValue placeholder={t("Choose an agent")} />
                    </SelectTrigger>
                    <SelectContent>
                      {agentChoices.map((bot) => (
                        <SelectItem key={bot.id} value={bot.id}>
                          {names(bot.id)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </label>
              ) : null}
              {advanced ? (
                <>
                  <label
                    className="text-sm"
                    htmlFor="mobile-account-conversation"
                  >
                    {t("Conversation")}
                    <Select
                      value={channelId || null}
                      onValueChange={(value) => setChannelId(value ?? "")}
                      items={Object.fromEntries(
                        list.map((c) => [c.id, conversationLabel(c)]),
                      )}
                    >
                      <SelectTrigger
                        id="mobile-account-conversation"
                        className="mt-1 w-full"
                      >
                        <SelectValue placeholder={t("Choose a conversation")} />
                      </SelectTrigger>
                      <SelectContent>
                        {list.map((c) => (
                          <SelectItem key={c.id} value={c.id}>
                            {conversationLabel(c)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </label>
                  {channels.hasNextPage ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => channels.fetchNextPage()}
                    >
                      {t("Load more conversations")}
                    </Button>
                  ) : null}
                </>
              ) : (
                <button
                  className="w-fit text-sm text-muted-foreground underline decoration-border underline-offset-[5px]"
                  onClick={() => setAdvanced(true)}
                  type="button"
                >
                  {t("Advanced")}
                </button>
              )}
              {platform === "telegram" ? (
                <label className="text-sm" htmlFor="mobile-account-token">
                  {t("Create a bot with BotFather and paste its token here.")}
                  <Input
                    id="mobile-account-token"
                    className="mt-2"
                    type="password"
                    autoComplete="off"
                    value={token}
                    onChange={(event) => setToken(event.target.value)}
                  />
                </label>
              ) : (
                <>
                  <p className="text-sm">
                    {t(
                      "Scan the QR code with the WhatsApp number dedicated to your agent.",
                    )}
                  </p>
                  {mode === "company" ? (
                    <div className="rounded-md border border-amber-500 p-3 text-sm">
                      <p className="font-semibold">
                        {t("Connect unofficial WhatsApp for your company")}
                      </p>
                      <p className="mt-2">
                        {t(
                          "Works with a regular WhatsApp number, without a Meta account or a cost per message. Meta's official API may charge per message and requires approved templates to start conversations.",
                        )}
                      </p>
                      <p className="mt-2">
                        {t(
                          "This makes WhatsApp see Turno as a linked device. WhatsApp's terms do not allow this. Meta may block the number temporarily or permanently, without warning.",
                        )}
                      </p>
                      <p className="mt-2">
                        {t(
                          "If the number is blocked, the agent stops answering customers there. If it is your main number, you may lose conversations and contacts. Turno cannot undo a block; only Meta can review it.",
                        )}
                      </p>
                      <p className="mt-2">
                        {t(
                          "Turno only replies to people who wrote first, avoids repeated messages and spaces sends. This reduces risk but does not eliminate it. Use a dedicated number, never your main number.",
                        )}
                      </p>
                      <label className="mt-3 flex items-start gap-2">
                        <input
                          type="checkbox"
                          checked={riskAccepted}
                          onChange={(event) =>
                            setRiskAccepted(event.target.checked)
                          }
                        />
                        {t(
                          "I understand the number can be blocked and my company is responsible for this decision.",
                        )}
                      </label>
                      <p className="mt-2">
                        {t("Who accepted and when is recorded.")}
                      </p>
                    </div>
                  ) : null}
                </>
              )}
            </>
          ) : null}
          {wa ? (
            <>
              {status.data?.account.status === "connected" ? (
                <p role="status">{t("Connected")}</p>
              ) : expired ? (
                <p role="status">
                  {t("The QR code expired. Generate another one.")}
                </p>
              ) : pairing ? (
                <>
                  <div className="w-fit rounded-lg bg-white p-3">
                    <QRCodeSVG value={pairing.value} size={192} />
                  </div>
                  <p className="text-sm">
                    {t("Scan this QR code in WhatsApp.")}
                  </p>
                  <p className="text-sm text-muted-foreground" role="status">
                    {t("QR code expires in {{seconds}} seconds.", {
                      seconds: Math.max(
                        0,
                        Math.ceil((Date.parse(pairing.expiresAt) - now) / 1000),
                      ),
                    })}
                  </p>
                </>
              ) : (
                <p role="status">{t("Waiting for a QR code…")}</p>
              )}
              {wa.linkCommand ? (
                <div>
                  <p className="text-sm">
                    {t(
                      "Then send this message to your agent's number from your own WhatsApp:",
                    )}
                  </p>
                  <code className="break-all">{wa.linkCommand}</code>
                  <Button
                    className="ml-2"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      void navigator.clipboard.writeText(wa.linkCommand ?? "")
                    }
                  >
                    {t("Copy")}
                  </Button>
                </div>
              ) : null}
              {expired ? (
                <Button
                  disabled={start.isPending}
                  onClick={() => start.mutate()}
                >
                  {t("Generate another QR code")}
                </Button>
              ) : null}
            </>
          ) : null}
          {telegram?.pairing ? (
            <>
              <p>{t("Open your bot in Telegram and send this command:")}</p>
              <code className="break-all">{telegram.pairing.command}</code>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  void navigator.clipboard.writeText(
                    telegram.pairing?.command ?? "",
                  )
                }
              >
                {t("Copy")}
              </Button>
              <Button
                render={
                  <a
                    href={`https://t.me/${encodeURIComponent(telegram.botUsername)}?start=${encodeURIComponent(telegram.pairing.command.replace(/^\/start\s+/, ""))}`}
                    target="_blank"
                    rel="noreferrer noopener"
                  />
                }
                variant="outline"
              >
                {t("Open in Telegram")}
              </Button>
            </>
          ) : null}
          {telegram && !telegram.pairing ? (
            <p role="status">{t("Connected")}</p>
          ) : null}
          {reason ? (
            <p role="alert" className="text-sm text-destructive">
              {error ? t(error) : t("Could not connect. Try again.")}
            </p>
          ) : null}
        </div>
        <SheetFooter>
          {!wa && !telegram ? (
            <Button
              disabled={
                !ready ||
                (platform === "telegram" && !token) ||
                (platform === "whatsapp" &&
                  mode === "company" &&
                  !riskAccepted) ||
                start.isPending ||
                connect.isPending
              }
              onClick={() =>
                platform === "whatsapp" ? start.mutate() : connect.mutate()
              }
            >
              {platform === "whatsapp"
                ? t("Generate QR code")
                : t("Connect Telegram")}
            </Button>
          ) : null}
          <Button variant="outline" onClick={close}>
            {t("Close")}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
