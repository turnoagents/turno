/**
 * The phone's way into the computer when the account has no workspace role (#302, brief 2).
 *
 * On a cloud deployment the person's workspace is their own computer: the account created by an
 * invitation has an identity and no role, and `WaitingAccountPage` used to be the end of the road —
 * a page that says "open Turno on your computer" to somebody already holding the phone. This page
 * is the other half: it takes the account's computers, pins the computer's key on first contact,
 * opens the channel, and gets out of the way once the computer has authenticated the phone.
 *
 * THE COMPUTER'S APPROVAL IS STILL THE COMPUTER'S. Nothing here approves a device, mints a channel
 * credential or softens a refusal: `startRemote` owns the order (account → trust → signalling →
 * `auth`), and the screens only say which step the person is on.
 *
 * THE PAGE DOES NOT INVENT A COMPUTER. An account with none sees the list say so, and a key that
 * changed shows "this computer changed identity" instead of re-pinning it.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import * as React from "react";
import { WaitingAccountPage } from "@/components/auth/waiting-account-page";
import type { PhoneScreen } from "@/components/remote/phone-connection";
import { PhoneConnectionScreen } from "@/components/remote/phone-connection";
import { PhoneNoComputerOnboarding } from "@/components/remote/phone-onboarding";
import { authKeys } from "@/lib/auth/queries";
import { appConfig } from "@/lib/generated/application-config";
import { startRemote } from "@/lib/remote/boot";
import { deviceName } from "@/lib/remote/device";
import {
  type Identity,
  indexedDbStore,
  loadIdentity,
} from "@/lib/remote/identity";
import type { RemoteLink } from "@/lib/remote/link";
import {
  clearRemoteOfflineData,
  readRemoteChannelList,
  readRemoteOfflineProfile,
} from "@/lib/remote/offline-cache";
import {
  clearRemoteSession,
  isRemoteComputerAsleep,
  setRemoteSession,
  setRemoteSessionUser,
  updateRemoteSnapshot,
} from "@/lib/remote/session";
import type { SignalingFailure } from "@/lib/remote/signaling";
import { fetchComputers } from "@/lib/remote/signaling";
import {
  type Computer,
  indexedDbTrustStore,
  type TrustStore,
} from "@/lib/remote/trust";

export function PhoneAccessPage({ email }: { email: string }) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const [screen, setScreen] = React.useState<PhoneScreen>({
    kind: "connecting",
  });
  const [cancelled, setCancelled] = React.useState(false);
  const [attempt, setAttempt] = React.useState(0);
  const identity = React.useRef<Identity | undefined>(undefined);
  const trust = React.useRef<TrustStore | undefined>(undefined);
  const chosen = React.useRef<Computer | undefined>(undefined);
  const reloaded = React.useRef(false);

  const connect = React.useCallback(
    async (computer: Computer, who: Identity, store: TrustStore) => {
      chosen.current = computer;
      setScreen({ kind: "connecting" });
      let currentLink: RemoteLink | undefined;
      const link = await startRemote({
        identity: who,
        appVersion: appConfig.release,
        trust: store,
        post: fetch,
        // One computer: the person already chose it, or the account has only this one.
        listComputers: async () => [computer],
        onSnapshot: (snapshot) => {
          updateRemoteSnapshot(snapshot, currentLink);
          switch (snapshot.state) {
            case "pending":
              setScreen({
                kind: "waiting",
                deviceName: deviceName(),
                ...(snapshot.approvalExpiresAt
                  ? { expiresAt: snapshot.approvalExpiresAt }
                  : {}),
              });
              return;
            case "refused":
              if (snapshot.reason === "revoked") {
                void clearRemoteOfflineData();
              }
              setScreen({ kind: "refused", reason: snapshot.reason });
              return;
            case "identity-changed":
              setScreen({ kind: "identity-changed" });
              return;
            case "two-factor":
              // The server no longer asks for it (28/11); an older one still does. The account
              // can turn the factor on in Settings, but the phone flow does not send anyone there.
              setScreen({
                kind: "error",
                reason:
                  "This server still asks for two-step verification. Update it and try again.",
              });
              return;
            case "direct":
            case "relay":
              if (currentLink) {
                setRemoteSession(currentLink, snapshot, computer.computerId);
              }
              setScreen({ kind: "connected" });
              return;
            case "asleep":
              void (async () => {
                const profile = await readRemoteOfflineProfile(
                  computer.computerId,
                );
                if (!profile || !currentLink) return;
                const cached = await readRemoteChannelList({
                  computerId: computer.computerId,
                  userId: profile.userId,
                });
                if (cached.length === 0) return;
                setRemoteSession(currentLink, snapshot, computer.computerId);
                setRemoteSessionUser(profile.userId);
                queryClient.setQueryData(authKeys.currentUser(), {
                  id: profile.userId,
                  email: profile.email,
                  name: profile.name,
                  role: profile.role,
                });
                setScreen({ kind: "connected" });
              })();
              return;
            case "error":
              setScreen({ kind: "error", reason: snapshot.reason });
              return;
            case "connecting":
              // A waiting screen already says what is happening and carries the countdown; a
              // transient reconnect must not replace it with a spinner.
              setScreen((current) =>
                current.kind === "waiting" ? current : { kind: "connecting" },
              );
              return;
            case "off":
              return;
          }
        },
      });
      currentLink = link;
      if (link) {
        if (
          link.snapshot.state === "direct" ||
          link.snapshot.state === "relay"
        ) {
          setRemoteSession(link, link.snapshot, computer.computerId);
        } else if (link.snapshot.state === "asleep") {
          const profile = await readRemoteOfflineProfile(computer.computerId);
          if (profile) {
            const cached = await readRemoteChannelList({
              computerId: computer.computerId,
              userId: profile.userId,
            });
            if (cached.length > 0) {
              setRemoteSession(link, link.snapshot, computer.computerId);
              setRemoteSessionUser(profile.userId);
              queryClient.setQueryData(authKeys.currentUser(), {
                id: profile.userId,
                email: profile.email,
                name: profile.name,
                role: profile.role,
              });
              setScreen({ kind: "connected" });
            }
          }
        }
      }
      return link;
    },
    [queryClient],
  );

  /*
   * The first half of the boot: who this phone is, and which computers the account lists.
   *
   * `startRemote` also lists, but only after a computer has been chosen; the choice itself is a
   * screen, and a list that failed to read is not "no computer". This is the one place that tells
   * those two apart.
   */
  React.useEffect(() => {
    // The counter is the retry trigger: a new value must run the whole boot again.
    void attempt;
    let alive = true;
    void (async () => {
      setScreen({ kind: "connecting" });
      const who = await loadIdentity(indexedDbStore());
      const store = indexedDbTrustStore();
      identity.current = who;
      trust.current = store;
      const listed = await fetchComputers(fetch, who.deviceId);
      if (!alive) return;
      if (!Array.isArray(listed)) {
        const failure = listed as SignalingFailure;
        if (failure.kind === "signed-out") {
          window.location.assign("/sign");
          return;
        }
        if (failure.kind === "two-factor") {
          setScreen({
            kind: "error",
            reason:
              "This server still asks for two-step verification. Update it and try again.",
          });
          return;
        }
        setScreen({ kind: "error", reason: failure.message });
        return;
      }
      if (listed.length === 0) {
        setScreen({ kind: "choose", computers: [] });
        return;
      }
      if (listed.length === 1) {
        await connect(listed[0] as Computer, who, store);
        return;
      }
      setScreen({ kind: "choose", computers: listed });
    })();
    return () => {
      alive = false;
    };
  }, [attempt, connect]);

  /*
   * The computer's ten minutes, as a state rather than a label: the expiry screen must replace the
   * waiting one, because "ask again" is a different action from "keep waiting".
   */
  React.useEffect(() => {
    if (screen.kind !== "waiting" || !screen.expiresAt) return;
    const left = Math.max(0, screen.expiresAt - Date.now());
    const timer = window.setTimeout(
      () => setScreen({ kind: "expired" }),
      left + 250,
    );
    return () => window.clearTimeout(timer);
  }, [screen]);

  /*
   * The other half: the channel is proved, the shims are installed, and the app can now read the
   * computer's own answer to `/api/me`. Invalidating that query and re-running the router is what
   * turns the phone page into the app; if the computer still answers "guest", the connected screen
   * stays instead of looping.
   */
  React.useEffect(() => {
    if (screen.kind !== "connected" || reloaded.current) return;
    reloaded.current = true;
    void (async () => {
      if (!isRemoteComputerAsleep()) {
        await queryClient.invalidateQueries({
          queryKey: authKeys.currentUser(),
          refetchType: "all",
        });
      }
      await router.invalidate();
    })();
  }, [screen.kind, queryClient, router]);

  const cancel = React.useCallback(() => {
    clearRemoteSession();
    setCancelled(true);
  }, []);

  const again = React.useCallback(() => {
    clearRemoteSession();
    reloaded.current = false;
    setAttempt((value) => value + 1);
  }, []);

  const forget = React.useCallback(() => {
    const computer = chosen.current;
    const store = trust.current;
    if (!computer || !store) return;
    void clearRemoteOfflineData()
      .then(() => store.forget(computer.computerId))
      .then(() => again());
  }, [again]);

  /*
   * When the phone is waiting for a first computer to appear (#842), re-check silently whenever
   * the person returns to this tab so the phone unlocks as soon as the computer signs in.
   */
  const waitingForFirstComputer =
    screen.kind === "choose" && screen.computers.length === 0;
  React.useEffect(() => {
    if (!waitingForFirstComputer) return;
    const onVisibility = () => {
      if (document.hidden) return;
      const who = identity.current;
      const store = trust.current;
      if (!who || !store) return;
      void fetchComputers(fetch, who.deviceId).then((listed) => {
        if (!Array.isArray(listed) || listed.length === 0) return;
        if (listed.length === 1) {
          void connect(listed[0] as Computer, who, store);
          return;
        }
        setScreen({ kind: "choose", computers: listed });
      });
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [waitingForFirstComputer, connect]);

  if (cancelled) return <WaitingAccountPage email={email} />;

  if (waitingForFirstComputer) {
    return (
      <PhoneNoComputerOnboarding
        email={email}
        onCheckAgain={again}
        onSignOut={cancel}
      />
    );
  }

  return (
    <PhoneConnectionScreen
      screen={screen}
      onPick={(computer) => {
        const who = identity.current;
        const store = trust.current;
        if (who && store) void connect(computer, who, store);
      }}
      onCancel={cancel}
      onAskAgain={again}
      onForget={forget}
    />
  );
}
