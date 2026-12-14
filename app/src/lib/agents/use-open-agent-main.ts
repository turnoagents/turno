import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { type LinkProps, useNavigate } from "@tanstack/react-router";
import { type MouseEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AgentProfile } from "@/lib/agents/queries";
import {
  channelKeys,
  channelListQueryOptions,
  mainChannelQueryOptions,
} from "@/lib/channels/queries";
import { mainChannelOf } from "./main-channel";

/**
 * The one way to open the conversation a Bot lives in (CEO, 15/11, § CHAT-MAIN; #482).
 *
 * A Bot's face and name open its MAIN conversation, the one it lives in. When the roster already
 * holds it the link goes straight there. When it does not, the link still points at the new
 * conversation page — so a click with a modifier, or a new tab, can open it — and a plain click asks
 * the server for the main first, which also makes it. That is why the order matters: a plain click
 * never lands on "a new conversation" by accident, and never makes a second one on the next click.
 *
 * Extracted from the sidebar's BotRow so Home's "Your agents" follows exactly the same rule
 * (#482). The sidebar keeps its own row chrome; only the destination is shared.
 */
export function useOpenAgentMain(
  agent: AgentProfile,
  { onNavigate }: { onNavigate?: () => void } = {},
) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const channels = useInfiniteQuery(channelListQueryOptions());
  const main = mainChannelOf(channels.data, agent.id);
  const [opening, setOpening] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const openMain = async () => {
    if (opening) return;
    setOpening(true);
    setProblem(null);
    try {
      const channel = await queryClient.fetchQuery(
        mainChannelQueryOptions(agent.id),
      );
      // It may have been made just now: the roster learns it, so the next click needs no asking.
      void queryClient.invalidateQueries({ queryKey: channelKeys.list() });
      onNavigate?.();
      await navigate({
        to: "/channel/$channelId",
        params: { channelId: channel.id },
      });
    } catch (thrown) {
      setProblem(
        thrown instanceof Error
          ? thrown.message
          : t("Couldn't open this conversation."),
      );
    } finally {
      setOpening(false);
    }
  };

  // A conversation in the roster is a link like any other. Without one, the link remains a real
  // address (a new tab, a modifier click) and a plain click asks for the main instead.
  const linkProps: LinkProps = main
    ? { to: "/channel/$channelId", params: { channelId: main.id } }
    : { to: "/channel/new", search: { agent: agent.id } };

  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (main) {
      onNavigate?.();
      return;
    }
    // A modified click keeps the link's own behaviour: a new tab, a new window.
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    void openMain();
  };

  return { linkProps, onClick, opening, problem };
}
