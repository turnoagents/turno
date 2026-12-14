/*
 * Original artwork for the Bot faces. Drawn for this product; no third-party image or font is used.
 * Everything is data, so the same file feeds the React component and the specification page.
 * Viewbox 64 x 64. Order of SHAPES, COLORS and EYES is part of the contract (see bot-face-seed.ts).
 */
export type SvgPart = {
  tag: "path" | "rect" | "ellipse" | "circle";
  props: Record<string, string | number>;
};

export const SHAPE_IDS = [
  "cloud",
  "hexagon",
  "pentagon",
  "squircle",
  "blob",
  "triangle",
  "octagon",
  "bean",
] as const;
export type ShapeId = (typeof SHAPE_IDS)[number];

/** `strokeWidth` is the rounded outline that softens the corners of the straight-sided shapes. */
export const SHAPES: Record<ShapeId, SvgPart & { strokeWidth: number }> = {
  cloud: {
    tag: "path",
    strokeWidth: 2,
    props: {
      d: "M20 50c-7 0-12-5-12-11 0-4 2-7 5-9-1-8 5-14 13-14 3 0 6 1 8 3 2-2 5-3 8-3 8 0 14 6 13 14 3 2 5 5 5 9 0 6-5 11-12 11z",
    },
  },
  hexagon: {
    tag: "path",
    strokeWidth: 5,
    props: { d: "M32 6l22 12.5v27L32 58 10 45.5v-27z" },
  },
  pentagon: {
    tag: "path",
    strokeWidth: 5,
    props: { d: "M32 6l25 18-9.5 29.5h-31L7 24z" },
  },
  squircle: {
    tag: "rect",
    strokeWidth: 2,
    props: { x: 8, y: 9, width: 48, height: 46, rx: 17 },
  },
  blob: {
    tag: "path",
    strokeWidth: 2,
    props: {
      d: "M32 7c14 0 25 9 25 23 0 14-9 27-25 27S7 44 7 30C7 16 18 7 32 7z",
    },
  },
  triangle: {
    tag: "path",
    strokeWidth: 5,
    props: { d: "M32 8l25 41c1 3-1 7-5 7H12c-4 0-6-4-5-7z" },
  },
  octagon: {
    tag: "path",
    strokeWidth: 5,
    props: { d: "M22 7h20l15 15v20L42 57H22L7 42V22z" },
  },
  bean: {
    tag: "path",
    strokeWidth: 2,
    props: {
      d: "M20 10c9-5 24-5 32 4 7 8 5 22-3 30-6 6-13 12-23 12C14 56 7 47 8 36c1-9 3-20 12-26z",
    },
  },
};

/** Gradient stops: [highlight, base, shade]. Same eight colors in light and dark. */
export const COLOR_IDS = [
  "mint",
  "coral",
  "pink",
  "blue",
  "amber",
  "violet",
  "teal",
  "orange",
] as const;
export type ColorId = (typeof COLOR_IDS)[number];
export const COLORS: Record<ColorId, readonly [string, string, string]> = {
  mint: ["#b7f0cf", "#7fd6a3", "#43a06f"],
  coral: ["#ffab9d", "#ec6f5d", "#b23f31"],
  pink: ["#f7a9e8", "#df6cc6", "#a53e90"],
  blue: ["#aad4ff", "#6fb0ee", "#3c78bb"],
  amber: ["#ffdc8c", "#f2b84b", "#bd8419"],
  violet: ["#c9c0ff", "#9a8cf0", "#6558bf"],
  teal: ["#9ae9e3", "#4fc7c0", "#278e88"],
  orange: ["#ffbd9a", "#f08a5a", "#b9582c"],
};

