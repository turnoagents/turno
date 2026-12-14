import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { z } from "zod";
import type { Database } from "../db/client";
import type { BlobStore } from "./blob-store";
import type { DeliveredFile } from "./deliver";
import { deliverFile, FileDeliveryRefused } from "./deliver";
import { SharedFileRefused } from "./path-safety";
import { readShareFile, type ShareComputer } from "./share-source";

/**
 * `share_file`: the way a Bot delivers a file into the conversation it is answering in.
 *
 * WHY A TOOL AND NOT ONLY THE MARKER. A Hermes runtime prints `MEDIA:/path`, which the bridge turns
 * into a file — that works for a runtime that writes files to disk and prints. A built-in Bot has no
 * such convention, and a model told to "share the file" would otherwise paste a path into its answer
 * where it becomes a broken link. A tool gives the model one named, described way to do it, and the
 * server decides from there.
 *
 * WHAT THE MODEL CANNOT CHOOSE. The channel is the run's own, resolved from the thread it was
 * started in — never an argument. The owner is the person the run is for. The folders a file may come
 * from are this run's, not the model's. So the only thing the model contributes is a path it was
 * given, and every step after that refuses anything that is not a plain file inside those folders.
 *
 * NO APPROVAL GATE. Delivering a file the Bot already produced changes nothing outside OpenBot and
 * reaches nobody new: the file becomes visible to the people already in this conversation, which is
 * the audience of the answer it is attached to. The gate exists for actions with effects elsewhere.
 */

export type ShareContext = {
  database: Database;
  /** The conversation this run answers in, or null when the run is outside one. */
  channelId: string | null;
  /** The person the run is for: the uploader of the file, and the membership it is checked by. */
  ownerUserId: string;
  /**
   * The Bot answering this run, so the conversation's file list can attribute the file. The model
   * cannot choose it: it comes from the run the tool was built for.
   */
  agentId: string;
  /** Folders a delivered path may come from. Empty refuses every share. */
  roots: readonly string[];
  /** The seat the run acts for, when this deployment runs a computer. */
  computer?: ShareComputer;
  /**
   * The Bot's own profile folders, unchanged from `roots` when the deployment keeps them there.
   * See `readSharedFile`: a path under the Hermes profiles is only deliverable from these.
   */
  profileRoots?: readonly string[];
  /** O armazenamento dos bytes, quando a instalação usa um bucket. */
  store?: BlobStore;
  /** Called once per delivered file, so the assembly can put the part on the message. */
  onDelivered?: (file: DeliveredFile) => void;
};

/**
 * The tool for one run.
 *
 * `resolve` is called per INVOCATION rather than once at build: the channel is a property of the
 * thread, and the thread is fixed for the run, but resolving it here keeps a long run from holding
 * an answer that a membership change mid-turn has already made stale. It returns null when this run
 * is not in a conversation a file could be delivered to.
 */
export function shareFileTool(options: {
  resolve: () => Promise<ShareContext | null>;
}): GrantedTool {
  return {
    name: "share_file",
    /*
     * The ref is what the plugin store would call this by if it were an app's tool. It is not one:
     * this is the deployment's own, offered to every signed run. The name keeps the same
     * `server/tool` shape so audit rows and the door's listing read alike.
     */
    ref: "openbot/share_file",
    description:
      "Deliver a file you have produced into this conversation, so the person can open it in the " +
      "side panel. Pass the absolute path of a file inside your working folder, or the path of a " +
      "file in your computer workspace (relative to your working folder, or /workspace/...). Use " +
      "this instead of pasting a path or a link: a path written into your answer is not a file " +
      "they can open.",
    parameters: z.object({
      path: z
        .string()
        .min(1)
        .describe(
          "Absolute path of the file to deliver, inside your working folder or in your computer workspace (relative to it, or /workspace/...).",
        ),
    }),
    async execute(args: unknown): Promise<string> {
      const context = await options.resolve();
      if (!context)
        return "Refused. This run is not in a conversation a file could be shared into.";

      const { path } = z.object({ path: z.string().min(1) }).parse(args);
      let file: Awaited<ReturnType<typeof readShareFile>>;
      try {
        file = await readShareFile(
          {
            roots: context.roots,
            ...(context.profileRoots
              ? { profileRoots: context.profileRoots }
              : {}),
            ...(context.computer ? { computer: context.computer } : {}),
          },
          path,
        );
      } catch (error) {
        if (error instanceof SharedFileRefused)
          return `Refused. ${error.message}`;
        throw error;
      }

      try {
        const delivered = await deliverFile({
          database: context.database,
          channelId: context.channelId as string,
          ownerUserId: context.ownerUserId,
          name: file.name,
          bytes: file.bytes,
          agentId: context.agentId,
          store: context.store,
        });
        context.onDelivered?.(delivered);
        return `Shared '${delivered.name}' (${delivered.size} bytes) in this conversation. It appears as an attachment, so do not also paste its path.`;
      } catch (error) {
        if (error instanceof FileDeliveryRefused)
          return `Refused. ${error.message}`;
        throw error;
      }
    },
  };
}
