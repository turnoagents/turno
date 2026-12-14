import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../db/client";
import { projectAgents, projects } from "../db/schema";
import type { BoardStore } from "./store";
import {
  BoardAlreadyStartedError,
  BoardItemNotFoundError,
  BoardRefusedError,
  BoardScopeError,
  BoardWorkingError,
  MAX_BODY,
  MAX_TITLE,
  PRIORITIES,
  STATUSES,
} from "./types";

/**
 * The board a Bot can read and write from a conversation: the platform's own, not the Hermes
 * kanban, which is a different product with its own tools.
 *
 * WHAT THE MODEL CANNOT NAME. The owner is the person the run is for and the author is the Bot;
 * both come from the signed run, never from an argument. A Bot cannot write as the person, cannot
 * read another person's board, and cannot touch a card outside the projects it belongs to.
 *
 * WHAT IT CANNOT DO AT ALL. No delete: removing somebody's card is theirs. No start: starting work is
 * a person's decision, or a routine they configured, and a Bot starting its own work would be the
 * loop every agent system eventually grows. Editing is limited to the cards it wrote or that were
 * assigned to it, so one Bot cannot quietly rewrite another's plan for the week.
 *
 * NOT AN EXTERNAL ACTION. Writing a card changes nothing outside OpenBot, so these tools carry no
 * approval gate; the card records the Bot as its author, which is the trail that matters here.
 */
