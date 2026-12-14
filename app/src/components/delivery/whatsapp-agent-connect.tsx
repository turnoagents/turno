import {
  IconAlertTriangle,
  IconEye,
  IconEyeOff,
  IconInfoCircle,
  IconLock,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { BrandMark } from "@/components/marks/brand-mark";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import { useWide } from "@/hooks/use-wide";
import { useBotNames } from "@/lib/agents/bot-names";
import { deliveryKey } from "@/lib/delivery";
import {
  connectWhatsAppAgent,
  DeliveryAccountError,
  replaceWhatsAppAgentKey,
  whatsappAgentAccounts,
} from "@/lib/delivery-accounts";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import {
  AgentSelect,
  ConversationSelect,
  useAnswering,
} from "./message-account-ui";
import { deliveryErrors } from "./mobile-accounts";

/**
 * Conexões › Mensagens › Você › WhatsApp oficial (#816, Figma "WhatsApp oficial" quadros 15, 15b
 * e 15 folha). The person creates an agent in WhatsApp › Settings › Agents, copies its API key and
 * pastes it here. The key goes straight to the server, which checks it with Meta and keeps it in the
 * Vault; this screen never shows it again. A centred window on a computer, a sheet on a phone.
 *
 * With `replace`, it is the same window for a key Meta stopped accepting: only the key, since who
 * answers and where are already set on the card.
 */
export function WhatsAppAgentConnect({
  close,
  replace,
}: {
  close: () => void;
  replace?: { accountId: string };
}) {
  const { t } = useTranslation();
  const wide = useWide(640);
  const title = replace
    ? t("Paste a new WhatsApp key")
    : t("Connect official WhatsApp");
  const description = t("Talk to your agent on WhatsApp, like any contact.");
  const body = <Body close={close} replace={replace} />;
  if (wide)
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <DialogContent className="max-w-[560px] gap-5 p-6">
          <Head description={description} title={title} wide />
          {body}
        </DialogContent>
      </Dialog>
    );
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <SheetContent
        className="max-h-[92svh] gap-4 overflow-y-auto rounded-t-2xl px-5 pt-3 pb-7"
        side="bottom"
      >
        <span
          aria-hidden="true"
          className="mx-auto h-[5px] w-9 shrink-0 rounded-full bg-(--border-strong)"
        />
        <Head description={description} title={title} wide={false} />
        {body}
      </SheetContent>
    </Sheet>
  );
}

function Head({
  title,
  description,
  wide,
}: {
  title: string;
  description: string;
  wide: boolean;
}) {
  const Title = wide ? DialogTitle : SheetTitle;
  const Description = wide ? DialogDescription : SheetDescription;
  return (
    <div className="flex items-start gap-3 pr-8">
      <BrandMark className="size-8 shrink-0" id="whatsapp" name="WhatsApp" />
      <div className="flex min-w-0 flex-col gap-[3px]">
        <Title className="font-semibold text-(--text-strong) text-base leading-5">
          {title}
        </Title>
        <Description className="text-(--text-muted) text-[13px] leading-[18px]">
          {description}
        </Description>
      </div>
    </div>
  );
}

