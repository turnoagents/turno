import { useMutation, useQuery } from "@tanstack/react-query";
import { QRCodeSVG } from "qrcode.react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { PageSection } from "@/components/layout/page-shell";
import { BrandMark as TurnoMark } from "@/components/brand/brand-mark";
import { BrandMark } from "@/components/marks/brand-mark";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { invokeDesktop } from "@/lib/desktop/queries";
import { client } from "@/lib/client";
import { desktopShell } from "@/lib/desktop/shell";
import {
  connectLink,
  type PhoneConnection,
  serveCommand,
  stopCommand,
} from "@/lib/phone";

/**
 * THE PHONE, SET UP FROM THE COMPUTER (`MOBILE-CONTROL` #124, `MOBILE-APP` #122).
 *
 * The QR carries one thing: the address of this Turno inside the person's own Tailscale
 * (`turno://connect?url=…`). Signing in happens on the phone, with the phone's own account, so the
 * code grants nothing by itself — losing it costs nothing, and it can be shown again any time.
 *
 * NOTHING IS EXPOSED. `tailscale serve` publishes this computer's Turno inside the tailnet only; the
 * desktop app reads that state and never runs `serve`, let alone `funnel`, which would put it on the
 * public internet. When there is no address, the page says which step is missing and shows the exact
 * command for the person to run — the app does not run it for them.
 *
 * LAID OUT AS THE APPROVED PROPOSAL (`MOBILE-APP` #122, Iris's v3.1): the code with the product's
 * mark, the three steps beside it, the address with its copy button and the "ready" state, and the
 * way to stop sharing. The two marks are the vendors' own artwork — Turno's from `shared/marks`
 * through the brand drawing, Tailscale's from its press kit — because a hand-drawn approximation of
 * somebody's logo is worse than no logo at all.
 */
function phoneConnectionQueryOptions() {
  return {
    queryKey: ["desktop", "phone-connection"] as const,
    // The desktop reads this installation's own port; the page never guesses it.
    queryFn: () => invokeDesktop<PhoneConnection>("phone_connection"),
    // The person turns Tailscale on and off beside this page; a stale answer would be a wrong one.
    staleTime: 5_000,
    retry: false,
  };
}

export function PhoneSection() {
  const { t } = useTranslation();
  // In a browser there is no Tailscale to read: the section only exists in the desktop app.
  if (!desktopShell()) return null;
  return (
    <PageSection
      description={t(
        "Open Turno on your phone, over your own Tailscale. Nothing is exposed to the internet.",
      )}
      title={t("Your phone")}
    >
      <PhoneBody />
    </PageSection>
  );
}

/**
 * A PAIRING CODE, ASKED FOR ON PURPOSE (`MOBILE-APP` #122). It is a credential, so it is never issued
 * by opening a page: the person presses the button, and a fresh code replaces the old one so a
 * screenshot of the last one stops working.
 */
function usePairingCode() {
  return useMutation({
    mutationFn: () =>
      client<{ token: string; expiresAt: string }>(
        "/api/mobile/pairing/code",
        "pairing",
        {
          method: "POST",
        },
      ),
  });
}

