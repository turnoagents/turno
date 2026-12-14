import { useInfiniteQuery, useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
import { desktopShell } from "@/lib/desktop/shell";
import {
  type CloudResult,
  connectCloud,
  DeliveryAccountError,
} from "@/lib/delivery-accounts";
import { BrandMark } from "@/components/marks/brand-mark";
import { useBotNames } from "@/lib/agents/bot-names";
import { conversationLabel } from "@/lib/channels/label";
import { channelListQueryOptions } from "@/lib/channels/queries";

/** What went wrong, in the words of the approved copy; anything else keeps the server's sentence. */
function cloudError(code: string | null): string | null {
  if (code === "whatsapp_cloud_token_invalid")
    return "Meta did not accept the token. Check that it is permanent.";
  if (code === "delivery_admin_required")
    return "Only administrators can connect company channels.";
  return null;
}

/**
 * Admin › Client channels: the official WhatsApp Cloud API.
 *
 * The server hands back the webhook address and a verify token that exists only this once; both are
 * shown with Copy and never stored by the screen. On the desktop there is no public address to
 * receive Meta's callbacks, so the form says that plainly and asks for a tunnel or a server address
 * before "Test and connect" can be pressed.
 */
export function CloudApiSheet({
  open,
  onOpenChange,
  fixedBot,
  desktop = desktopShell() !== null,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** A Bot's own page connects for that Bot; the admin page lets the person choose. */
  fixedBot?: string;
  /** OpenBot Desktop has no public address; the form then asks for one. */
  desktop?: boolean;
}) {
  const { t } = useTranslation();
  const wide = useWide();
  const names = useBotNames();
  const channels = useInfiniteQuery(channelListQueryOptions());
  const [channelId, setChannelId] = useState("");
  const [pickedBot, setPickedBot] = useState("");
  const chosen = channels.data?.find((channel) => channel.id === channelId);
  const list =
    channels.data?.filter(
      (channel) =>
        channel.active && (!fixedBot || channel.agentIds.includes(fixedBot)),
    ) ?? [];
  const agentId = fixedBot ?? pickedBot;
  const [phoneNumberId, setPhoneNumberId] = useState("");
  const [wabaId, setWabaId] = useState("");
  const [accessToken, setAccessToken] = useState("");
  const [appSecret, setAppSecret] = useState("");
  const [publicAddress, setPublicAddress] = useState("");
  const [result, setResult] = useState<CloudResult | null>(null);
  const connect = useMutation({
    mutationFn: () =>
      connectCloud({
        channelId,
        agentId,
        phoneNumberId,
        wabaId,
        accessToken,
        appSecret,
      }),
    onSuccess: (data) => {
      setAccessToken("");
      setAppSecret("");
      setResult(data);
    },
  });
  const close = (next: boolean) => {
    if (!next) {
      connect.reset();
      setResult(null);
      setPublicAddress("");
    }
    onOpenChange(next);
  };
  const ready =
    !!channelId &&
    !!agentId &&
    !!phoneNumberId &&
    !!wabaId &&
    !!accessToken &&
    !!appSecret &&
    !connect.isPending;
  const code =
    connect.error instanceof DeliveryAccountError ? connect.error.code : null;
  const failure = cloudError(code);
  return (
    <Sheet open={open} onOpenChange={close}>
      <SheetContent
        side={wide ? "right" : "bottom"}
        className={wide ? "sm:max-w-md" : "max-h-[90svh]"}
      >
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <BrandMark className="size-5" id="whatsapp" name="WhatsApp" />
            {t("Official WhatsApp (Cloud API)")}
          </SheetTitle>
          <SheetDescription>
            {t(
              "Connect the company's WhatsApp Business number with Meta's official API.",
            )}
          </SheetDescription>
        </SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4">
          {result ? (
            <>
              <p role="status" className="text-sm">
                {t("Number connected. Finish the setup in Meta's panel.")}
              </p>
              <label className="text-sm" htmlFor="cloud-webhook">
                {t("Webhook address")}
                <Input
                  className="mt-1 font-mono text-xs"
                  id="cloud-webhook"
                  readOnly
                  value={result.webhookUrl}
                />
              </label>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  void navigator.clipboard.writeText(result.webhookUrl)
                }
              >
                {t("Copy webhook address")}
              </Button>
              <div>
                <p className="text-sm">{t("Verification token")}</p>
                <code className="break-all">{result.verifyToken}</code>
                <Button
                  className="ml-2"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    void navigator.clipboard.writeText(result.verifyToken)
                  }
                >
                  {t("Copy verification token")}
                </Button>
              </div>
              <p className="text-muted-foreground text-xs">
                {t(
                  "The verification token appears only now. Paste it in Meta's panel together with the webhook address.",
                )}
              </p>
            </>
          ) : (
            <>
              <label className="text-sm" htmlFor="cloud-conversation">
                {t("Conversation")}
                <Select
                  items={Object.fromEntries(
                    list.map((channel) => [
                      channel.id,
                      conversationLabel(channel),
                    ]),
                  )}
                  onValueChange={(value) => {
                    setChannelId(value ?? "");
                    setPickedBot("");
                  }}
                  value={channelId || null}
                >
                  <SelectTrigger
                    className="mt-1 w-full"
                    id="cloud-conversation"
                  >
                    <SelectValue placeholder={t("Choose a conversation")} />
                  </SelectTrigger>
                  <SelectContent>
                    {list.map((channel) => (
                      <SelectItem key={channel.id} value={channel.id}>
                        {conversationLabel(channel)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>
              {!fixedBot ? (
                <label className="text-sm" htmlFor="cloud-agent">
                  {t("Agent")}
                  <Select
                    items={Object.fromEntries(
                      (chosen?.agentIds ?? []).map((id) => [id, names(id)]),
                    )}
                    onValueChange={(value) => setPickedBot(value ?? "")}
                    value={pickedBot || null}
                  >
                    <SelectTrigger className="mt-1 w-full" id="cloud-agent">
                      <SelectValue placeholder={t("Choose an agent")} />
                    </SelectTrigger>
                    <SelectContent>
                      {chosen?.agentIds.map((id) => (
                        <SelectItem key={id} value={id}>
                          {names(id)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </label>
              ) : null}
              {desktop ? (
                <div className="rounded-md border border-amber-500/60 bg-amber-500/10 p-3 text-sm">
                  <p className="font-semibold">
                    {t("This computer has no public address")}
                  </p>
                  <p className="mt-2">
                    {t(
                      "Meta needs an HTTPS address it can reach to deliver the messages. This computer is not one. Use a tunnel to it or a server, then paste the address here.",
                    )}
                  </p>
                  <label className="mt-3 block" htmlFor="cloud-public-address">
                    {t("Public address (tunnel or server)")}
                    <Input
                      className="mt-1"
                      id="cloud-public-address"
                      onChange={(event) => setPublicAddress(event.target.value)}
                      placeholder="https://…"
                      value={publicAddress}
                    />
                  </label>
                </div>
              ) : null}
              <label className="text-sm" htmlFor="cloud-phone-number">
                {t("Phone number ID")}
                <Input
                  className="mt-1"
                  id="cloud-phone-number"
                  onChange={(event) => setPhoneNumberId(event.target.value)}
                  value={phoneNumberId}
                />
              </label>
              <label className="text-sm" htmlFor="cloud-waba">
                {t("WhatsApp Business account ID")}
                <Input
                  className="mt-1"
                  id="cloud-waba"
                  onChange={(event) => setWabaId(event.target.value)}
                  value={wabaId}
                />
              </label>
              <label className="text-sm" htmlFor="cloud-token">
                {t("Permanent access token")}
                <Input
                  autoComplete="off"
                  className="mt-1"
                  id="cloud-token"
                  onChange={(event) => setAccessToken(event.target.value)}
                  type="password"
                  value={accessToken}
                />
              </label>
              <label className="text-sm" htmlFor="cloud-secret">
                {t("App secret")}
                <Input
                  autoComplete="off"
                  className="mt-1"
                  id="cloud-secret"
                  onChange={(event) => setAppSecret(event.target.value)}
                  type="password"
                  value={appSecret}
                />
              </label>
              <p className="text-muted-foreground text-xs">
                {t(
                  "Nothing here is shown again after the number is connected.",
                )}
              </p>
              {connect.error ? (
                <p className="text-destructive text-sm" role="alert">
                  {failure
                    ? t(failure)
                    : t("Could not connect the number. Try again.")}
                </p>
              ) : null}
            </>
          )}
        </div>
        <SheetFooter>
          {result ? null : (
            <Button
              disabled={desktop ? true : !ready}
              onClick={() => connect.mutate()}
            >
              {t("Test and connect")}
            </Button>
          )}
          <Button variant="outline" onClick={() => close(false)}>
            {result ? t("Done") : t("Cancel")}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