export type EyeGroup = { fill: string; opacity?: number; parts: SvgPart[] };
export const EYES: readonly (readonly EyeGroup[])[] = [
  // round, with pupils
  [
    {
      fill: "#fff8ea",
      parts: [
        { tag: "ellipse", props: { cx: 25, cy: 33, rx: 4, ry: 4.6 } },
        { tag: "ellipse", props: { cx: 39, cy: 33, rx: 4, ry: 4.6 } },
      ],
    },
    {
      fill: "#5b4a3a",
      opacity: 0.85,
      parts: [
        { tag: "circle", props: { cx: 25.4, cy: 33.6, r: 1.5 } },
        { tag: "circle", props: { cx: 39.4, cy: 33.6, r: 1.5 } },
      ],
    },
  ],
  // sleepy dashes, slightly tilted
  [
    {
      fill: "#fff8ea",
      parts: [
        {
          tag: "rect",
          props: {
            x: 21,
            y: 31.5,
            width: 9,
            height: 4.2,
            rx: 2.1,
            transform: "rotate(-6 25 33)",
          },
        },
        {
          tag: "rect",
          props: {
            x: 34,
            y: 31.5,
            width: 9,
            height: 4.2,
            rx: 2.1,
            transform: "rotate(6 39 33)",
          },
        },
      ],
    },
  ],
  // upright pills
  [
    {
      fill: "#fff8ea",
      parts: [
        { tag: "rect", props: { x: 22, y: 30, width: 5, height: 8, rx: 2.5 } },
        { tag: "rect", props: { x: 37, y: 30, width: 5, height: 8, rx: 2.5 } },
      ],
    },
  ],
];

export type FilterPart = {
  tag: string;
  props: Record<string, string | number>;
  children?: FilterPart[];
};

/**
 * The fur: a rough edge (noise displacing the outline), a light and a dark speckle laid over the
 * fill, and a soft shadow. One SVG filter, defined once per document and referenced by id.
 */
export const FUR_FILTER_ID = "bot-face-fur";
export const EYE_SHADOW_ID = "bot-face-eyes";
export const FUR_FILTER: {
  props: Record<string, string>;
  parts: FilterPart[];
} = {
  props: {
    x: "-15%",
    y: "-15%",
    width: "130%",
    height: "130%",
    colorInterpolationFilters: "sRGB",
  },
  parts: [
    {
      tag: "feTurbulence",
      props: {
        type: "fractalNoise",
        baseFrequency: 0.9,
        numOctaves: 2,
        seed: 4,
        result: "n",
      },
    },
    {
      tag: "feDisplacementMap",
      props: {
        in: "SourceGraphic",
        in2: "n",
        scale: 4,
        xChannelSelector: "R",
        yChannelSelector: "G",
        result: "d",
      },
    },
    {
      tag: "feTurbulence",
      props: {
        type: "fractalNoise",
        baseFrequency: 1.8,
        numOctaves: 1,
        seed: 9,
        result: "g",
      },
    },
    {
      tag: "feColorMatrix",
      props: {
        in: "g",
        type: "matrix",
        values: "0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 1.7 -0.9",
        result: "gw",
      },
    },
    {
      tag: "feComposite",
      props: { in: "gw", in2: "d", operator: "in", result: "gs" },
    },
    {
      tag: "feColorMatrix",
      props: {
        in: "g",
        type: "matrix",
        values: "0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1.5 -0.95",
        result: "gk",
      },
    },
    {
      tag: "feComposite",
      props: { in: "gk", in2: "d", operator: "in", result: "gks" },
    },
    {
      tag: "feMerge",
      props: { result: "m" },
      children: [
        { tag: "feMergeNode", props: { in: "d" } },
        { tag: "feMergeNode", props: { in: "gks" } },
        { tag: "feMergeNode", props: { in: "gs" } },
      ],
    },
    {
      tag: "feDropShadow",
      props: {
        dx: 0,
        dy: 1.6,
        stdDeviation: 1.6,
        floodColor: "#000",
        floodOpacity: 0.18,
      },
    },
  ],
};
export const EYE_SHADOW: FilterPart = {
  tag: "feDropShadow",
  props: {
    dx: 0,
    dy: 0.6,
    stdDeviation: 0.5,
    floodColor: "#000",
    floodOpacity: 0.25,
  },
};
