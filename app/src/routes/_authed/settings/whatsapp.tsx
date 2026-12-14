import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * Personal WhatsApp moved out of Settings: it is Conexões › Mensagens › Você now. The old address
 * stays as a redirect because it was in the sidebar and in links people sent each other.
 */
export const Route = createFileRoute("/_authed/settings/whatsapp")({
  beforeLoad: () => {
    throw redirect({
      to: "/connections",
      search: { tab: "messages" },
      replace: true,
    });
  },
});
