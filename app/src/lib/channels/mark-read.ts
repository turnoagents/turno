import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect } from "react";
import { hasUnseenActivity } from "@/components/app-sidebar/app-sidebar";
import { markChannelReadMutationOptions } from "./mutations";
import { channelListQueryOptions } from "./queries";

/**
 * Opening a conversation marks it read; a Bot replying while it is open marks it read again. Used by
 * every screen that shows one conversation, one Bot or several.
 *
 * Read off the roster the sidebar renders, since the socket keeps its lastMessageAt live: it is the
 * one honest source for "has something new been said". Keyed on primitives, deliberately: the
 * optimistic patch changes the row OBJECT without changing these values, so an object dependency
 * would re-fire on its own write — and with lastMessageAt ahead of this browser's clock, loop.
 */
export function useMarkOpenChannelRead(
  channelId: string,
  options: {
    /**
     * Whether a person asked for this conversation to be unread and nothing has been said since
     * (#474 review).
     *
     * A STATE, NOT A DEADLINE. The first version took the instant of the request and compared the
     * clock to it — always in the past by the time this runs, so it held nothing back on its own —
     * and a four-second window in this file was doing the work instead. The honest question is the
     * one `useUnreadAsked` answers: asked, and the conversation's last message is still the one it
     * was asked about. It stops being true the moment a message arrives, and marking resumes.
     */
    standAside?: boolean;
  } = {},
) {
  const queryClient = useQueryClient();
  const markRead = useMutation(markChannelReadMutationOptions(queryClient));
  const roster = useInfiniteQuery(channelListQueryOptions());
  const summary = roster.data?.find((row) => row.id === channelId);
  const unseen = summary !== undefined && hasUnseenActivity(summary);
  const standAside = options.standAside ?? false;
  const markReadMutate = markRead.mutate;
  useEffect(() => {
    if (!unseen) return;
    // Read at the moment the effect runs, not only at render: the request lands in the same tick as
    // the render that follows it, and a render's copy can be a frame behind — which is exactly the
    // frame in which this would undo it.
    if (standAside) return;
    markReadMutate(channelId);
  }, [channelId, unseen, markReadMutate, standAside]);
}
