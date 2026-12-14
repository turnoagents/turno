import { createFileRoute, Outlet } from "@tanstack/react-router";
import { ConversationHeaderSlotProvider } from "@/components/channels/conversation-header-slot";
import { AppFrame } from "@/components/frame/app-frame";
import { PhoneTabBar } from "@/components/layout/phone-tab-bar";

export const Route = createFileRoute("/_authed/_app")({
  component: RouteComponent,
});

function RouteComponent() {
  /*
   * Around the frame and the page both: a conversation's model menu goes to the right end of the
   * top bar on screen, which is the page's own header or, in the frame, the frame's.
   * See `conversation-header-slot.tsx`.
   */
  return (
    <ConversationHeaderSlotProvider>
      <AppFrame>
        <Outlet />
      </AppFrame>
      {/*
       * The bar is drawn by the route, not by the frame: on a phone inside the installed web app
       * the sidebar is a drawer, and this is the one place the destinations are a tap away. It draws
       * nothing anywhere else.
       */}
      <PhoneTabBar />
    </ConversationHeaderSlotProvider>
  );
}