function PhoneBody() {
  const { t } = useTranslation();
  const state = useQuery(phoneConnectionQueryOptions());
  const answer = state.data;
  const pairing = usePairingCode();
  const link = answer ? connectLink(answer, pairing.data?.token) : null;
  const [copied, setCopied] = useState(false);

  if (state.isPending) return <Muted>{t("Checking your Tailscale…")}</Muted>;
  if (state.isError)
    return (
      <Muted>
        {t("Could not read your Tailscale. Is it installed and signed in?")}
      </Muted>
    );
  if (!answer) return null;

  if (answer.state === "not-installed")
    return (
      <Item>
        <ItemContent>
          <ItemTitle>{t("Tailscale is not on this computer")}</ItemTitle>
          <ItemDescription>
            {t(
              "Install Tailscale from tailscale.com and sign in with the same account as your phone. Then come back here.",
            )}
          </ItemDescription>
        </ItemContent>
      </Item>
    );

  if (answer.state === "offline")
    return (
      <Item>
        <ItemContent>
          <ItemTitle>{t("Tailscale is turned off")}</ItemTitle>
          <ItemDescription>
            {t(
              "Turn Tailscale on in your menu bar, on the same account as your phone. The address appears here.",
            )}
          </ItemDescription>
        </ItemContent>
      </Item>
    );

  if (answer.state === "needs-serve")
    return (
      <Item>
        <ItemContent className="min-w-0">
          <ItemTitle>{t("One command left, in Terminal")}</ItemTitle>
          <ItemDescription>
            {t(
              "This publishes Turno only inside your own network, with a certificate, and keeps it off the internet. It uses port {{port}}, which nothing else on this computer serves. Run it once:",
              { port: answer.listenPort },
            )}
          </ItemDescription>
          <pre className="mt-2 max-w-full overflow-x-auto rounded-md bg-muted px-3 py-2 text-xs">
            {serveCommand(answer.port, answer.listenPort)}
          </pre>
          <ItemDescription>
            {t("Then reopen this page. Turn it off whenever you like with:")}
          </ItemDescription>
          <pre className="mt-2 max-w-full overflow-x-auto rounded-md bg-muted px-3 py-2 text-xs">
            {stopCommand(answer.listenPort)}
          </pre>
        </ItemContent>
      </Item>
    );

  /*
   * READY. The card the proposal draws: the code, the three steps, the address with its copy button
   * and the ready badge, and the note about when sharing stops.
   *
   * `ready` narrows the address to a string: the server sends one whenever `serve` is up, and an
   * address is the one thing this card cannot draw without.
   */
  if (!answer.address) return null;
  const address = answer.address;
  return (
    <div className="flex flex-col gap-6 rounded-xl border p-5 @min-[44rem]:flex-row @min-[44rem]:items-start @min-[44rem]:p-6">
      <div className="flex flex-none flex-col items-center gap-2">
        <div className="w-fit rounded-lg border bg-white p-2.5 shadow-sm">
          {link ? <QRCodeSVG size={168} value={link} /> : null}
          {/* White in both themes, so the mark on it is the dark-on-light drawing. */}
          <div className="mark-on-light mx-auto mt-2 flex w-fit items-center justify-center rounded-lg bg-white">
            <TurnoMark size={28} />
          </div>
        </div>
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-3.5">
        <Step
          icon={
            <BrandMark
              className="size-[18px]"
              id="tailscale"
              name="Tailscale"
            />
          }
          title={t(
            "Install Tailscale on the phone and sign in to the same account.",
          )}
        />
        <Step
          icon={<TurnoMark size={18} />}
          title={t(
            "Install Turno from the APK you were given, or open this address in Safari.",
          )}
        />
        <Step
          icon={<CameraGlyph />}
          title={t(
            "In Turno, point the camera at this code — or type the address. Then sign in.",
          )}
        />

        <div className="mt-1 flex flex-wrap items-center gap-2">
          <code className="min-w-0 break-all rounded-md border bg-muted px-2.5 py-1.5 font-mono text-xs">
            {address}
          </code>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              void navigator.clipboard?.writeText(address).then(() => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 2_000);
              });
            }}
          >
            {copied ? t("Copied") : t("Copy")}
          </Button>
          <span className="ml-auto inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-3 py-1 font-semibold text-emerald-700 text-xs dark:text-emerald-300">
            {t("Ready to connect")}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button
            disabled={pairing.isPending}
            onClick={() => {
              pairing.mutate();
            }}
            size="sm"
            variant="outline"
          >
            {pairing.isPending
              ? t("Making a code…")
              : pairing.data
                ? t("Make a new code")
                : t("Show a sign-in code")}
          </Button>
          {pairing.data ? (
            <span className="text-muted-foreground text-xs">
              {t("The code works once, for a few minutes.")}
            </span>
          ) : null}
        </div>
        {pairing.error ? (
          <p className="text-destructive text-sm" role="alert">
            {t("Could not make a code. Sign in again and retry.")}
          </p>
        ) : null}

        <p className="text-muted-foreground text-xs leading-relaxed">
          {t(
            "Works while Turno Desktop is open on this computer, and the computer is awake. To stop sharing, turn it off here or run the command above.",
          )}
        </p>

        <details className="text-muted-foreground text-sm">
          <summary className="cursor-pointer">{t("Advanced")}</summary>
          <p className="mt-2">
            {t(
              "The exact command, for anyone who wants to run it in Terminal:",
            )}
          </p>
          <pre className="mt-2 max-w-full overflow-x-auto rounded-md bg-muted px-3 py-2 text-xs">
            {serveCommand(answer.port, answer.listenPort)}
          </pre>
          <p className="mt-2">{t("To stop sharing:")}</p>
          <pre className="mt-2 max-w-full overflow-x-auto rounded-md bg-muted px-3 py-2 text-xs">
            {stopCommand(answer.listenPort)}
          </pre>
        </details>
      </div>
    </div>
  );
}

/** One of the three steps: its mark, and the sentence that says what to do. */
function Step({ icon, title }: { icon: React.ReactNode; title: string }) {
  return (
    <div className="flex items-start gap-3">
      <span className="flex size-7 flex-none items-center justify-center rounded-md border bg-muted/40">
        {icon}
      </span>
      <span className="min-w-0 text-sm leading-relaxed">{title}</span>
    </div>
  );
}

/** The camera step's glyph: the same rounded frame the phone draws. */
function CameraGlyph() {
  return (
    <svg
      aria-hidden="true"
      className="size-4"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      viewBox="0 0 24 24"
    >
      <path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function Muted({ children }: { children: React.ReactNode }) {
  return <p className="text-muted-foreground text-sm">{children}</p>;
}
