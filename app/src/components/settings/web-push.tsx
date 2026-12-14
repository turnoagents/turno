import { IconBell, IconBellOff, IconDeviceMobile } from "@tabler/icons-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { appConfig } from "@/lib/generated/application-config";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Switch } from "@/components/ui/switch";
import {
  browserWebPushSupport,
  fetchWebPushKey,
  pushKeyBytes,
  pushRegistration,
  registerWebPush,
  unregisterWebPush,
  type WebPushSupport,
  type WebPushUiState,
  WebPushError,
  webPushUiState,
} from "@/lib/push/web-push";

/**
 * #282 — whether this browser gets a notification when a Bot replies or needs the person.
 *
 * The section is deliberately about THIS browser: the phones on the native app are listed below it,
 * and a person may have the web app on more than one. The permission prompt is raised only when the
 * switch is turned on, and the subscription is sent to the server only after the browser accepts it.
 *
 * `?push=off|on|denied|unsupported|install` in a dev build draws a state without asking the real
 * browser. It exists for the four captures the issue asks for; a built app never reads it.
 */
export function WebPushSection() {
  const { t } = useTranslation();
  const forced = forcedState();
  const [support, setSupport] = useState<WebPushSupport>(() =>
    forced === "install" || forced === "unsupported" ? forced : "ok",
  );
  const [permission, setPermission] = useState<
    NotificationPermission | "loading"
  >(() => {
    if (forced === "denied") return "denied";
    if (forced === "on" || forced === "off") return "granted";
    return "loading";
  });
  const [subscribed, setSubscribed] = useState(forced === "on");
  const [unavailable, setUnavailable] = useState(false);
  const [busy, setBusy] = useState<"on" | "off" | null>(null);
  const [error, setError] = useState<string | null>(null);
  /*
   * THE FIRST READ MAY FINISH AFTER THE PERSON HAS PRESSED THE SWITCH. It asks the browser for its
   * stored subscription while the worker is still starting; a slow answer describes the moment the
   * section mounted, not the subscription the press just made. Each press bumps this generation,
   * and the mount read drops its answer once the generation has moved — otherwise a 201 from the
   * server was followed by the switch jumping back to off (#282b, CAX11).
   */
  const generation = useRef(0);

  useEffect(() => {
    if (forced) return;
    const seen = generation.current;
    const current = () => generation.current === seen;
    let cancelled = false;
    void (async () => {
      const answer = browserWebPushSupport();
      if (answer !== "ok") {
        if (!cancelled && current()) {
          setSupport(answer);
          setPermission("default");
        }
        return;
      }
      if (!cancelled && current()) setSupport("ok");
      let permission: NotificationPermission = "default";
      try {
        permission = Notification.permission;
      } catch {
        permission = "default";
      }
      if (cancelled || !current()) return;
      setPermission(permission);
      try {
        const registration = await navigator.serviceWorker.getRegistration("/");
        const subscription = registration
          ? await registration.pushManager.getSubscription()
          : null;
        if (!cancelled && current()) setSubscribed(subscription !== null);
      } catch {
        if (!cancelled && current()) setSubscribed(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [forced]);

  const state =
    forced ?? webPushUiState({ support, permission, subscribed, unavailable });

  async function enable() {
    generation.current += 1;
    setError(null);
    setBusy("on");
    try {
      const answer = await Notification.requestPermission();
      setPermission(answer);
      if (answer !== "granted") return;

      const key = await fetchWebPushKey();
      const registration = await pushRegistration();
      let subscription = await registration.pushManager.getSubscription();
      /*
       * A subscription made for another server key cannot be reused: the browser refuses to
       * subscribe again while it exists. Replacing it here is what makes a rotated VAPID key work
       * without asking the person to clear the site.
       */
      if (subscription && !sameKey(subscription, key)) {
        await subscription.unsubscribe();
        subscription = null;
      }
      const created = subscription === null;
      subscription ??= await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: pushKeyBytes(key),
      });
      try {
        await registerWebPush(subscription);
      } catch (failure) {
        // Do not leave the browser holding a subscription the server never learned about.
        if (created) await subscription.unsubscribe().catch(() => undefined);
        throw failure;
      }
      // The browser is the authority on what it holds, not the request that just succeeded.
      const live = await registration.pushManager.getSubscription();
      setSubscribed(live !== null);
    } catch (failure) {
      if (
        failure instanceof WebPushError &&
        (failure.code === "push.unavailable" ||
          failure.code === "push.key_missing" ||
          failure.code === "web_push_unavailable")
      ) {
        setUnavailable(true);
        return;
      }
      setError(t("Couldn't turn on alerts on this device. Try again."));
    } finally {
      setBusy(null);
    }
  }

  async function disable() {
    generation.current += 1;
    setError(null);
    setBusy("off");
    try {
      const registration = await navigator.serviceWorker.getRegistration("/");
      const subscription = registration
        ? await registration.pushManager.getSubscription()
        : null;
      if (subscription) {
        await subscription.unsubscribe();
        setSubscribed(false);
        await unregisterWebPush(subscription.endpoint);
      } else {
        setSubscribed(false);
      }
    } catch {
      setError(t("Couldn't turn off alerts on this device. Try again."));
    } finally {
      setBusy(null);
    }
  }

  const Icon =
    state === "on"
      ? IconBell
      : state === "install" || state === "unsupported"
        ? IconDeviceMobile
        : IconBellOff;

  return (
    <PageSection
      description={t(
        "This applies only to this browser. {{product}} asks for permission when you turn it on.",
        { product: appConfig.brand.productName },
      )}
      title={t("Alerts on this device")}
    >
      <PageRows>
        <Item size="sm">
          <ItemMedia variant="icon">
            <Icon />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{t("This browser")}</ItemTitle>
            <ItemDescription className="line-clamp-none">
              {busy === "on"
                ? t("Turning on…")
                : busy === "off"
                  ? t("Turning off…")
                  : sentenceFor(state, t)}
            </ItemDescription>
            {error ? (
              <ItemDescription className="text-destructive">
                {error}
              </ItemDescription>
            ) : null}
          </ItemContent>
          {state === "off" || state === "on" ? (
            <ItemActions>
              <Switch
                aria-label={t("Alerts on this device")}
                checked={state === "on"}
                disabled={busy !== null}
                onCheckedChange={(next) => {
                  if (forced) return;
                  void (next ? enable() : disable());
                }}
              />
            </ItemActions>
          ) : null}
        </Item>
      </PageRows>
    </PageSection>
  );
}

function forcedState(): WebPushUiState | null {
  if (import.meta.env?.DEV !== true) return null;
  if (typeof window === "undefined") return null;
  const value = new URLSearchParams(window.location.search).get("push");
  return value === "off" ||
    value === "on" ||
    value === "denied" ||
    value === "unsupported" ||
    value === "install"
    ? value
    : null;
}

/** The one sentence each state says, so the copy lives in the catalogue and not in the branch. */
function sentenceFor(
  state: WebPushUiState,
  t: (key: string) => string,
): ReactNode {
  switch (state) {
    case "loading":
      return t("Checking this device…");
    case "install":
      return (
        <>
          {t("On iPhone, add Turno to the Home Screen from")}{" "}
          <strong>{t("Share › Add to Home Screen")}</strong>
          {t(", then open it there to turn on alerts.")}
        </>
      );
    case "insecure":
      return t("Alerts need a secure connection (HTTPS).");
    case "unsupported":
      return t(
        "This browser can't receive alerts. Open the app in Chrome, or add it to the Home Screen on iPhone.",
      );
    case "denied":
      return t(
        "Alerts are blocked for this site. Allow them in your browser's settings, then come back.",
      );
    case "unavailable":
      return t("Alerts are not set up on this server.");
    case "on":
      return t(
        "This browser gets an alert when an agent replies or needs you. Tapping it opens the conversation.",
      );
    case "off":
      return t(
        "Get an alert when an agent replies or needs you, even with the app closed.",
      );
    default:
      return t("Checking this device…");
  }
}

/** Whether the browser's stored subscription was made with the key the server has now. */
function sameKey(subscription: PushSubscription, key: string): boolean {
  const current = subscription.options?.applicationServerKey;
  if (!current) return false;
  const bytes = new Uint8Array(current);
  const wanted = pushKeyBytes(key);
  if (bytes.length !== wanted.length) return false;
  return bytes.every((value, index) => value === wanted[index]);
}
