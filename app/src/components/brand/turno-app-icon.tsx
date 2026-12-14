import { cn } from "@/lib/utils";

/**
 * THE APP'S ICON (Figma "Marca · ícone do app", 200:308166): the 3D Turno peeking out of a rounded
 * tile, white to #dce3ff. The photo's box is the Figma's own crop, and the corner keeps the Figma's
 * ratio (6.3 px at 28), so every size is the same drawing.
 *
 * It replaces the old ringed "t" wherever the product itself is named (CEO, 14/12). Decorative: the
 * product's name is always written beside it.
 */
export function TurnoAppIcon({
  size = 28,
  className,
}: {
  size?: number;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "relative shrink-0 overflow-hidden bg-linear-to-b from-white to-[#dce3ff]",
        className,
      )}
      data-testid="turno-app-icon"
      style={{ borderRadius: size * 0.225, height: size, width: size }}
    >
      <img
        alt=""
        className="absolute top-[3.69%] -left-[15.57%] h-[184.15%] w-[145.88%] max-w-none object-cover"
        draggable={false}
        src="/brand/turno-espiando.png"
      />
    </span>
  );
}
