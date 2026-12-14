import { useState } from "react";
import { useBotLook } from "@/components/agents/bot-look";
import { BotOrb } from "@/components/agents/bot-orb";
import { BotTurnoFace } from "@/components/agents/bot-turno-face";
import { useMacImage } from "@/lib/remote/use-mac-image";

/**
 * THE ONE FACE OF AN AGENT (#565): the picture the person chose in "Change appearance" when it
 * exists, and otherwise the Turno face drawn from the agent's own seed — the face chosen there, or
 * the one the seed generates. Every screen draws an agent through this component, so a photo and a
 * face are the same everywhere.
 *
 * `skin` is for the places whose drawing the skin owns: an agent in the orb skin is drawn as its
 * orb where an orb is what the skin draws, and no photo means the orb. A photo wins over the skin.
 * Without it the Turno face is drawn, as the lists, the calendar and the profile do.
 *
 * THE PICTURE CAN BE MISSING WITHOUT LEAVING A HOLE. It may be a URL on the computer, read through
 * the channel in remote mode (`useMacImage`), and it may fail to load. Both fall back to the seed's
 * face, never to the generated furry face and never to a blank circle.
 *
 * Decorative: the agent's name is always written beside it.
 */
export function AgentFace({
  imageUrl,
  name,
  seed,
  size,
  skin = false,
  state,
}: {
  imageUrl?: string | null | undefined;
  name: string;
  seed: string;
  size: number;
  /** Let the active skin draw a Bot with no photo as its orb. Off: the Turno face. */
  skin?: boolean;
  state?: "idle" | "working" | "waiting" | "done" | "error";
}) {
  const look = useBotLook();
  const remote = useMacImage(imageUrl);
  /* The URL that failed, not a flag: a new picture is a new URL and gets its own chance. */
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);
  const shown = remote ?? imageUrl;
  if (shown && remote !== null && shown !== brokenUrl)
    return (
      <span
        aria-hidden="true"
        className="inline-flex shrink-0 overflow-hidden rounded-full"
        style={{ height: size, width: size }}
      >
        <img
          alt=""
          aria-hidden="true"
          decoding="async"
          draggable={false}
          height={size}
          onError={() => setBrokenUrl(shown)}
          src={shown}
          style={{ flexShrink: 0, objectFit: "cover" }}
          width={size}
        />
      </span>
    );
  if (skin && look === "orb")
    return (
      <span
        aria-hidden="true"
        className="inline-flex shrink-0"
        style={{ height: size, width: size }}
      >
        <BotOrb name={name} seed={seed} size={size} state={state} />
      </span>
    );
  return (
    <BotTurnoFace
      decorative
      name={name}
      seed={seed}
      size={size}
      {...(state ? { state } : {})}
    />
  );
}
