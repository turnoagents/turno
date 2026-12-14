import {
  IconArrowUpRight,
  IconCheck,
  IconMail,
  IconPlugOff,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AppPageHeader } from "@/components/connections/app-page-header";
import { ConfirmDialog } from "@/components/layout/confirm-dialog";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { parentLink } from "@/components/layout/parent-place";
import { SettingsPage } from "@/components/settings/settings-page";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { client } from "@/lib/client";

type ProviderInfo = {
  id: string;
  name: string;
  domains: string[];
  helpUrl: string;
};

type EmailStatusResponse = {
  connected: boolean;
  email?: string;
  providerId?: string;
  providerName?: string;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  imapHost?: string;
  imapPort?: number;
  imapSecure?: boolean;
  autoSavesSent?: boolean;
  helpUrl?: string;
  maxSendsPerHour: number;
  sendsInLastHour: number;
  providers: ProviderInfo[];
};

type DiscoverResponse =
  | {
      found: true;
      source: "preset" | "srv" | "autoconfig";
      domain: string;
      config: {
        providerId: string;
        providerName: string;
        smtpHost: string;
        smtpPort: number;
        smtpSecure: boolean;
        imapHost: string;
        imapPort: number;
        imapSecure: boolean;
        autoSavesSent: boolean;
        helpUrl?: string;
      };
    }
  | {
      found: false;
      needsManualConfig: true;
      domain: string;
    };

const STATUS_QUERY_KEY = ["email-app-password-status"] as const;

export function EmailAppPasswordConnectionPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showManual, setShowManual] = useState(false);
  const [detectedProvider, setDetectedProvider] = useState<{
    name: string;
    helpUrl?: string;
  } | null>(null);
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState("465");
  const [smtpSecure, setSmtpSecure] = useState(true);
  const [imapHost, setImapHost] = useState("");
  const [imapPort, setImapPort] = useState("993");
  const [imapSecure, setImapSecure] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorHelpUrl, setErrorHelpUrl] = useState<string | null>(null);
  const [successNotice, setSuccessNotice] = useState<string | null>(null);
  /** The email account asked about before it is disconnected, kept while the dialog closes. */
  const [askingDisconnect, setAskingDisconnect] = useState(false);

  const status = useQuery({
    queryKey: STATUS_QUERY_KEY,
    queryFn: async () => {
      const response = await client("/api/plugins/email-app-password/status");
      return (await response.json()) as EmailStatusResponse;
    },
  });

  const discover = useMutation({
    mutationFn: async (address: string) => {
      const response = await client(
        "/api/plugins/email-app-password/discover",
        {
          method: "POST",
          body: { email: address },
        },
      );
      return (await response.json()) as DiscoverResponse;
    },
    onSuccess: (result) => {
      if (result.found) {
        setDetectedProvider({
          name: result.config.providerName,
          helpUrl: result.config.helpUrl,
        });
        setSmtpHost(result.config.smtpHost);
        setSmtpPort(String(result.config.smtpPort));
        setSmtpSecure(result.config.smtpSecure);
        setImapHost(result.config.imapHost);
        setImapPort(String(result.config.imapPort));
        setImapSecure(result.config.imapSecure);
        setShowManual(false);
      } else {
        setDetectedProvider(null);
        setShowManual(true);
      }
    },
  });

  const connect = useMutation({
    mutationFn: async () => {
      const response = await fetch("/api/plugins/email-app-password/connect", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: email.trim(),
          password,
          ...(showManual
            ? {
                smtpHost: smtpHost.trim(),
                smtpPort: Number(smtpPort),
                smtpSecure,
                imapHost: imapHost.trim(),
                imapPort: Number(imapPort),
                imapSecure,
              }
            : {}),
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as {
        error?: string;
        helpUrl?: string;
        status?: EmailStatusResponse;
      };
      if (!response.ok) {
        const err = new Error(
          payload.error || t("Could not verify the email connection."),
        ) as Error & { helpUrl?: string };
        err.helpUrl = payload.helpUrl;
        throw err;
      }
      return payload;
    },
    onSuccess: () => {
      setErrorMessage(null);
      setErrorHelpUrl(null);
      setPassword("");
      setSuccessNotice(t("Email account connected and verified."));
      void queryClient.invalidateQueries({ queryKey: STATUS_QUERY_KEY });
    },
    onError: (err: Error & { helpUrl?: string }) => {
      setSuccessNotice(null);
      setErrorMessage(err.message);
      setErrorHelpUrl(err.helpUrl ?? null);
    },
  });

  const disconnect = useMutation({
    mutationFn: async () => {
      const response = await client(
        "/api/plugins/email-app-password/disconnect",
        { method: "DELETE" },
      );
      return (await response.json()) as { disconnected: boolean };
    },
    onSuccess: () => {
      setErrorMessage(null);
      setErrorHelpUrl(null);
      setSuccessNotice(t("Email account disconnected."));
      void queryClient.invalidateQueries({ queryKey: STATUS_QUERY_KEY });
    },
    onError: (err: Error) => {
      setErrorMessage(err.message);
    },
  });

  const back = {
    label: t("Connections"),
    linkProps: parentLink("/connections"),
  };

  const data = status.data;
  const connected = data?.connected === true;

  return (
    <SettingsPage
      backButton={back}
      title={t("Email (app password)")}
      width="standard"
    >
      <AppPageHeader
        description={t(
          "Read and send email with an app password over IMAP and SMTP.",
        )}
        mark={
          <div className="flex size-8 items-center justify-center rounded-lg border border-border bg-muted/40">
            <IconMail aria-hidden="true" className="size-4" />
          </div>
        }
        name={t("Email (app password)")}
        state={{
          label: connected ? t("Connected") : t("Not connected"),
          connected,
        }}
      />

      {errorMessage && !askingDisconnect ? (
        <div
          className="mt-4 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-destructive text-sm"
          role="alert"
        >
          <p>{errorMessage}</p>
          {errorHelpUrl ? (
            <a
              className="mt-1 inline-flex items-center gap-1 underline underline-offset-2"
              href={errorHelpUrl}
              rel="noreferrer"
              target="_blank"
            >
              {t("Open provider help to create an app password")}
              <IconArrowUpRight aria-hidden="true" className="size-3.5" />
            </a>
          ) : null}
        </div>
      ) : null}

      {successNotice ? (
        <p
          className="mt-4 text-sm text-emerald-700 dark:text-emerald-400"
          role="status"
        >
          {successNotice}
        </p>
      ) : null}

      {connected && data ? (
        <PageSection className="mt-8" title={t("Connected account")}>
          <PageRows>
            <Item size="sm">
              <ItemContent>
                <ItemTitle>{data.email}</ItemTitle>
                <ItemDescription>
                  {data.providerName} · SMTP {data.smtpHost}:{data.smtpPort} ·
                  IMAP {data.imapHost}:{data.imapPort} · {t("TLS required")} ·{" "}
                  {t("{{used}}/{{max}} sent in the last hour", {
                    used: data.sendsInLastHour,
                    max: data.maxSendsPerHour,
                  })}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Button
                  disabled={disconnect.isPending}
                  onClick={() => {
                    disconnect.reset();
                    setAskingDisconnect(true);
                  }}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  <IconPlugOff className="size-4" />
                  {t("Disconnect")}
                </Button>
              </ItemActions>
            </Item>
          </PageRows>
          <ConfirmDialog
            action={t("Disconnect")}
            error={disconnect.error}
            onConfirm={() =>
              disconnect.mutate(undefined, {
                onSuccess: () => setAskingDisconnect(false),
              })
            }
            onOpenChange={setAskingDisconnect}
            open={askingDisconnect}
            pending={disconnect.isPending}
            pendingAction={t("Disconnecting…")}
            title={t("Disconnect your email account?")}
          >
            <p>
              {t(
                "Bots can't read or send email as you until you connect it again.",
              )}
            </p>
          </ConfirmDialog>
        </PageSection>
      ) : (
        <PageSection
          className="mt-8"
          description={t(
            "Enter your email address and an app password generated in your provider's security settings. Sending always requires your approval.",
          )}
          title={t("Connect your email")}
        >
          <form
            className="mt-4 space-y-4 rounded-lg border border-border bg-card p-4"
            onSubmit={(event) => {
              event.preventDefault();
              connect.mutate();
            }}
          >
            <label className="block space-y-1 text-sm" htmlFor="email-app-addr">
              <span className="font-medium">{t("Email address")}</span>
              <Input
                autoComplete="email"
                id="email-app-addr"
                onBlur={() => {
                  if (email.includes("@")) {
                    discover.mutate(email.trim());
                  }
                }}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="name@gmail.com"
                required
                type="email"
                value={email}
              />
            </label>

            {detectedProvider ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/60 px-3 py-2 text-xs">
                <span className="inline-flex items-center gap-1.5">
                  <IconCheck
                    aria-hidden="true"
                    className="size-3.5 text-emerald-600"
                  />
                  {t("Server settings filled automatically for {{provider}}.", {
                    provider: detectedProvider.name,
                  })}
                </span>
                <div className="flex items-center gap-3">
                  {detectedProvider.helpUrl ? (
                    <a
                      className="inline-flex items-center gap-1 underline underline-offset-2"
                      href={detectedProvider.helpUrl}
                      rel="noreferrer"
                      target="_blank"
                    >
                      {t("How to create an app password")}
                      <IconArrowUpRight aria-hidden="true" className="size-3" />
                    </a>
                  ) : null}
                  <button
                    className="underline underline-offset-2"
                    onClick={() => setShowManual((prev) => !prev)}
                    type="button"
                  >
                    {showManual ? t("Hide server fields") : t("Edit servers")}
                  </button>
                </div>
              </div>
            ) : null}

            <label className="block space-y-1 text-sm" htmlFor="email-app-pwd">
              <span className="font-medium">{t("App password")}</span>
              <Input
                autoComplete="new-password"
                id="email-app-pwd"
                onChange={(event) => setPassword(event.target.value)}
                placeholder="xxxx xxxx xxxx xxxx"
                required
                type="password"
                value={password}
              />
              <span className="block text-muted-foreground text-xs">
                {t(
                  "Stored encrypted in the vault. Never logged or shown again.",
                )}
              </span>
            </label>

            {showManual ? (
              <div className="space-y-3 rounded-md border border-border bg-muted/30 p-3">
                <p className="font-medium text-xs">
                  {t("Manual server settings (TLS required)")}
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label
                    className="block space-y-1 text-xs"
                    htmlFor="email-smtp-host"
                  >
                    <span>{t("SMTP server")}</span>
                    <Input
                      id="email-smtp-host"
                      onChange={(e) => setSmtpHost(e.target.value)}
                      placeholder="smtp.example.com"
                      required={showManual}
                      value={smtpHost}
                    />
                  </label>
                  <label
                    className="block space-y-1 text-xs"
                    htmlFor="email-smtp-port"
                  >
                    <span>{t("SMTP port")}</span>
                    <Input
                      id="email-smtp-port"
                      onChange={(e) => {
                        setSmtpPort(e.target.value);
                        if (e.target.value === "465") setSmtpSecure(true);
                        if (e.target.value === "587") setSmtpSecure(false);
                      }}
                      placeholder="465"
                      required={showManual}
                      type="number"
                      value={smtpPort}
                    />
                  </label>
                  <label
                    className="block space-y-1 text-xs"
                    htmlFor="email-imap-host"
                  >
                    <span>{t("IMAP server")}</span>
                    <Input
                      id="email-imap-host"
                      onChange={(e) => setImapHost(e.target.value)}
                      placeholder="imap.example.com"
                      required={showManual}
                      value={imapHost}
                    />
                  </label>
                  <label
                    className="block space-y-1 text-xs"
                    htmlFor="email-imap-port"
                  >
                    <span>{t("IMAP port")}</span>
                    <Input
                      id="email-imap-port"
                      onChange={(e) => {
                        setImapPort(e.target.value);
                        if (e.target.value === "993") setImapSecure(true);
                      }}
                      placeholder="993"
                      required={showManual}
                      type="number"
                      value={imapPort}
                    />
                  </label>
                </div>
              </div>
            ) : !detectedProvider ? (
              <button
                className="text-muted-foreground text-xs underline underline-offset-2"
                onClick={() => setShowManual(true)}
                type="button"
              >
                {t("Configure SMTP/IMAP servers manually")}
              </button>
            ) : null}

            <div className="flex items-center justify-end gap-2">
              <Button
                disabled={connect.isPending || !email.trim() || !password}
                type="submit"
              >
                {connect.isPending
                  ? t("Testing connection…")
                  : t("Test and connect")}
              </Button>
            </div>
          </form>
        </PageSection>
      )}
    </SettingsPage>
  );
}
