import { IconPinFilled } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { ChannelAvatar } from "@/components/channels/avatar";
import type { MessageListEmphasis } from "@/lib/settings/message-list";

/** Shared by live conversations and the appearance preference previews. */
export function ChannelItemContent({
  participantIds,
  name,
  title,
  displayedTitle = title,
  lastMessageAt,
  emphasis,
  busy = false,
  unread = false,
  pinned = false,
  revealing = false,
}: {
  participantIds: string[];
  name: string;
  title: string;
  displayedTitle?: string;
  lastMessageAt?: string;
  emphasis: MessageListEmphasis;
  busy?: boolean;
  unread?: boolean;
  pinned?: boolean;
  revealing?: boolean;
}) {
  const { t } = useTranslation();
  const primaryText = `text-sm leading-5 tracking-[-1%] ${unread ? "font-semibold" : "font-medium"}`;
  const secondaryText = "text-[12px] leading-4 text-muted-foreground";

  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <div className="shrink-0">
        <ChannelAvatar
          participantIds={participantIds}
          size={28}
          typing={busy}
        />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          {/*
           * Two lines, not one: the Bots people create start with the same word ("Assistente de
           * …"), so cutting the end left two rows that read the same (BETA-UX-2 #11). The full
           * name is also the tooltip, for a name longer than two lines.
           */}
          <span
            className={`min-w-0 flex-1 line-clamp-2 break-words ${emphasis === "agent" ? primaryText : secondaryText}`}
            title={name}
          >
            {name}
          </span>
          {/*
           * While a Bot works on it, the row says so where its time goes, in the one colour that means a Bot is acting
           * right now: said as well as shown by the orb, and the time is news only once the work is done.
           */}
          {busy ? (
            <span className="shrink-0 whitespace-nowrap font-medium text-[12px] text-indigo-600 leading-4 dark:text-indigo-300">
              {t("Working")}
            </span>
          ) : (
            /*
             * The row's own time, in the same muted colour as the preview above it (#133). It was
             * `text-muted-foreground/70`, which measured 2.8:1 on the light theme — below the 4.5:1
             * a 12px line needs — and 3.99:1 on the dark one. The solid token is 5.6:1 on light and
             * reads as the same quiet line; the slash was decoration, not a hierarchy.
             */
            <span className="shrink-0 whitespace-nowrap text-[12px] leading-4 text-muted-foreground">
              {lastMessageAt}
            </span>
          )}
          {unread ? (
            <span className="size-2 shrink-0 rounded-full bg-primary" />
          ) : null}
          {pinned ? (
            /*
             * The pin is an icon, so the contrast rule does not measure it and the `/70` was only
             * ever a shade. Left as it was: it is a mark, not text, and changing it would be a
             * visual change #133 did not ask for.
             */
            <IconPinFilled className="size-3 shrink-0 text-muted-foreground/70" />
          ) : null}
        </div>
        <div
          className={`mt-px truncate ${emphasis === "thread" ? primaryText : secondaryText}`}
          title={title}
        >
          {displayedTitle}
          {revealing ? (
            <span className="ml-0.5 inline-block h-3 w-px translate-y-px bg-foreground/70 align-middle" />
          ) : null}
        </div>
      </div>
    </div>
  );
}
