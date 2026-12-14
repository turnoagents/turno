import {
  type AbstractAgent,
  type BaseEvent,
  Middleware,
  type RunAgentInput,
} from "@ag-ui/client";
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import { defer, from, type Observable, switchMap } from "rxjs";
import type { Database } from "../db/client";
import {
  attachments,
  channelMemberships,
  channels,
  intelligenceChannelMappings,
  projects,
} from "../db/schema";
import {
  buildConversationProjectTurnContext,
  MAX_PROJECT_FILE_LINES,
  MAX_PROJECT_FILES_CHARS,
  PROJECT_TOOL_READ_HINT,
  type RawProjectFileCandidate,
} from "./conversation-project";

/**
 * The instructions and short file index of the project a thread belongs to, read per run (#746).
 *
 * The thread is the only key every run path carries — a person's chat, a routine, a subagent — so the
 * lookup goes through the mapping that already joins a thread to its conversation and then to the
 * project. A scratch thread or an unlinked 1:1 conversation maps to no project and gets nothing
 * (`null`), so the very next turn after unlinking receives nothing.
 */
export type LoadProjectInstructions = (
  threadId: string,
) => Promise<string | null>;

/** Who is asking: the person's id and the role the session already resolved. */
export type ProjectReader = { id: string; role: string };

export function createProjectInstructionsStore(
  database: Database,
): (reader: ProjectReader) => LoadProjectInstructions {
  /*
   * THE READER IS PART OF THE QUESTION (#409, #746). The project's instructions and file metadata
   * are returned only for its owner, its members and administrators, and null otherwise.
   * File rows query ONLY `id`, `name`, `channelId`, and `sizeBytes` — NEVER `bytes` — bounded by
   * `MAX_PROJECT_FILE_LINES` and `MAX_PROJECT_FILES_CHARS`.
   */
  return (reader: ProjectReader) => async (threadId) => {
    const [row] = await database
      .select({
        projectId: projects.id,
        projectName: projects.name,
        instructions: projects.instructions,
      })
      .from(intelligenceChannelMappings)
      .innerJoin(
        channels,
        eq(channels.id, intelligenceChannelMappings.channelId),
      )
      .innerJoin(projects, eq(projects.id, channels.projectId))
      .where(
        and(
          eq(intelligenceChannelMappings.threadId, threadId),
          isNull(channels.deletedAt),
          or(
            reader.role === "admin" ? sql`true` : undefined,
            eq(projects.ownerUserId, reader.id),
            sql`exists (select 1 from project_members member where member.project_id = ${projects.id} and member.user_id = ${reader.id})`,
          ),
        ),
      )
      .limit(1);
    if (!row) return null;

    let files: RawProjectFileCandidate[] = [];
    try {
      const fileRows = await database
        .select({
          id: attachments.id,
          name: attachments.name,
          channelId: attachments.channelId,
          sizeBytes: attachments.sizeBytes,
        })
        .from(attachments)
        .innerJoin(channels, eq(channels.id, attachments.channelId))
        .innerJoin(
          channelMemberships,
          and(
            eq(channelMemberships.channelId, channels.id),
            eq(channelMemberships.userId, reader.id),
          ),
        )
        .where(
          and(
            eq(channels.projectId, row.projectId),
            isNull(channels.deletedAt),
            sql`${attachments.attachedAt} is not null`,
          ),
        )
        .orderBy(desc(attachments.attachedAt), desc(attachments.id))
        .limit(MAX_PROJECT_FILE_LINES + 1);
      files = fileRows.map((file) => ({
        name: file.name,
        path: file.id,
        sizeBytes: file.sizeBytes,
      }));
    } catch {
      files = [];
    }

    const built = buildConversationProjectTurnContext({
      projectId: row.projectId,
      projectName: row.projectName,
      instructions: row.instructions,
      files,
      maxFileLines: MAX_PROJECT_FILE_LINES,
      maxFileChars: MAX_PROJECT_FILES_CHARS,
    });
    return built?.formattedPromptBlock ?? null;
  };
}

const PROJECT_CONTEXT = "OpenBot project instructions";
const PROJECT_MESSAGE_ID = "openbot:project-instructions";

/**
 * Put the project's instructions and bounded file index in front of the run, beside the Bot's role
 * and the person's own (#746).
 */
export class ProjectInstructionsMiddleware extends Middleware {
  constructor(private readonly load: LoadProjectInstructions) {
    super();
  }

  run(input: RunAgentInput, next: AbstractAgent): Observable<BaseEvent> {
    return defer(() =>
      from(
        this.load(input.threadId).catch(() => {
          // A failed read costs a paragraph, not the conversation.
          console.error({ error: "project_instruction_read_failed" });
          return null;
        }),
      ),
    ).pipe(
      switchMap((raw) => {
        const trimmed = raw?.trim();
        const content = trimmed
          ? trimmed.includes("<project_instructions>") ||
            trimmed.includes("<project_files>")
            ? trimmed
            : [
                "<project_instructions>",
                trimmed,
                "</project_instructions>",
                "These are the instructions of the project this conversation belongs to. Your role decides what you are; the project decides how this work is done; the person's own instructions still decide how they want things and win where the two conflict.",
              ].join("\n")
          : null;
        return this.runNext(
          {
            ...input,
            messages: [
              ...(content
                ? [
                    {
                      id: PROJECT_MESSAGE_ID,
                      role: "system" as const,
                      content,
                    },
                  ]
                : []),
              ...input.messages.filter(
                (message) => message.id !== PROJECT_MESSAGE_ID,
              ),
            ],
            context: [
              ...input.context.filter(
                (entry) => entry.description !== PROJECT_CONTEXT,
              ),
              ...(content
                ? [{ description: PROJECT_CONTEXT, value: content }]
                : []),
            ],
          },
          next,
        );
      }),
    );
  }
}

export {
  buildConversationProjectTurnContext,
  MAX_PROJECT_FILE_LINES,
  MAX_PROJECT_FILES_CHARS,
  PROJECT_TOOL_READ_HINT,
};
