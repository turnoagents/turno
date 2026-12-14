import {
  HAIR_COLORS,
  type HairColorId,
  type HairId,
  type HeadId,
} from "./turno-face-art";

/** Shapes from the approved Turno site, split around the disc. */
export function TurnoHair({
  hair,
  color,
  head,
  front,
}: {
  hair: HairId;
  color: HairColorId;
  head: HeadId;
  front: boolean;
}) {
  if (hair === "none") return null;
  const dy = { circle: 0, squircle: 2, egg: 0, hexagon: 5, bean: 6, cloud: 8 }[
    head
  ];
  const fill = HAIR_COLORS[color];
  const shape = {
    fill,
    stroke: fill,
    strokeLinejoin: "round" as const,
    strokeWidth: 1.2,
  };
  let drawing: React.ReactNode = null;
  if (!front) {
    if (hair === "coque")
      drawing = <circle cx="32" cy="-5" r="8.5" {...shape} />;
    if (hair === "chiquinhas")
      drawing = (
        <>
          {[4, 60].map((x) => (
            <circle key={x} cx={x} cy="22" r="7.2" {...shape} />
          ))}
          {[8, 56].map((x) => (
            <path
              key={x}
              d={`M${x} 14 L${x} 18`}
              stroke="#fff"
              strokeWidth="2.2"
              strokeLinecap="round"
              opacity=".9"
            />
          ))}
        </>
      );
  } else {
    const paths: Partial<Record<HairId, string>> = {
      franja:
        "M4 20 C1 4 16 -6 32 -6 C48 -6 63 4 60 20 C58 14 55 12 51 11 C45 16 37 14 33 9 C29 15 19 17 14 11 C9 13 6 16 4 20Z",
      topete:
        "M6 16 C5 3 15 -2 27 -3 C33 -14 52 -11 56 -2 C60 4 60 11 58 16 C52 9 42 7 32 7 C22 7 13 9 6 16Z",
      coque:
        "M6 18 C7 5 17 -1 32 -1 C47 -1 57 5 58 18 C51 10 42 7 32 7 C22 7 13 10 6 18Z",
      chiquinhas:
        "M5 19 C4 5 16 -2 32 -2 C48 -2 60 5 59 19 C52 10 43 7 32 7 C21 7 12 10 5 19Z",
      mexas:
        "M6 18 C5 5 16 -1 32 -1 C48 -1 59 5 58 18 C52 10 43 7 32 7 C21 7 12 10 6 18Z",
    };
    if (paths[hair])
      drawing = (
        <>
          <path d={paths[hair]} {...shape} />
          {hair === "mexas" && (
            <path
              d="M38 -1 C42 3 44 7 43 11 M46 1 C49 4 51 8 50 12"
              fill="none"
              stroke="#fff"
              strokeWidth="2.4"
              strokeLinecap="round"
              opacity=".55"
            />
          )}
        </>
      );
    if (hair === "cacheado")
      drawing = [
        [10, 12, 7],
        [17, 3, 8.5],
        [28, -3, 9],
        [40, -3, 9],
        [50, 3, 8.5],
        [56, 12, 7],
        [7, 20, 5],
        [59, 20, 5],
      ].map(([x, y, r]) => (
        <circle key={`${x}-${y}`} cx={x} cy={y} r={r} {...shape} />
      ));
    if (hair === "laco")
      drawing = (
        <>
          <path d="M48 6 L37 -1 Q34 6 37 13 Z" {...shape} strokeWidth="1.4" />
          <path d="M48 6 L59 -1 Q62 6 59 13 Z" {...shape} strokeWidth="1.4" />
          <circle cx="48" cy="6" r="3.6" fill="#fff" opacity=".35" />
        </>
      );
    if (hair === "bone")
      drawing = (
        <>
          <path d="M6 14 C6 1 18 -6 32 -6 C46 -6 58 1 58 14Z" {...shape} />
          <path d="M40 12 C48 9 58 10 64 15 C58 17 48 17 40 15Z" {...shape} />
          <circle cx="32" cy="-6" r="2" fill="#fff" opacity=".55" />
        </>
      );
  }
  return (
    <g
      data-hair-layer={front ? "front" : "back"}
      transform={`translate(0 ${dy})`}
    >
      {drawing}
    </g>
  );
}
