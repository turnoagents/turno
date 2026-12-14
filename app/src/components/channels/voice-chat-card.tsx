import { IconChevronDown, IconLoader2 } from "@tabler/icons-react";
import { QuotedMessage } from "@/components/channels/quoted-message";
import { IconWaveform } from "@/components/icons/waveform";
import { Button } from "@/components/ui/button";
import i18n from "@/i18n";
import {
  saveVoiceSession,
  type VoiceChatEntry,
  voiceSessionInput,
} from "@/lib/voice/archive";

export function VoiceChatCard({ call }: { call: VoiceChatEntry }) {
  const saving = call.saveState === "saving";
  const unsaved = call.saveState === "unsaved";
  const duration = `${Math.floor(call.durationSeconds / 60)
    .toString()
    .padStart(
      2,
      "0",
    )}:${(call.durationSeconds % 60).toString().padStart(2, "0")}`;
  return (
    <div className="rounded-xl bg-muted/60 px-3 py-2 text-sm">
      <details className="group">
        <summary className="flex cursor-pointer list-none items-center gap-2 rounded-sm text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          <IconWaveform className="size-3.5" />
          <span className="flex-1 font-medium">{i18n.t("Voice chat")}</span>
          {saving && (
            <IconLoader2
              aria-label={i18n.t("Saving voice chat")}
              className="size-3 motion-safe:animate-spin"
            />
          )}
          <span className="tabular-nums text-muted-foreground">{duration}</span>
          <IconChevronDown className="size-3.5 text-muted-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none" />
        </summary>
        <div className="mt-3 max-h-72 min-w-0 space-y-3 overflow-y-auto border-t border-border pt-3">
          {call.transcript.map((entry) => (
            <QuotedMessage
              key={entry.id}
              markdown={entry.role !== "user"}
              speaker={entry.role === "user" ? i18n.t("You") : i18n.t("Agent")}
            >
              {entry.text}
            </QuotedMessage>
          ))}
        </div>
      </details>
      <p className="mt-1 text-sm leading-snug" aria-live="polite">
        {call.summary ??
          (saving
            ? i18n.t("Saving your conversation and preparing a summary…")
            : unsaved
              ? i18n.t("Couldn’t confirm this voice chat was saved.")
              : i18n.t("Transcript saved. A summary couldn’t be generated."))}
      </p>
      {(unsaved || (!saving && call.summaryStatus === "failed")) && (
        <div className="mt-2 flex items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">
            {call.saveError ?? i18n.t("You can still expand the transcript.")}
          </span>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => saveVoiceSession(voiceSessionInput(call))}
          >
            {unsaved ? i18n.t("Retry save") : i18n.t("Retry summary")}
          </Button>
        </div>
      )}
    </div>
  );
}
