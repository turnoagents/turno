import { createFileRoute, redirect } from "@tanstack/react-router";
import { BrowserPage } from "@/components/browser/browser-page";
import { deploymentOffersIntelligence } from "@/lib/deployment/queries";

/**
 * The person's own browser, with the OpenBot Recorder in it.
 *
 * `_authed/_app`, beside Bots, Capabilities and Connections: it is somebody's own, like those, and a browser shown in
 * the page needs the app's full-height pane. Reached from the sidebar's Teach a Bot link, which shows only where OpenBot
 * can run a browser for the person.
 */
export const Route = createFileRoute("/_authed/_app/browser")({
  beforeLoad: async ({ context }) => {
    if (!(await deploymentOffersIntelligence(context.queryClient)))
      throw redirect({ to: "/", replace: true });
  },
  component: BrowserPage,
});
