import { createElement, type ReactNode, useState } from "react";
import {
  COLOR_IDS,
  COLORS,
  EYE_SHADOW,
  EYE_SHADOW_ID,
  EYES,
  type FilterPart,
  FUR_FILTER,
  FUR_FILTER_ID,
  SHAPES,
  type SvgPart,
} from "./bot-face-art";
import { faceParts, feltFaceUrl } from "./bot-face-seed";

const gradientId = (color: string) => `bot-face-grad-${color}`;
const part = (p: SvgPart, key: string | number) =>
  createElement(p.tag, { key, ...p.props });
const filterNode = (p: FilterPart, key: number): ReactNode =>
  createElement(p.tag, { key, ...p.props }, p.children?.map(filterNode));

/**
 * The `<defs>` the faces refer to. The eight color gradients and the two filters. Mount ONCE, near the root of the authenticated
 * layout (`routes/_authed.tsx`), before any face. Hidden and out of the layout; `aria-hidden`.
 */
export function BotFaceDefs() {
  return (
    <svg
      aria-hidden
      width="0"
      height="0"
      style={{ position: "absolute" }}
      focusable="false"
    >
      <defs>
        {COLOR_IDS.map((id) => (
          <radialGradient
            cx="35%"
            cy="28%"
            id={gradientId(id)}
            key={id}
            r="80%"
          >
            <stop offset="0" stopColor={COLORS[id][0]} />
            <stop offset="0.55" stopColor={COLORS[id][1]} />
            <stop offset="1" stopColor={COLORS[id][2]} />
          </radialGradient>
        ))}
        <filter id={FUR_FILTER_ID} {...FUR_FILTER.props}>
          {FUR_FILTER.parts.map(filterNode)}
        </filter>
        <filter id={EYE_SHADOW_ID} x="-20%" y="-20%" width="140%" height="140%">
          {filterNode(EYE_SHADOW, 0)}
        </filter>
      </defs>
    </svg>
  );
}

/**
 * A Bot's face. Decorative (`aria-hidden`): the Bot's name is always written beside it.
 *
 * `imageUrl` is the slot for a ready-made picture (PNG, WebP or SVG) that replaces the drawing.
 * Absent, empty, or failing to load, the generated face is drawn, so a broken link never leaves a
 * hole. No upload exists yet: whoever fills the field (an admin screen, later) decides how.
 */
export function BotFace({
  seed,
  size = 40,
  imageUrl,
  className,
}: {
  seed: string;
  size?: number;
  imageUrl?: string | null;
  className?: string;
}) {
  const [broken, setBroken] = useState(false);
  const felt = feltFaceUrl(seed, size);
  if (felt && !imageUrl) {
    return (
      <img
        alt=""
        aria-hidden
        className={className}
        decoding="async"
        draggable={false}
        height={size}
        src={felt}
        style={{ objectFit: "contain", flexShrink: 0 }}
        width={size}
      />
    );
  }

  if (imageUrl && !broken) {
    return (
      <img
        alt=""
        aria-hidden
        className={className}
        decoding="async"
        draggable={false}
        height={size}
        onError={() => setBroken(true)}
        src={imageUrl}
        // Cover, so a picture that is not square (a link somebody set, not an upload, which is
        // cropped square) fills the circle instead of sitting letterboxed in it.
        style={{ objectFit: "cover", flexShrink: 0 }}
        width={size}
      />
    );
  }

  const { shape, color, eyes } = faceParts(seed);
  const s = SHAPES[shape];
  return (
    <svg
      aria-hidden
      className={className}
      focusable="false"
      height={size}
      style={{ flexShrink: 0 }}
      viewBox="0 0 64 64"
      width={size}
    >
      <g
        filter={`url(#${FUR_FILTER_ID})`}
        fill={`url(#${gradientId(color)})`}
        stroke={`url(#${gradientId(color)})`}
        strokeLinejoin="round"
        strokeWidth={s.strokeWidth}
      >
        {part(s, "shape")}
      </g>
      <g filter={`url(#${EYE_SHADOW_ID})`}>
        {EYES[eyes].map((g) => (
          <g
            fill={g.fill}
            key={`${g.fill}-${g.opacity ?? "solid"}`}
            opacity={g.opacity}
          >
            {g.parts.map(part)}
          </g>
        ))}
      </g>
    </svg>
  );
}
