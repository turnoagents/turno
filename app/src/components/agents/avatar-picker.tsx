import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  chosenTurnoSeed,
  FELT_FACE_COUNT,
  feltFaceNumber,
  feltSeed,
  parseChosenTurnoSeed,
  type TurnoFaceParts,
  turnoFaceParts,
} from "@/components/agents/bot-face-seed";
import { BotTurnoFace, discColor } from "@/components/agents/bot-turno-face";
import {
  ACCESSORY_IDS,
  ACCESSORY_NAMES,
  BLUSH_EXPRESSIONS,
  EXPRESSION_IDS,
  EXPRESSION_NAMES,
  FACE_COLOR_IDS,
  type FaceColorId,
  HAIR_COLOR_IDS,
  HAIR_COLOR_NAMES,
  HAIR_COLORS,
  HAIR_IDS,
  HAIR_NAMES,
  HEAD_IDS,
  HEAD_NAMES,
} from "@/components/agents/turno-face-art";
import { Button } from "@/components/ui/button";
import { AVATAR_MAX_BYTES, AVATAR_SIZE } from "@/lib/agents/avatar";
import { cn } from "@/lib/utils";

/**
 * What the picker hands back: a chosen face (its seed, `turno2:<head>:<expression>:<detail>:<colour>`)
 * or a picture already cropped to a square and small enough for the server. `null` is "leave it as
 * it is".
 */
export type AvatarChoice =
  | { kind: "face"; seed: string }
  | { kind: "image"; image: Blob }
  | null;

const COLOR_NAME: Record<FaceColorId, string> = {
  mint: "Mint",
  coral: "Coral",
  pink: "Pink",
  blue: "Blue",
  amber: "Amber",
  violet: "Violet",
  teal: "Teal",
  orange: "Orange",
};

/**
 * The wink and the cheek are not the person's to pick: they belong to faces the seed drew. The
 * row shows them, disabled, and says where they come from; Shuffle can still draw them.
 */
const DRAWN_ONLY_EXPRESSIONS: ReadonlySet<string> = new Set([
  "bright",
  "smirk",
  ...BLUSH_EXPRESSIONS,
]);

/** Pictures accepted, and the biggest file read before it is scaled down. */
const ACCEPT = ["image/png", "image/jpeg", "image/webp"];
const MAX_SOURCE_BYTES = 8 * 1024 * 1024;
/** The crop window on screen, in pixels; the saved picture is `AVATAR_SIZE`. */
const STAGE = 176;

type Source = { image: HTMLImageElement; url: string };

/** Encodes the crop under the server's limit, lowering quality until it fits. */
async function encode(canvas: HTMLCanvasElement): Promise<Blob | null> {
  for (const quality of [0.9, 0.8, 0.7, 0.55, 0.4]) {
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/webp", quality),
    );
    if (blob && blob.size <= AVATAR_MAX_BYTES) return blob;
  }
  return null;
}

/**
 * Chooses how a Bot looks: the approved Turno family, one row each for the head, the expression, the
 * detail and the colour, or a picture the person uploads and crops to a circle. Controlled by what
 * it last reported, so a parent keeps the choice until it saves.
 *
 * Only drawn where the deployment announces `agentAvatar`; the caller decides that.
 */