function Body({
  close,
  replace,
}: {
  close: () => void;
  replace?: { accountId: string };
}) {
  const { t } = useTranslation();
  const names = useBotNames();
  const answering = useAnswering();
  const keyId = useId();
  const helpId = useId();
  const [apiKey, setApiKey] = useState("");
  const [shown, setShown] = useState(false);
  const [agentId, setAgentId] = useState<string | null>(null);
  const [channelId, setChannelId] = useState<string | null>(null);
  const usage = useQuery({
    queryKey: ["delivery", "whatsapp-agent"],
    queryFn: whatsappAgentAccounts,
    enabled: !replace,
  });
  // The first agent this person can reach answers unless they choose; it writes in that agent's
  // own conversation unless they choose one.
  const agent = agentId ?? [...answering.reachable][0] ?? null;
  const channel =
    channelId ?? (agent ? (answering.defaultFor(agent)?.id ?? null) : null);
  const save = useMutation({
    gcTime: 0,
    mutationFn: () =>
      replace
        ? replaceWhatsAppAgentKey(replace.accountId, apiKey.trim())
        : connectWhatsAppAgent({
            agentId: agent ?? "",
            channelId: channel ?? "",
            apiKey: apiKey.trim(),
          }),
    onSuccess: () => {
      setApiKey("");
      void queryClient.invalidateQueries({ queryKey: deliveryKey });
      close();
    },
  });
  const code =
    save.error instanceof DeliveryAccountError ? save.error.code : null;
  const refused = code === "whatsapp_agent_token_invalid";
  const errorText = save.error
    ? code && deliveryErrors[code]
      ? t(deliveryErrors[code] as string)
      : t("Couldn't connect. Try again.")
    : null;
  const ready =
    apiKey.trim().length >= 10 && (replace ? true : !!agent && !!channel);
  const full =
    !replace &&
    !!usage.data &&
    usage.data.activeCount >= usage.data.maxAccounts;

  return (
    <form
      className="flex flex-col gap-5 max-sm:gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready && !full && !save.isPending) save.mutate();
      }}
    >
      <ol className="flex flex-col gap-3 rounded-[10px] bg-(--bg-sunken) p-4">
        {[
          t("In WhatsApp on your phone, open Settings › Agents."),
          replace
            ? t("Open the agent you use with Turno and copy a new API key.")
            : t("Tap Create an agent and copy the API key."),
          t("Paste the key below. It won't be shown again."),
        ].map((text, index) => (
          <li className="flex items-start gap-2.5" key={text}>
            <span className="grid size-5 shrink-0 place-items-center rounded-full border border-(--border-default) bg-(--bg-surface) font-semibold text-(--text-strong) text-[11px] tabular-nums">
              {index + 1}
            </span>
            <span className="pt-px text-(--text-default) text-[13px] leading-[18px]">
              {text}
            </span>
          </li>
        ))}
      </ol>

      <div className="flex flex-col gap-1.5">
        <label
          className="font-medium text-(--text-strong) text-[13px]"
          htmlFor={keyId}
        >
          {t("API key")}
        </label>
        <div
          className={cn(
            "flex h-10 items-center gap-2 rounded-[8px] border bg-(--bg-surface) pr-1.5 pl-3 focus-within:ring-2 focus-within:ring-(--border-focus)",
            refused
              ? "border-(--status-danger) ring-3 ring-(--status-danger)/15 focus-within:ring-(--status-danger)/25"
              : "border-(--border-strong)",
          )}
        >
          <input
            aria-describedby={helpId}
            aria-invalid={refused || undefined}
            autoComplete="off"
            className="min-w-0 flex-1 bg-transparent font-mono text-(--text-strong) text-[13px] outline-none placeholder:font-sans placeholder:text-(--text-faint)"
            id={keyId}
            onChange={(event) => {
              setApiKey(event.target.value);
              if (save.error) save.reset();
            }}
            placeholder={t("Paste the key here")}
            spellCheck={false}
            type={shown ? "text" : "password"}
            value={apiKey}
          />
          <Button
            aria-label={shown ? t("Hide key") : t("Show key")}
            onClick={() => setShown((value) => !value)}
            size="icon-sm"
            type="button"
            variant="ghost"
          >
            {shown ? <IconEyeOff /> : <IconEye />}
          </Button>
        </div>
        <p
          className={cn(
            "flex items-start gap-1.5 text-[12.5px] leading-[17px]",
            errorText ? "text-(--text-danger)" : "text-(--text-muted)",
          )}
          id={helpId}
          role={errorText ? "alert" : undefined}
        >
          {errorText ? (
            <IconAlertTriangle
              aria-hidden="true"
              className="mt-px size-3.5 shrink-0"
            />
          ) : (
            <IconLock
              aria-hidden="true"
              className="mt-px size-3.5 shrink-0 text-(--text-faint)"
            />
          )}
          {errorText ??
            t(
              "The key is kept encrypted in the Vault. The agent never sees it.",
            )}
        </p>
      </div>

      {replace ? null : (
        <div className="flex items-center gap-4 max-sm:flex-col max-sm:items-stretch max-sm:gap-2.5">
          <div className="flex items-center gap-2 max-sm:justify-between">
            <span className="shrink-0 text-(--text-muted) text-[13px]">
              {t("Answers")}
            </span>
            <AgentSelect
              className="w-[150px] max-sm:w-[210px]"
              onChange={(next) => {
                setAgentId(next);
                setChannelId(null);
              }}
              reachable={answering.reachable}
              value={agent}
            />
          </div>
          <div className="flex min-w-0 flex-1 items-center gap-2 max-sm:justify-between">
            <span className="shrink-0 text-(--text-muted) text-[13px]">
              {t("Appears in")}
            </span>
            <ConversationSelect
              agentName={agent ? names(agent) : ""}
              className="min-w-0 flex-1 max-sm:w-[210px] max-sm:flex-none"
              conversations={agent ? answering.conversationsOf(agent) : []}
              onChange={setChannelId}
              value={channel ?? ""}
            />
          </div>
        </div>
      )}

      <p className="flex items-start gap-2 rounded-[8px] bg-(--tint-info) px-3 py-2.5 text-(--text-default) text-[12.5px] leading-[17px]">
        <IconInfoCircle
          aria-hidden="true"
          className="mt-px size-[15px] shrink-0 text-(--status-info)"
        />
        {t(
          "Only you talk to this agent; to answer customers, use Company. Meta warns that these chats are not end-to-end encrypted.",
        )}
      </p>

      <div className="flex items-center gap-2 max-sm:flex-col-reverse max-sm:items-stretch">
        {usage.data ? (
          <p
            className={cn(
              "text-xs tabular-nums max-sm:order-first max-sm:text-center sm:mr-auto",
              full ? "text-(--text-warning)" : "text-(--text-faint)",
            )}
          >
            {full
              ? t(deliveryErrors.whatsapp_agent_limit_reached as string)
              : t("{{used}} of {{max}} WhatsApp agents in use", {
                  used: usage.data.activeCount,
                  max: usage.data.maxAccounts,
                })}
          </p>
        ) : (
          <span className="max-sm:hidden sm:mr-auto" />
        )}
        <Button
          className="h-8 rounded-[8px] px-3 text-[13px] max-sm:h-11"
          onClick={close}
          type="button"
          variant="outline"
        >
          {t("Cancel")}
        </Button>
        <Button
          className="h-8 rounded-[8px] px-3 text-[13px] max-sm:h-11"
          disabled={!ready || full || save.isPending}
          type="submit"
        >
          {save.isPending
            ? t("Checking with Meta…")
            : replace
              ? t("Save key")
              : t("Connect")}
        </Button>
      </div>
    </form>
  );
}
