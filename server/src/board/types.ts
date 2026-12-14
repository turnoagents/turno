import type {
  BoardAssigneeKind,
  BoardAuthorKind,
  BoardPriority,
  BoardStatus,
} from "../db/schema/board";

/** One resolved assignee, as the card and the assignee picker show it. */
export type BoardAssignee = {
  kind: BoardAssigneeKind;
  id: string;
  name: string;
  /** A person's uploaded picture; absent for a Bot or a person without one. */
  imageUrl?: string | null;
  /** A stable seed for the avatar drawn from the name. */
  avatarSeed?: string | null;
};

/** A board card as the screen and the Bot's tools read it. Dates are ISO strings, like a task's. */
export type BoardCardPayload = {
  /** The database id, for writes. */
  id: string;
  /** `TUR-<seq>`, the id a person reads. */
  code: string;
  seq: number;
  /** Whether every member of the company may read and edit it. False is "privado". */
  shared: boolean;
  title: string;
  bodyMd: string;
  /** Null is "Sem projeto". */
  projectId: string | null;
  status: BoardStatus;
  priority: BoardPriority;
  /** Order inside the status; dragging renumbers the column. */
  position: number;
  assignee: BoardAssignee | null;
  /** The old agent-only field, kept for one version. */
  assigneeAgentId: string | null;
  dueOn: string | null;
  estimate: number | null;
  labels: string[];
  createdByKind: BoardAuthorKind;
  createdById: string;
  /** Set once started; the card then follows its task. */
  taskId: string | null;
  /** The task's own read (`working`, `needs_input`, `ready_for_review`, `resolved`, `failed`). */
  taskStatus: string | null;
  commentCount: number;
  /** Phase 2: the GitHub PR linked to the card. */
  link: null;
  startedAt: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

/** The original Backlog shape, still returned by `GET /api/board` for the old screen. */
export type BoardItemPayload = {
  id: string;
  title: string;
  bodyMd: string;
  projectId: string | null;
  priority: BoardPriority;
  position: number;
  assigneeAgentId: string | null;
  createdByKind: BoardAuthorKind;
  createdById: string;
  taskId: string | null;
  startedAt: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

/** What a card may say when it is written. Absent fields keep what the card already has. */
export type BoardItemFields = {
  title?: string;
  bodyMd?: string;
  priority?: BoardPriority;
  position?: number;
  status?: BoardStatus;
  assigneeKind?: BoardAssigneeKind | null;
  assigneeId?: string | null;
  assigneeAgentId?: string | null;
  dueOn?: string | null;
  estimate?: number | null;
  labels?: string[];
  projectId?: string | null;
};

/** A card somebody asked for, before it exists. */
export type NewBoardItem = {
  ownerUserId: string;
  title: string;
  bodyMd?: string;
  projectId?: string | null;
  priority?: BoardPriority;
  assigneeAgentId?: string | null;
  assigneeKind?: BoardAssigneeKind | null;
  assigneeId?: string | null;
  status?: BoardStatus;
  dueOn?: string | null;
  estimate?: number | null;
  labels?: string[];
  createdByKind: BoardAuthorKind;
  createdById: string;
  /** Company mode: a person other than the author may be the assignee. */
  company?: boolean;
};

/** Another person's card, or one that does not exist. The screen cannot tell the two apart. */
export class BoardItemNotFoundError extends Error {
  constructor() {
    super("Couldn't find that item.");
    this.name = "BoardItemNotFoundError";
  }
}

/** A request the item's own state refuses, said to the person. */
export class BoardRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BoardRefusedError";
  }
}

/** The person or Bot asking does not reach the project it named, or the Bot it named is not in it. */
export class BoardScopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BoardScopeError";
  }
}

/** The card is already a task: starting it twice would open a second conversation for one card. */
export class BoardAlreadyStartedError extends Error {
  constructor() {
    super("That item has already been started.");
    this.name = "BoardAlreadyStartedError";
  }
}

/** A card the agent is working on cannot be dragged back to Backlog or To do. */
export class BoardWorkingError extends Error {
  constructor() {
    super("O agente está trabalhando neste cartão.");
    this.name = "BoardWorkingError";
  }
}

/** Only the card's owner may put its agent to work (HTTP 403). */
export class BoardNotOwnerError extends Error {
  constructor() {
    super(
      "Only the person who started this task can ask the agent for changes.",
    );
    this.name = "BoardNotOwnerError";
  }
}

/** A state transition or precondition conflict (HTTP 409) for stage 2 actions (#703). */
export class BoardStateConflictError extends Error {
  constructor(
    message: string,
    readonly code:
      | "invalid_transition"
      | "no_task"
      | "task_busy" = "invalid_transition",
  ) {
    super(message);
    this.name = "BoardStateConflictError";
  }
}

export const MAX_TITLE = 200;
export const MAX_BODY = 20_000;
export const MAX_LABELS = 5;
export const MAX_LABEL = 24;
export const PRIORITIES: readonly BoardPriority[] = [
  "urgente",
  "alta",
  "media",
  "baixa",
  "nenhuma",
];
export const STATUSES: readonly BoardStatus[] = [
  "backlog",
  "todo",
  "in_progress",
  "in_review",
  "done",
];
