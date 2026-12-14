import { AgentFace } from "@/components/agents/agent-face";
import { BotFace } from "@/components/agents/bot-face";
import { useMacImage } from "@/lib/remote/use-mac-image";

/**
 * A face for a participant that is NOT an agent — a person or a computer in a conversation — or,
 * through `abstract`, the generic drawing for one. An agent never comes here: it goes through
 * `AgentFace`, so its photo and its own Turno face are the same on every screen (#565).
 *
 * Kept under its old name because a dozen screens call it for agents; without `abstract` it is
 * `AgentFace` with the same props. Pass `abstract` for the participants that must not wear an
 * agent's mascot.
 */
export function AbstractAvatar({
  abstract = false,
  imageUrl,
  name,
  seed,
  size = 40,
  state,
}: {
  abstract?: boolean;
  name: string;
  seed: string;
  size?: number;
  /** A ready-made picture for this Bot or person, which replaces the generated face. */
  imageUrl?: string | null;
  /** The Turno face shows it: working, waiting, done or failed. */
  state?: "idle" | "working" | "waiting" | "done" | "error";
}) {
  if (!abstract)
    return (
      <AgentFace
        imageUrl={imageUrl}
        name={name}
        seed={seed}
        size={size}
        skin
        {...(state ? { state } : {})}
      />
    );
  return (
    <span
      aria-hidden="true"
      className="inline-flex shrink-0"
      style={{ height: size, width: size }}
    >
      <AbstractFace imageUrl={imageUrl} seed={seed} size={size} />
    </span>
  );
}

/** The generic, non-agent drawing: a picture when there is one, its own abstract face otherwise. */
function AbstractFace({
  imageUrl,
  seed,
  size,
}: {
  imageUrl?: string | null;
  seed: string;
  size: number;
}) {
  const remoteImage = useMacImage(imageUrl);
  const shown = remoteImage ?? imageUrl;
  if (shown && remoteImage !== null) {
    return <BotFace imageUrl={shown} seed={seed} size={size} />;
  }
  return <BotFace seed={seed} size={size} />;
}
