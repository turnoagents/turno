import { createReactComponent } from "@tabler/icons-react";

/**
 * A framed board with three columns: checks in the first, a card and two lines in the others.
 * Tasks, drawn for the CEO's reference (13/11) because no Tabler board has checks. Same props and
 * stroke as the Tabler icons.
 */
export const IconTaskBoard = createReactComponent(
  "outline",
  "task-board",
  "IconTaskBoard",
  [
    [
      "path",
      {
        d: "M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-12a2 2 0 0 1 2 -2",
        key: "frame",
      },
    ],
    ["path", { d: "M9.3 4v16", key: "col-1" }],
    ["path", { d: "M14.7 4v16", key: "col-2" }],
    ["path", { d: "M4.9 6.9h2.6v1.8h-2.6z", key: "card-1" }],
    ["path", { d: "M5 11.8l1.1 1.1l1.6 -1.7", key: "check-1" }],
    ["path", { d: "M5 15.6l1.1 1.1l1.6 -1.7", key: "check-2" }],
    ["path", { d: "M10.9 6.9h2.2v1.8h-2.2z", key: "card-2" }],
    ["path", { d: "M10.9 11.4h2.2", key: "line-2a" }],
    ["path", { d: "M10.9 13.6h2.2", key: "line-2b" }],
    ["path", { d: "M16.3 6.9h2.4v1.8h-2.4z", key: "card-3" }],
    ["path", { d: "M16.3 11.4h2.4", key: "line-3a" }],
    ["path", { d: "M16.3 13.6h2.4", key: "line-3b" }],
  ],
);
