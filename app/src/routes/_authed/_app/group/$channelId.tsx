import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import {
  type FaceState,
  STATE_LABELS,
} from "@/components/agents/turno-face-art";
import { BotPausedBanner } from "@/components/bot-profile/pause-banner";
import { ChannelAvatar } from "@/components/channels/avatar";
import { GroupChat } from "@/components/channels/group-chat";
import {
  GroupPeopleButton,
  GroupPeoplePanel,
} from "@/components/channels/group-people";
import { SpaceWorkPanel } from "@/components/channels/space-work";
import { SidebarToggle } from "@/components/layout/sidebar-toggle";
import { useMarkOpenChannelRead } from "@/lib/channels/mark-read";
import { channelQueryOptions } from "@/lib/channels/queries";

/** A conversation with several Bots. The channel is an ordinary channel with more than one Bot. */
export const Route = createFileRoute("/_authed/_app/group/$channelId")({
  validateSearch: z.object({ message: z.string().optional() }),
  component: RouteComponent,
});

function RouteComponent() {
  const { t } = useTranslation();
  const { channelId } = Route.useParams();
  const search = Route.useSearch();
  const channel = useQuery(channelQueryOptions(channelId));
  const [faceState, setFaceState] = useState<FaceState>("idle");
  useMarkOpenChannelRead(channelId);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div
        className="sticky top-0 flex min-h-12 flex-row items-center gap-1.5 border-b border-border px-3 py-2"
        data-slot="conversation-header"
      >
        <SidebarToggle />
        <ChannelAvatar
          participantIds={channel.data?.agentIds ?? []}
          size={22}
          state={faceState}
        />
        <span className="min-w-0 truncate text-sm tracking-tight">
          {channel.data?.name ?? "Group"}
        </span>
        {faceState === "idle" ? null : (
          <span className="sr-only">{t(STATE_LABELS[faceState])}</span>
        )}
        <GroupPeopleButton channelId={channelId} />
      </div>
      {(channel.data?.agentIds ?? []).map((agentId) => (
        <BotPausedBanner agentId={agentId} key={agentId} />
      ))}
      <div className="flex min-h-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {/* Remounted per channel so one group's transcript never flashes in another. */}
          <GroupChat
            channelId={channelId}
            focusMessageId={search.message}
            key={channelId}
            onFaceState={setFaceState}
          />
        </div>
        <GroupPeoplePanel channelId={channelId} />
        <SpaceWorkPanel channelId={channelId} />
      </div>
    </div>
  );
}
