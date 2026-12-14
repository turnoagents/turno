import {
  createFileRoute,
  ErrorComponent,
  Outlet,
  redirect,
  useRouter,
} from "@tanstack/react-router";
import * as React from "react";
import { BotFaceDefs } from "../components/agents/bot-face";
import { SignedOutWatch } from "../components/auth/signed-out-watch";
import {
  isPhoneBrowser,
  WaitingAccountPage,
} from "../components/auth/waiting-account-page";
import { DesktopReconnectBanner } from "../components/desktop/desktop-reconnect-banner";
import { OpenFromApp } from "../components/desktop/open-from-app";
import { TeamFeaturesDialog } from "../components/edition/team-features-dialog";
import { RemoteLinkStatus } from "../components/remote/link-pill";
import { PhoneAccessPage } from "../components/remote/phone-access-page";
import {
  connectedThroughDesktop,
  signOutThroughDesktop,
} from "../lib/auth/mutations";
import {
  currentUserQueryOptions,
  isGuest,
  needsOnboarding,
  refusedForNotBeingItsApp,
} from "../lib/auth/queries";
import { CopilotProvider } from "../lib/copilot/provider";
import { useMemberHostAccess } from "../lib/desktop/member-host-access";
import { AppHotkeys } from "../lib/hotkeys/app-hotkeys";

export const Route = createFileRoute("/_authed")({
  beforeLoad: async ({ context, location }) => {
    const user = await context.queryClient.ensureQueryData(
      currentUserQueryOptions(),
    );
    if (!user) {
      /*
       * Inside a Turno Desktop connected to a Turno that runs somewhere else, the desktop app holds
       * the sign-in and this page has none to renew: the web sign-in screen would sign in a window
       * that cannot keep it. The desktop app ends what is left of the sign-in and shows its own
       * setup, where the person signs in again. If it cannot, the sign-in screen is still there.
       */
      if (await connectedThroughDesktop(context.queryClient)) {
        await signOutThroughDesktop().catch(() => undefined);
      }
      throw redirect({ to: "/sign" });
    }
    /*
     * A GUEST STOPS HERE (#448). Signed in, no role: the work happens in Turno on their own
     * computer, and there is nothing in this app for them. The component below draws the one page
     * instead of the shell — no redirect, because there is no other address to go to and this one
     * already says everything.
     */
    if (isGuest(user)) return;
    /*
     * Somebody who has not finished onboarding goes there and nowhere else. Here rather than in
     * `_app`, so admin and settings are behind the same gate; checked against the destination so
     * the onboarding route itself stays reachable.
     */
    if (needsOnboarding(user) && location.pathname !== "/onboarding") {
      throw redirect({ to: "/onboarding" });
    }
  },
  /*
   * The guest's page, chosen from the query's own data: no store, no second request, and no state
   * that could disagree with the answer that got us here.
   *
   * NOT MOUNTED WITH THE PROVIDERS. `CopilotProvider` opens a runtime for the Bot on screen, which
   * this account has none of; `AppHotkeys` and the Business dialog are the app's furniture. The page
   * is the whole screen.
   */
  /*
   * A browser at a single-user Turno is refused on its first question, who is signed in: the
   * installation only answers its app. It is told to open the app; every other failure keeps the
   * router's own error screen (#425).
   */
  errorComponent: (props) =>
    refusedForNotBeingItsApp(props.error) ? (
      <OpenFromApp />
    ) : (
      <ErrorComponent {...props} />
    ),
  component: AuthedComponent,
});

function AuthedComponent() {
  const memberHostAccess = useMemberHostAccess();
  const router = useRouter();
  const queryClient = Route.useRouteContext({
    select: (context) => context.queryClient,
  });
  const user = Route.useRouteContext({
    select: (context) =>
      context.queryClient.getQueryData(currentUserQueryOptions().queryKey),
  });
  const reopenRemoteAccess = React.useCallback(async () => {
    await queryClient.invalidateQueries({
      queryKey: currentUserQueryOptions().queryKey,
      refetchType: "all",
    });
    await router.invalidate();
  }, [queryClient, router]);
  /*
   * A GUEST ON A PHONE CONNECTS TO THE COMPUTER (#302, brief 2). The same account that has no
   * workspace on the web owns the computer, and this is the page that proves it: the phone lists
   * the account's computers, waits for the computer's approval, and once authenticated the shims
   * make the app's own requests reach the computer. A desktop browser and a narrow window keep
   * `WaitingAccountPage` (#488): they have a download to follow, and a phone does not.
   */
  if (user && isGuest(user))
    return isPhoneBrowser() ? (
      <PhoneAccessPage email={user.email} />
    ) : (
      <WaitingAccountPage email={user.email} />
    );
  return (
    <CopilotProvider>
      {memberHostAccess.error ? (
        <p
          className="border-destructive/40 border-b bg-destructive/10 px-4 py-2 text-destructive text-sm"
          role="alert"
        >
          {memberHostAccess.error}
        </p>
      ) : null}
      {/* The gradients and filters every Bot face refers to, defined once for the whole document. */}
      <BotFaceDefs />
      <AppHotkeys />
      {/* Nobody signed in any more, found out by a socket or a read refused: the gate again, so the tab signs in. */}
      <SignedOutWatch />
      <DesktopReconnectBanner />
      <RemoteLinkStatus onReopen={reopenRemoteAccess} />
      <Outlet />
      {/* The Business dialog, mounted once for every signed-in page; the home invite opens it. */}
      <TeamFeaturesDialog />
    </CopilotProvider>
  );
}
