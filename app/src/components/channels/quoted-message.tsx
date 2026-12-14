// Adapted from CopilotKit/OpenBot, PR #3757 (MIT).
// See THIRD_PARTY_NOTICES.md and LICENSE-MIT-COPILOTKIT.
import { useId } from "react";
import {
  Message,
  MessageContent,
  MessageHeader,
} from "@/components/ui/message";
import {
  BotMarkdown,
  markdownComponents,
  markdownPlugins,
  REPLY_CODE_CONTROLS,
  replyRemarkPlugins,
} from "@/lib/markdown";
import { cn } from "@/lib/utils";

/**
 * A quoted message from an earlier conversation (learning evidence, voice transcript).
 *
 * Uses the same `Message` primitives and `BotMarkdown` renderer as the live chat so
 * assistant messages render tables, lists, headings and emphasis instead of raw
 * markdown characters, while user/tool lines stay literal wrapped text.
 */
export function QuotedMessage({
  speaker,
  children,
  markdown = false,
  className,
}: {
  speaker: string;
  children: string;
  /** Render assistant replies through BotMarkdown; keep user/tool turns as plain text. */
  markdown?: boolean;
  className?: string;
}) {
  const speakerId = useId();
  return (
    <Message
      aria-labelledby={speakerId}
      className={cn("min-w-0", className)}
      role="group"
    >
      <MessageContent className="min-w-0 gap-1">
        <MessageHeader className="px-0" id={speakerId}>
          {speaker}
        </MessageHeader>
        {markdown ? (
          <div className="min-w-0 overflow-x-auto text-sm leading-relaxed">
            <BotMarkdown
              components={markdownComponents}
              controls={REPLY_CODE_CONTROLS}
              plugins={markdownPlugins}
              remarkPlugins={replyRemarkPlugins}
            >
              {children}
            </BotMarkdown>
          </div>
        ) : (
          <p className="whitespace-pre-wrap text-pretty text-sm leading-relaxed [overflow-wrap:anywhere]">
            {children}
          </p>
        )}
      </MessageContent>
    </Message>
  );
}
