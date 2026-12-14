import {
  IconPencil,
  IconPin,
  IconPinnedOff,
  IconTrash,
} from "@tabler/icons-react";
import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { setChannelPinnedMutationOptions } from "@/lib/channels/mutations";
import { channelListQueryOptions } from "@/lib/channels/queries";
import { DeleteConversationDialog } from "./delete-conversation-dialog";
import { RenameConversationDialog } from "./rename-conversation-dialog";

/**
 * Pin and Delete for the conversation that is open, as items of the bar's More menu.
 *
 * They used to sit at the foot of the Bot's panel, which made a panel about the Bot offer two
 * actions about the conversation. They are the same two actions as the sidebar row's right-click
 * menu, which nobody finds without being told it is there. Navigation is the caller's: `leave` takes
 * the person off the conversation before it is deleted from under them.
 *
 * Whether it is pinned comes from the sidebar's list, which is already loaded, because the
 * conversation's own read does not carry the member's pin. The list's first page always holds every
 * pinned conversation, so a conversation missing from the pages loaded so far is not pinned.
 *
 * Two parts, because a dialog cannot live inside a menu that closes when an item is chosen: `items`
 * go inside the menu, `dialog` beside it.
 */
export function useConversationMenu({
  channelId,
  leave,
  name,
  title,
}: {
  channelId: string;
  leave: () => Promise<unknown>;
  name: string;
  /** What the conversation is called (`conversationTitle`): the delete question names it. */
  title: string;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const pinned = useInfiniteQuery({
    ...channelListQueryOptions(),
    select: (data) =>
      data.pages.some((page) =>
        page.channels.some(
          (channel) => channel.id === channelId && channel.pinned,
        ),
      ),
  }).data;
  const setPinned = useMutation(setChannelPinnedMutationOptions(queryClient));
  const [confirming, setConfirming] = useState(false);
  const [renaming, setRenaming] = useState(false);

  const items = (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem onClick={() => setRenaming(true)}>
        <IconPencil />
        {t("Rename conversation")}
      </DropdownMenuItem>
      <DropdownMenuItem
        disabled={pinned === undefined || setPinned.isPending}
        onClick={() => setPinned.mutate({ channelId, pinned: !pinned })}
      >
        {pinned ? <IconPinnedOff /> : <IconPin />}
        {pinned ? t("Unpin conversation") : t("Pin conversation")}
      </DropdownMenuItem>
      <DropdownMenuItem
        onClick={() => setConfirming(true)}
        variant="destructive"
      >
        <IconTrash />
        {t("Delete conversation…")}
      </DropdownMenuItem>
    </>
  );

  const dialog = (
    <>
      <RenameConversationDialog
        channelId={channelId}
        title={name}
        onOpenChange={setRenaming}
        open={renaming}
      />
      <DeleteConversationDialog
        channelId={channelId}
        leave={leave}
        onOpenChange={setConfirming}
        open={confirming}
        title={title}
      />
    </>
  );

  return { items, dialog, pinError: setPinned.error?.message };
}