export function AvatarPicker({
  name,
  currentSeed,
  currentImageUrl,
  onChange,
  onRemoveImage,
  allowImage = true,
}: {
  name: string;
  /** The Bot's seed now, to start from. */
  currentSeed: string;
  currentImageUrl?: string | null;
  onChange: (choice: AvatarChoice) => void;
  /** Present when the Bot has a picture and the person may take it away. */
  onRemoveImage?: () => void;
  allowImage?: boolean;
}) {
  const { t } = useTranslation();
  const expressionHint = useId();
  const start = turnoFaceParts(currentSeed);
  // The felt characters come first (CEO, 12/12); a face built in the old family keeps its builder.
  const [mode, setMode] = useState<"character" | "face" | "image">(
    currentImageUrl
      ? "image"
      : parseChosenTurnoSeed(currentSeed)
        ? "face"
        : "character",
  );
  const [felt, setFelt] = useState<number | null>(feltFaceNumber(currentSeed));
  const [shape, setShape] = useState(start.shape);
  const [expression, setExpression] = useState(start.expression);
  const [accessory, setAccessory] = useState(start.accessory);
  const [color, setColor] = useState<FaceColorId>(start.color);
  const [hair, setHair] = useState(start.hair ?? "none");
  const [hasHairChoice, setHasHairChoice] = useState(start.hair !== undefined);
  const [hairColor, setHairColor] = useState(start.hairColor ?? "carvao");
  const [source, setSource] = useState<Source | null>(null);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [error, setError] = useState<string>();
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(
    null,
  );
  const fileInput = useRef<HTMLInputElement>(null);

  const seed = chosenTurnoSeed({
    shape,
    expression,
    accessory,
    color,
    ...(hasHairChoice ? { hair, hairColor } : {}),
  });

  const pickFace = (next: Partial<TurnoFaceParts>) => {
    const parts: TurnoFaceParts = {
      shape,
      expression,
      accessory,
      color,
      ...(hasHairChoice ||
      next.hair !== undefined ||
      next.hairColor !== undefined
        ? { hair, hairColor }
        : {}),
      ...next,
    };
    setShape(parts.shape);
    setExpression(parts.expression);
    setAccessory(parts.accessory);
    setColor(parts.color);
    setHasHairChoice(parts.hair !== undefined);
    setHair(parts.hair ?? "none");
    setHairColor(parts.hairColor ?? "carvao");
    onChange({ kind: "face", seed: chosenTurnoSeed(parts) });
  };

  const randomFace = () => {
    const pick = <T,>(items: readonly T[]): T => {
      const value = items[Math.floor(Math.random() * items.length)];
      if (value === undefined)
        throw new Error("The Turno face family is empty.");
      return value;
    };
    pickFace({
      shape: pick(HEAD_IDS),
      expression: pick(EXPRESSION_IDS),
      accessory: pick(ACCESSORY_IDS),
      color: pick(FACE_COLOR_IDS),
    });
  };

  /** The size the image is drawn at in the stage: it always covers the circle. */
  const drawn = useCallback((img: HTMLImageElement, z: number) => {
    const base = STAGE / Math.min(img.naturalWidth, img.naturalHeight);
    return {
      w: img.naturalWidth * base * z,
      h: img.naturalHeight * base * z,
    };
  }, []);

  const clamp = useCallback(
    (img: HTMLImageElement, z: number, o: { x: number; y: number }) => {
      const { w, h } = drawn(img, z);
      const mx = Math.max(0, (w - STAGE) / 2);
      const my = Math.max(0, (h - STAGE) / 2);
      return {
        x: Math.min(mx, Math.max(-mx, o.x)),
        y: Math.min(my, Math.max(-my, o.y)),
      };
    },
    [drawn],
  );

  /** Renders the crop at the saved size and reports it. */
  const commit = useCallback(
    async (img: HTMLImageElement, z: number, o: { x: number; y: number }) => {
      const canvas = document.createElement("canvas");
      canvas.width = AVATAR_SIZE;
      canvas.height = AVATAR_SIZE;
      const context = canvas.getContext("2d");
      if (!context) return;
      const { w, h } = drawn(img, z);
      const k = AVATAR_SIZE / STAGE;
      context.drawImage(
        img,
        ((STAGE - w) / 2 + o.x) * k,
        ((STAGE - h) / 2 + o.y) * k,
        w * k,
        h * k,
      );
      const blob = await encode(canvas);
      if (!blob) {
        setError(t("That picture is too detailed to save. Try another."));
        return;
      }
      setError(undefined);
      onChange({ kind: "image", image: blob });
    },
    [drawn, onChange, t],
  );

  useEffect(
    () => () => {
      if (source) URL.revokeObjectURL(source.url);
    },
    [source],
  );

  const choose = (file: File | undefined) => {
    if (!file) return;
    if (!ACCEPT.includes(file.type)) {
      setError(t("Use a PNG, JPG or WebP picture."));
      return;
    }
    if (file.size > MAX_SOURCE_BYTES) {
      setError(t("That picture is over 8 MB. Choose a smaller one."));
      return;
    }
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      setSource({ image, url });
      setZoom(1);
      setOffset({ x: 0, y: 0 });
      setError(undefined);
      void commit(image, 1, { x: 0, y: 0 });
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      setError(t("Couldn't read that picture."));
    };
    image.src = url;
  };

  const shown = source ? drawn(source.image, zoom) : null;

  return (
    <div className="flex flex-col gap-4" data-testid="avatar-picker">
      <div className="flex items-center gap-4">
        <div className="shrink-0">
          {mode === "image" && source ? (
            <div
              aria-hidden="true"
              className="size-[72px] overflow-hidden rounded-full bg-muted"
              data-testid="avatar-preview"
            >
              <div
                style={{
                  backgroundImage: `url(${source.url})`,
                  backgroundPosition: `${(STAGE - (shown?.w ?? 0)) / 2 + offset.x}px ${(STAGE - (shown?.h ?? 0)) / 2 + offset.y}px`,
                  backgroundRepeat: "no-repeat",
                  backgroundSize: `${shown?.w ?? 0}px ${shown?.h ?? 0}px`,
                  height: STAGE,
                  transform: `scale(${72 / STAGE})`,
                  transformOrigin: "top left",
                  width: STAGE,
                }}
              />
            </div>
          ) : mode === "image" && currentImageUrl ? (
            <img
              alt=""
              className="size-[72px] rounded-full object-cover"
              src={currentImageUrl}
            />
          ) : (
            <BotTurnoFace
              decorative
              name={name || t("New agent")}
              seed={mode === "character" && felt ? feltSeed(felt) : seed}
              size={72}
            />
          )}
        </div>
        {allowImage ? (
          <fieldset className="inline-flex rounded-lg border border-border p-0.5">
            <legend className="sr-only">{t("How it looks")}</legend>
            {(["character", "face", "image"] as const).map((value) => (
              <label
                className="has-[:checked]:bg-muted has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring relative cursor-pointer rounded-md px-3 py-1 text-sm"
                key={value}
              >
                <input
                  checked={mode === value}
                  className="sr-only"
                  name="avatar-mode"
                  onChange={() => {
                    setMode(value);
                    if (value === "face") onChange({ kind: "face", seed });
                    if (value === "character" && felt)
                      onChange({ kind: "face", seed: feltSeed(felt) });
                  }}
                  type="radio"
                />
                {value === "character"
                  ? t("Character")
                  : value === "face"
                    ? t("Face")
                    : t("Picture")}
              </label>
            ))}
          </fieldset>
        ) : null}
      </div>

      {mode === "character" ? (
        <fieldset>
          <legend className="mb-2 font-medium text-sm">{t("Character")}</legend>
          <div
            className="grid max-h-64 grid-cols-[repeat(auto-fill,minmax(2.75rem,1fr))] gap-1.5 overflow-y-auto p-0.5"
            data-testid="avatar-characters"
          >
            {Array.from({ length: FELT_FACE_COUNT }, (_, i) => i + 1).map(
              (n) => (
                <button
                  aria-label={t("Character {{n}}", { n })}
                  aria-pressed={felt === n}
                  className="grid aspect-square place-items-center rounded-xl border border-border data-[selected=true]:ring-2 data-[selected=true]:ring-foreground"
                  data-selected={felt === n}
                  key={n}
                  onClick={() => {
                    setFelt(n);
                    onChange({ kind: "face", seed: feltSeed(n) });
                  }}
                  type="button"
                >
                  <BotTurnoFace
                    decorative
                    name={t("Character {{n}}", { n })}
                    seed={feltSeed(n)}
                    size={36}
                  />
                </button>
              ),
            )}
          </div>
          <div className="mt-3">
            <Button
              onClick={() => {
                const n = 1 + Math.floor(Math.random() * FELT_FACE_COUNT);
                setFelt(n);
                onChange({ kind: "face", seed: feltSeed(n) });
              }}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("Shuffle")}
            </Button>
          </div>
        </fieldset>
      ) : mode === "face" ? (
        <>
          <fieldset>
            <legend className="mb-2 font-medium text-sm">{t("Head")}</legend>
            <div className="flex flex-wrap gap-1.5">
              {HEAD_IDS.map((id) => (
                <button
                  aria-label={t(HEAD_NAMES[id])}
                  aria-pressed={shape === id}
                  className="grid size-10 place-items-center rounded-xl border border-border data-[selected=true]:ring-2 data-[selected=true]:ring-foreground"
                  data-selected={shape === id}
                  key={id}
                  onClick={() => pickFace({ shape: id })}
                  type="button"
                >
                  <BotTurnoFace
                    decorative
                    name={t(HEAD_NAMES[id])}
                    seed={chosenTurnoSeed({
                      shape: id,
                      expression,
                      accessory,
                      color,
                    })}
                    size={32}
                  />
                </button>
              ))}
            </div>
          </fieldset>
          <fieldset aria-describedby={expressionHint}>
            <legend className="mb-2 font-medium text-sm">
              {t("Expression")}
            </legend>
            <div className="flex flex-wrap gap-1.5">
              {EXPRESSION_IDS.map((id) => {
                const drawnOnly = DRAWN_ONLY_EXPRESSIONS.has(id);
                return (
                  <button
                    aria-label={t(EXPRESSION_NAMES[id])}
                    aria-pressed={expression === id}
                    className={cn(
                      "grid size-10 place-items-center rounded-xl border border-border",
                      expression === id
                        ? drawnOnly
                          ? "border-dashed border-foreground opacity-100"
                          : "ring-2 ring-foreground"
                        : drawnOnly && "opacity-40",
                    )}
                    data-selected={expression === id}
                    disabled={drawnOnly}
                    key={id}
                    onClick={() => pickFace({ expression: id })}
                    title={
                      drawnOnly
                        ? t(
                            expression === id
                              ? "Drawn by Shuffle"
                              : "Only from Shuffle",
                          )
                        : undefined
                    }
                    type="button"
                  >
                    <BotTurnoFace
                      decorative
                      name={t(EXPRESSION_NAMES[id])}
                      seed={chosenTurnoSeed({
                        shape,
                        expression: id,
                        accessory,
                        color,
                      })}
                      size={32}
                    />
                  </button>
                );
              })}
            </div>
            <p
              className="mt-1.5 text-xs text-muted-foreground"
              id={expressionHint}
            >
              {t("The wink and the cheek come only from Shuffle.")}
            </p>
          </fieldset>
          <fieldset>
            <legend className="mb-2 font-medium text-sm">{t("Detail")}</legend>
            <div className="flex flex-wrap gap-1.5">
              {ACCESSORY_IDS.map((id) => (
                <button
                  aria-label={t(ACCESSORY_NAMES[id])}
                  aria-pressed={accessory === id}
                  className="grid size-10 place-items-center rounded-xl border border-border data-[selected=true]:ring-2 data-[selected=true]:ring-foreground"
                  data-selected={accessory === id}
                  key={id}
                  onClick={() => pickFace({ accessory: id })}
                  type="button"
                >
                  <BotTurnoFace
                    decorative
                    name={t(ACCESSORY_NAMES[id])}
                    seed={chosenTurnoSeed({
                      shape,
                      expression,
                      accessory: id,
                      color,
                    })}
                    size={32}
                  />
                </button>
              ))}
            </div>
          </fieldset>
          <fieldset>
            <legend className="mb-2 font-medium text-sm">{t("Color")}</legend>
            <div className="flex flex-wrap gap-2">
              {FACE_COLOR_IDS.map((id) => (
                <button
                  aria-label={t(COLOR_NAME[id])}
                  aria-pressed={color === id}
                  className="size-8 rounded-full ring-offset-2 ring-offset-background data-[selected=true]:ring-2 data-[selected=true]:ring-foreground"
                  data-selected={color === id}
                  key={id}
                  onClick={() => pickFace({ color: id })}
                  style={{
                    background: discColor(
                      chosenTurnoSeed({
                        shape,
                        expression,
                        accessory,
                        color: id,
                      }),
                    ),
                  }}
                  title={t(COLOR_NAME[id])}
                  type="button"
                />
              ))}
            </div>
          </fieldset>
          <fieldset>
            <legend className="mb-2 font-medium text-sm">{t("Hair")}</legend>
            <div className="flex flex-wrap gap-1.5">
              {HAIR_IDS.map((id) => (
                <button
                  key={id}
                  type="button"
                  aria-label={t(HAIR_NAMES[id])}
                  aria-pressed={hair === id}
                  data-selected={hair === id}
                  onClick={() => pickFace({ hair: id })}
                  className="grid size-10 place-items-center rounded-xl border border-border data-[selected=true]:ring-2 data-[selected=true]:ring-foreground"
                >
                  <BotTurnoFace
                    decorative
                    name={t(HAIR_NAMES[id])}
                    seed={chosenTurnoSeed({
                      shape,
                      expression,
                      accessory,
                      color,
                      hair: id,
                      hairColor,
                    })}
                    size={32}
                  />
                </button>
              ))}
            </div>
          </fieldset>
          <fieldset>
            <legend className="mb-2 font-medium text-sm">
              {t("Hair color")}
            </legend>
            <div className="flex flex-wrap gap-2">
              {HAIR_COLOR_IDS.map((id) => (
                <button
                  key={id}
                  type="button"
                  aria-label={t(HAIR_COLOR_NAMES[id])}
                  aria-pressed={hairColor === id}
                  data-selected={hairColor === id}
                  onClick={() => pickFace({ hairColor: id })}
                  style={{ background: HAIR_COLORS[id] }}
                  className="size-8 rounded-full ring-offset-2 ring-offset-background data-[selected=true]:ring-2 data-[selected=true]:ring-foreground"
                />
              ))}
            </div>
          </fieldset>
          <div>
            <Button
              onClick={randomFace}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("Shuffle")}
            </Button>
          </div>
        </>
      ) : (
        <div className="flex flex-col gap-3">
          <input
            accept={ACCEPT.join(",")}
            className="sr-only"
            data-testid="avatar-file"
            onChange={(event) => {
              choose(event.target.files?.[0]);
              event.target.value = "";
            }}
            ref={fileInput}
            tabIndex={-1}
            type="file"
          />
          {source ? (
            <>
              <div
                className="relative touch-none select-none overflow-hidden rounded-full bg-muted"
                data-testid="avatar-crop"
                onPointerDown={(event) => {
                  event.currentTarget.setPointerCapture(event.pointerId);
                  drag.current = {
                    x: event.clientX,
                    y: event.clientY,
                    ox: offset.x,
                    oy: offset.y,
                  };
                }}
                onPointerMove={(event) => {
                  const d = drag.current;
                  if (!d) return;
                  setOffset(
                    clamp(source.image, zoom, {
                      x: d.ox + event.clientX - d.x,
                      y: d.oy + event.clientY - d.y,
                    }),
                  );
                }}
                onPointerUp={() => {
                  drag.current = null;
                  void commit(source.image, zoom, offset);
                }}
                style={{ height: STAGE, width: STAGE }}
              >
                <img
                  alt=""
                  className="pointer-events-none absolute max-w-none"
                  draggable={false}
                  src={source.url}
                  style={{
                    height: shown?.h,
                    left: (STAGE - (shown?.w ?? 0)) / 2 + offset.x,
                    top: (STAGE - (shown?.h ?? 0)) / 2 + offset.y,
                    width: shown?.w,
                  }}
                />
              </div>
              <label className="flex items-center gap-3 text-sm">
                {t("Zoom")}
                <input
                  aria-label={t("Zoom")}
                  max={3}
                  min={1}
                  onChange={(event) => {
                    const z = Number(event.target.value);
                    setZoom(z);
                    setOffset((o) => clamp(source.image, z, o));
                  }}
                  onPointerUp={() => void commit(source.image, zoom, offset)}
                  step={0.05}
                  type="range"
                  value={zoom}
                />
              </label>
            </>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() => fileInput.current?.click()}
              size="sm"
              type="button"
              variant="outline"
            >
              {source || currentImageUrl
                ? t("Choose another picture")
                : t("Choose a picture")}
            </Button>
            {currentImageUrl && !source && onRemoveImage ? (
              <Button
                onClick={onRemoveImage}
                size="sm"
                type="button"
                variant="ghost"
              >
                {t("Use the face instead")}
              </Button>
            ) : null}
          </div>
          <p className="text-muted-foreground text-xs">
            {t(
              "PNG, JPG or WebP. It is cropped to a circle and saved at 256 px.",
            )}
          </p>
        </div>
      )}
      {error ? (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