export function boardTools(options: {
  database: Database;
  store: Pick<
    BoardStore,
    | "cards"
    | "card"
    | "findByCode"
    | "create"
    | "update"
    | "archiveCard"
    | "get"
    | "assignees"
  >;
  ownerUserId: string;
  agentId: string;
  /** Company mode: the whole company board is in reach, not only the speaker's own cards. */
  company?: boolean;
}): GrantedTool[] {
  const { store, ownerUserId, agentId, database } = options;
  const company = options.company === true;

  /** The projects this Bot is in, read on every call so a roster change lands without a restart. */
  async function projectIds(): Promise<Set<string>> {
    const rows = await database
      .select({ projectId: projectAgents.projectId })
      .from(projectAgents)
      .where(eq(projectAgents.agentId, agentId));
    return new Set(rows.map((row) => row.projectId));
  }

  /** A project the Bot named has to be one it is in, and one that still exists. */
  async function checkedProject(projectId: string | null | undefined) {
    if (projectId === undefined || projectId === null) return projectId ?? null;
    const allowed = await projectIds();
    if (!allowed.has(projectId))
      throw new BoardScopeError("This Bot is not in that project.");
    const [project] = await database
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    if (!project) throw new BoardScopeError("This Bot is not in that project.");
    return projectId;
  }

  /** A card this Bot may change: in one of its projects, and written by it or assigned to it. */
  async function owned(ref: string) {
    const card = /^TUR-\d+$/i.test(ref.trim())
      ? await store.findByCode(ownerUserId, company, ref)
      : await store.card(ownerUserId, company, ref).catch(() => null);
    if (!card) throw new BoardItemNotFoundError();
    // A card filed in a project this Bot has left is out of reach even if it is still assigned to
    // it: the project's team is what the card belongs to, and the Bot is not on it any more.
    if (card.projectId !== null && !(await projectIds()).has(card.projectId))
      throw new BoardItemNotFoundError();
    if (card.createdByKind === "agent" && card.createdById === agentId)
      return card;
    if (card.assignee?.kind === "agent" && card.assignee.id === agentId)
      return card;
    // Same sentence as a card that is not there: the model has nothing to learn from the difference
    // and a screen cannot probe for another Bot's cards through it.
    throw new BoardItemNotFoundError();
  }

  const priority = z.enum(PRIORITIES as [string, ...string[]]);
  const status = z.enum(STATUSES as [string, ...string[]]);

  async function assigneeOf(input: {
    assignee?: string | null;
    assigneeKind?: "agent" | "person" | null;
    assigneeId?: string | null;
  }) {
    if (input.assigneeKind !== undefined || input.assigneeId !== undefined) {
      if (
        (input.assigneeKind ?? null) === null &&
        (input.assigneeId ?? null) === null
      )
        return null;
      if (!input.assigneeKind || !input.assigneeId)
        throw new BoardRefusedError(
          "Give both the kind and the id of the assignee, or neither.",
        );
      return { kind: input.assigneeKind, id: input.assigneeId };
    }
    const wanted = input.assignee?.trim();
    if (!wanted) return input.assignee === null ? null : undefined;
    const people = await store.assignees(ownerUserId, company);
    const found = people.find(
      (person) =>
        person.id === wanted ||
        person.name.trim().toLowerCase() === wanted.toLowerCase(),
    );
    if (!found)
      throw new BoardRefusedError(
        `There is nobody called "${wanted.slice(0, 60)}" to assign this to.`,
      );
    return { kind: found.kind, id: found.id };
  }

  function tool<T>(
    name: string,
    description: string,
    parameters: z.ZodType<T>,
    execute: (value: T) => Promise<unknown>,
  ): GrantedTool {
    return {
      name,
      ref: `board/${name}`,
      description,
      parameters,
      reads: name === "board_list" ? true : undefined,
      async execute(args) {
        const parsed = parameters.safeParse(args);
        if (!parsed.success)
          return `Refused. ${parsed.error.issues[0]?.message ?? "Invalid arguments."}`;
        try {
          return JSON.stringify(await execute(parsed.data));
        } catch (error) {
          if (
            error instanceof BoardItemNotFoundError ||
            error instanceof BoardRefusedError ||
            error instanceof BoardScopeError ||
            error instanceof BoardWorkingError ||
            error instanceof BoardAlreadyStartedError
          )
            return `Refused. ${error.message}`;
          throw error;
        }
      },
    } as GrantedTool;
  }

  return [
    tool(
      "board_list",
      "List the board cards of the person or company you are talking to, with their readable code " +
        "(TUR-17), column, assignee, due date, estimate and labels. Filter by status, assignee or " +
        "label. Pass a project id to read one project's cards; without one, every card this Bot is " +
        "allowed to see is returned, and a card in a project this Bot is not in is left out.",
      z
        .object({
          projectId: z.string().trim().min(1).optional(),
          status: status.optional(),
          assignee: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe("agent:<id>, person:<id>, or an id."),
          label: z.string().trim().min(1).optional(),
          q: z.string().trim().min(1).optional(),
        })
        .strict(),
      async ({ projectId, ...filters }) => {
        const allowed = await projectIds();
        const project = projectId
          ? ((await checkedProject(projectId)) ?? "all")
          : "all";
        const cards = await store.cards(ownerUserId, company, {
          project,
          ...filters,
        });
        return {
          cards: cards.filter(
            (card) => card.projectId === null || allowed.has(card.projectId),
          ),
        };
      },
    ),
    tool(
      "board_create",
      "Add a card to the board: what should be done, in which column, for whom. The card is written " +
        "in this Bot's name. A project id is only accepted when this Bot is in that project. The " +
        "assignee may be a name from the board's people and agents, or an explicit kind and id.",
      z
        .object({
          title: z.string().trim().min(1).max(MAX_TITLE),
          bodyMd: z.string().max(MAX_BODY).optional(),
          status: status.optional(),
          priority: priority.optional(),
          projectId: z.string().trim().min(1).optional(),
          assignee: z
            .string()
            .trim()
            .min(1)
            .nullable()
            .optional()
            .describe("A name from the board's assignees, or null."),
          assigneeKind: z.enum(["agent", "person"]).nullable().optional(),
          assigneeId: z.string().trim().min(1).nullable().optional(),
          labels: z.array(z.string().trim().min(1).max(24)).max(5).optional(),
          dueOn: z.string().trim().min(1).nullable().optional(),
          estimate: z.number().int().min(0).max(999).nullable().optional(),
        })
        .strict(),
      async ({ projectId, assignee, ...fields }) => {
        const project = await checkedProject(projectId);
        if (project && fields.assigneeKind === "agent" && fields.assigneeId) {
          const [member] = await database
            .select({ agentId: projectAgents.agentId })
            .from(projectAgents)
            .where(
              and(
                eq(projectAgents.projectId, project),
                eq(projectAgents.agentId, fields.assigneeId),
              ),
            )
            .limit(1);
          if (!member)
            throw new BoardScopeError("That agent is not in this project.");
        }
        const chosen = await assigneeOf({ assignee, ...fields });
        const item = await store.create({
          ownerUserId,
          title: fields.title,
          company,
          ...(fields.bodyMd !== undefined ? { bodyMd: fields.bodyMd } : {}),
          ...(fields.priority !== undefined
            ? { priority: fields.priority as never }
            : {}),
          ...(fields.status !== undefined
            ? { status: fields.status as never }
            : {}),
          ...(project ? { projectId: project } : {}),
          ...(chosen
            ? { assigneeKind: chosen.kind, assigneeId: chosen.id }
            : {}),
          ...(fields.labels !== undefined ? { labels: fields.labels } : {}),
          ...(fields.dueOn !== undefined ? { dueOn: fields.dueOn } : {}),
          ...(fields.estimate !== undefined
            ? { estimate: fields.estimate }
            : {}),
          createdByKind: "agent",
          createdById: agentId,
        });
        return { card: await store.card(ownerUserId, company, item.id) };
      },
    ),
    tool(
      "board_update",
      "Change a card this Bot wrote, or one assigned to it. The card may be named by its readable " +
        "code (TUR-17) or id. Change its column, title, body, priority, assignee, labels, due date, " +
        "estimate or place in the column. Moving to Done resolves the linked task; moving a card " +
        "whose agent is working back to Backlog or To do is refused.",
      z
        .object({
          id: z.string().trim().min(1).describe("TUR-17 or the card id."),
          title: z.string().trim().min(1).max(MAX_TITLE).optional(),
          bodyMd: z.string().max(MAX_BODY).optional(),
          status: status.optional(),
          priority: priority.optional(),
          position: z.number().int().min(0).optional(),
          projectId: z.string().trim().min(1).nullable().optional(),
          assignee: z.string().trim().min(1).nullable().optional(),
          assigneeKind: z.enum(["agent", "person"]).nullable().optional(),
          assigneeId: z.string().trim().min(1).nullable().optional(),
          labels: z.array(z.string().trim().min(1).max(24)).max(5).optional(),
          dueOn: z.string().trim().min(1).nullable().optional(),
          estimate: z.number().int().min(0).max(999).nullable().optional(),
        })
        .strict(),
      async ({ id, projectId, assignee, ...fields }) => {
        const card = await owned(id);
        const project =
          projectId === undefined ? undefined : await checkedProject(projectId);
        const chosen = await assigneeOf({ assignee, ...fields });
        const item = await store.update(ownerUserId, company, card.id, {
          ...(fields.title !== undefined ? { title: fields.title } : {}),
          ...(fields.bodyMd !== undefined ? { bodyMd: fields.bodyMd } : {}),
          ...(fields.position !== undefined
            ? { position: fields.position }
            : {}),
          ...(fields.labels !== undefined ? { labels: fields.labels } : {}),
          ...(fields.dueOn !== undefined ? { dueOn: fields.dueOn } : {}),
          ...(fields.estimate !== undefined
            ? { estimate: fields.estimate }
            : {}),
          ...(fields.priority !== undefined
            ? { priority: fields.priority as never }
            : {}),
          ...(fields.status !== undefined
            ? { status: fields.status as never }
            : {}),
          ...(project !== undefined ? { projectId: project } : {}),
          ...(chosen !== undefined
            ? {
                assigneeKind: chosen?.kind ?? null,
                assigneeId: chosen?.id ?? null,
              }
            : {}),
        });
        return { card: await store.card(ownerUserId, company, item.id) };
      },
    ),
    tool(
      "board_archive",
      "Archive a card this Bot wrote, or one assigned to it. Archiving takes it out of the board " +
        "without deleting it. Work that is done is marked done in its conversation.",
      z.object({ id: z.string().trim().min(1) }).strict(),
      async ({ id }) => {
        const card = await owned(id);
        return { card: await store.archiveCard(ownerUserId, company, card.id) };
      },
    ),
  ];
}
