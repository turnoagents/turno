import { useRef, useState } from "react";
import { cn } from "@/lib/utils";

/** Idle breaths (2 s each) between one greeting and the next. */
const BREATHS = 3;
/**
 * Where the greeting is picked up again, in seconds. The clip opens with the arm already up, so from
 * rest it resumes at the crouch before the hop: arms down, the same pose the idle clip ends in.
 */
const HOP_AT = 1.92;

/**
 * Turno greeting the person (approved art, "grade A"): he waves and hops, rests for a few breaths,
 * then hops again. Both clips stay mounted, one over the other, so changing between them never
 * shows an empty frame. Someone who asks for less motion gets the still picture.
 */
export function TurnoWave({
  label,
  reduced,
  className,
}: {
  label: string;
  reduced: boolean;
  className?: string;
}) {
  const greeting = useRef<HTMLVideoElement>(null);
  const idle = useRef<HTMLVideoElement>(null);
  const breaths = useRef(0);
  const [resting, setResting] = useState(false);

  if (reduced)
    return (
      <img
        alt={label}
        className={cn("object-contain", className)}
        src="/onboarding/turno-acenando-parado.png"
      />
    );

  const play = (video: HTMLVideoElement | null, from: number) => {
    if (!video) return;
    video.currentTime = from;
    // A browser that refuses to play leaves the poster on screen; there is nothing to report.
    void video.play()?.catch(() => undefined);
  };
  const rest = () => {
    breaths.current = 0;
    play(idle.current, 0);
    setResting(true);
  };
  const breathe = () => {
    breaths.current += 1;
    if (breaths.current < BREATHS) {
      play(idle.current, 0);
      return;
    }
    play(greeting.current, HOP_AT);
    setResting(false);
  };

  return (
    <div aria-label={label} className={cn("relative", className)} role="img">
      <video
        autoPlay
        className={cn(
          "absolute inset-0 size-full object-contain",
          resting && "opacity-0",
        )}
        muted
        onEnded={rest}
        playsInline
        poster="/onboarding/turno-acenando-entrada.png"
        preload="auto"
        ref={greeting}
      >
        <Sources name="turno-acenando-entrada" />
      </video>
      <video
        className={cn(
          "absolute inset-0 size-full object-contain",
          !resting && "opacity-0",
        )}
        muted
        onEnded={breathe}
        playsInline
        preload="auto"
        ref={idle}
      >
        <Sources name="turno-acenando-parado" />
      </video>
    </div>
  );
}

/** HEVC with alpha first: Safari would take the WebM and paint its transparent background black. */
function Sources({ name }: { name: string }) {
  return (
    <>
      <source src={`/onboarding/${name}.mov`} type='video/mp4; codecs="hvc1"' />
      <source src={`/onboarding/${name}.webm`} type="video/webm" />
    </>
  );
}
