import { Image, Text, View } from "react-native";

/**
 * THE BOT'S FACE ON THE PHONE (#281).
 *
 * The web draws a face from the Bot's `avatarSeed`; the phone has no SVG runtime for that family.
 * It keeps the two things that identify the Bot at avatar size — the disc colour the seed picks and
 * the face's eyes and smile — and falls back to the name's initial only when there is no seed. A
 * ready-made `avatarImageUrl` always wins, as on the web.
 */

/** The eight base stops of the face family, in the same order as the web's COLOR_IDS. */
const COLOURS = [
  "#7fd6a3",
  "#ec6f5d",
  "#df6cc6",
  "#6fb0ee",
  "#f2b84b",
  "#9a8cf0",
  "#4fc7c0",
  "#f08a5a",
] as const;
const NAMES = [
  "mint",
  "coral",
  "pink",
  "blue",
  "amber",
  "violet",
  "teal",
  "orange",
] as const;

const INK = "#1c1b22";

function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** The chosen seeds (`turno2:…:colour`, `turno3:…:colour:…`) name the colour; others hash it. */
function discFor(seed: string): string {
  const chosen = seed.match(
    /^turno[23]:[a-z]+:[a-z]+:[a-z]+:([a-z]+)(?::[a-z]+:[a-z]+)?$/,
  );
  if (chosen) {
    const index = NAMES.indexOf(chosen[1] as (typeof NAMES)[number]);
    if (index >= 0) return COLOURS[index];
  }
  const hash = fnv1a(seed || "default");
  return COLOURS[(hash >>> 9) % COLOURS.length];
}

function luminance(hex: string): number {
  const value = hex.replace("#", "");
  const channel = (offset: number) => {
    const part = parseInt(value.slice(offset, offset + 2), 16) / 255;
    return part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function inkOn(disc: string): string {
  return contrast("#ffffff", disc) >= contrast(INK, disc) ? "#ffffff" : INK;
}

export function AgentAvatar({
  seed,
  imageUrl,
  name,
  size = 36,
}: {
  seed?: string | null;
  imageUrl?: string | null;
  name: string;
  size?: number;
}) {
  if (imageUrl)
    return (
      <Image
        accessibilityIgnoresInvertColors
        source={{ uri: imageUrl }}
        style={{ width: size, height: size, borderRadius: size / 2 }}
      />
    );
  if (!seed)
    return (
      <View
        style={{
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: COLOURS[fnv1a(name || "agent") % COLOURS.length],
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Text
          style={{ color: "#ffffff", fontSize: size * 0.4, fontWeight: "600" }}
        >
          {(name.trim()[0] ?? "?").toUpperCase()}
        </Text>
      </View>
    );

  const disc = discFor(seed);
  const ink = inkOn(disc);
  const unit = size / 24;
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: disc,
      }}
    >
      {[
        { x: 7.4, y: 8.6 },
        { x: 16.6, y: 8.6 },
      ].map((eye) => (
        <View
          key={eye.x}
          style={{
            position: "absolute",
            left: (eye.x - 2) * unit,
            top: (eye.y - 2) * unit,
            width: 4 * unit,
            height: 4 * unit,
            borderRadius: 2 * unit,
            backgroundColor: ink,
          }}
        />
      ))}
      <View
        style={{
          position: "absolute",
          left: 7 * unit,
          top: 12.6 * unit,
          width: 10 * unit,
          height: 6 * unit,
          borderBottomWidth: 2.2 * unit,
          borderBottomLeftRadius: 5 * unit,
          borderBottomRightRadius: 5 * unit,
          borderColor: ink,
        }}
      />
    </View>
  );
}
