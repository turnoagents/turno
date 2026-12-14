import { createReactComponent } from "@tabler/icons-react";

/**
 * A clock with two arrows turning around it: Routines, work that comes back on a schedule. Drawn
 * for the CEO's reference (13/11) because Tabler has no clock inside two arrows. Same props and
 * stroke as the Tabler icons.
 */
export const IconClockCycle = createReactComponent(
  "outline",
  "clock-cycle",
  "IconClockCycle",
  [
    ["path", { d: "M12 21.5a9.5 9.5 0 0 1 -4.7 -18.1", key: "arc-1" }],
    ["path", { d: "M4.8 3.3h2.5v2.5", key: "head-1" }],
    ["path", { d: "M12 2.5a9.5 9.5 0 0 1 4.7 18.1", key: "arc-2" }],
    ["path", { d: "M19.2 20.7h-2.5v-2.5", key: "head-2" }],
    [
      "path",
      {
        d: "M12 12m-4.4 0a4.4 4.4 0 1 0 8.8 0a4.4 4.4 0 1 0 -8.8 0",
        key: "face",
      },
    ],
    ["path", { d: "M11.6 9.6v2.6l1.9 1.9", key: "hands" }],
  ],
);
