import { createHash, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { readRunAssertion } from "../agents/callback-token";
import type { Database } from "../db/client";
import type { BlobStore } from "./blob-store";
import { channelOfThread } from "./channel-of-thread";
import type { DeliveredFile } from "./deliver";
import { deliverFile, FileDeliveryRefused } from "./deliver";
import { type SharedFile, SharedFileRefused } from "./path-safety";
import { readShareFile, type ShareComputer } from "./share-source";

/**
 * Where the Hermes bridge hands over a file a run produced (`F1`).
 *
 * WHY THIS ROUTE EXISTS AT ALL. The bridge runs beside Hermes and can read the paths Hermes prints,
 * but it holds no database and no storage: the conversation's files live in this server's
 * `attachments` table, owned by a channel and a person. So the bridge reads the bytes it was told
 * about and posts them here, and this route — which does hold the database — copies them into the
 * conversation exactly as `share_file` does for a built-in Bot. One storage path, one set of
 * membership rules, whichever engine produced the file.
 *
 * THE IDENTITY IS THE SAME TWO PARTS THE RUN JOURNAL USES. A static Bearer says the caller is this
 * deployment's bridge; the signed run assertion says WHICH person, Bot and conversation the file is
 * for. Neither is a field the bridge could invent: the assertion is signed with the deployment's key,
 * and `readRunAssertion` refuses one that has expired or been altered. A bridge that could choose the
 * channel would be a bridge that could drop a file into anybody's conversation.
 *
 * THE PATH IS CHECKED HERE TOO, which is the correction to the first version of this file. It used to
 * receive only bytes and a name, on the argument that the bridge had already read the file and so the
 * server had nothing left to judge. That was wrong in the way that matters: the marker comes from the
 * model's own text, so "the file the bridge read" is whatever a model could talk it into reading, and
 * a run that echoed `MEDIA:/proc/self/environ` would have delivered the server's own environment into
 * a conversation. The route now requires the path, resolves it against the roots of the Bot the
 * assertion names, and refuses what `share_file` would refuse.
 *
 * IT IS NOT A SESSION SURFACE. There is no `requireUser` here and no cookie path to it: the only
 * caller is the bridge, holding a secret the browser never sees. The routes a person uses to read the
 * result are in `files/routes.ts`, scoped by their membership.
 */

function hashed(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

function sameSecret(left: string, right: string): boolean {
  return timingSafeEqual(hashed(left), hashed(right));
}

function bearer(value: string | undefined): string {
  const header = value ?? "";
  return header.startsWith("Bearer ") ? header.slice(7).trim() : "";
}

/**
 * Told about a stored file, with the conversation AND the run's thread.
 *
 * Both are needed and neither is derivable from the other: the file belongs to a channel, and the
 * part that announces it belongs to the turn being written, which is keyed by the thread the
 * assertion names.
 */
export type DeliveredFileNotifier = (input: {
  channelId: string;
  threadId: string;
  file: DeliveredFile;
}) => void | Promise<void>;

export function createAgentFileRoutes(options: {
  database: Database;
  token: string;
  encryptionKey: string;
  /**
   * The folders a delivery may name, for the Bot the assertion is for.
   *
   * A function of the Bot id rather than a list, so the roots follow a profile rename or a new media
   * folder without this route knowing the layout — and, more importantly, so they come from the
   * SIGNED Bot rather than from anything the caller sends.
   */
  rootsFor: (botId: string) => readonly string[];
  /**
   * The run's computer seat, when this deployment has one (#494). The same source the tool uses:
   * a path in the computer workspace is read through the computer, never by a server root.
   */
  computerFor?: (
    botId: string,
    actorId: string,
  ) => Promise<ShareComputer | undefined>;
  /** O armazenamento de objetos, quando a instalação tem um. */
  store?: BlobStore;
  /**
   * Told about a file once it is stored, so the conversation can carry it on the message the run is
   * writing. Absent leaves the file readable but not announced; the caller that wires this always
   * passes one.
   */
  onDelivered?: DeliveredFileNotifier;
}): Hono {
  const routes = new Hono();

  routes.post("/", async (context) => {
    if (!sameSecret(bearer(context.req.header("authorization")), options.token))
      return context.json({ error: "Not this deployment's bridge." }, 401);

    /*
     * THE BODY IS THE FILE, AND THE MARKER DATA IS IN HEADERS.
     *
     * A JSON body carrying base64 would inflate a 50MB file by a third and hold two copies of it in
     * memory on both sides. An octet-stream body is the bytes, read once, and the facts the route
     * needs are small enough for headers. Strings are percent-encoded because a header cannot carry
     * an arbitrary byte sequence and a path or a name is one.
     */
    const run = context.req.header("x-openbot-run") ?? "";
    const threadId = context.req.header("x-openbot-thread") ?? "";
    const rawPath = context.req.header("x-openbot-path") ?? "";
    let reportedPath = "";
    try {
      reportedPath = decodeURIComponent(rawPath);
    } catch {
      return context.json({ error: "That delivery's path is not valid." }, 400);
    }
    if (!run || !threadId || !reportedPath)
      return context.json(
        {
          error: "A delivery needs a run, a thread and the path it came from.",
        },
        400,
      );

    const assertion = readRunAssertion(run, options.encryptionKey);
    if (!assertion)
      return context.json({ error: "That run assertion is not valid." }, 401);

    /*
     * The thread has to be the thread the assertion names. Without this, a valid assertion for one
     * conversation would let its holder deliver into another by changing one field — the signature
     * covers the thread, so comparing them is what makes that impossible.
     */
    if (assertion.threadId !== threadId)
      return context.json(
        { error: "That run is not in that conversation." },
        403,
      );

    /*
     * THE SERVER APPLIES THE SAME RULE `share_file` DOES, to the path the bridge names.
     *
     * The bridge refuses an outside path before it reads anything, and this repeats the decision here
     * on purpose: the bridge is the half that opens the file, so a bridge bug — or a future caller of
     * this route that is not the bridge — would otherwise be the only thing between a model's text
     * and a secret. `readSharedFile` resolves the real path, refuses symlinks that leave the roots,
     * and refuses a secret by name even inside one.
     */
    let resolved: SharedFile;
    try {
      const computer = await options
        .computerFor?.(assertion.botId, assertion.actorId)
        .catch(() => undefined);
      resolved = await readShareFile(
        {
          roots: options.rootsFor(assertion.botId),
          // The bridge's roots ARE the Bot's three profile folders (`sharedFileRoots` in app.ts).
          profileRoots: options.rootsFor(assertion.botId),
          ...(computer ? { computer } : {}),
        },
        reportedPath,
      );
    } catch (error) {
      if (
        error instanceof SharedFileRefused ||
        error instanceof FileDeliveryRefused
      )
        return context.json({ error: error.message }, 403);
      throw error;
    }

    const bytes = new Uint8Array(await context.req.arrayBuffer());
    if (bytes.byteLength === 0)
      return context.json({ error: "That delivery carried no file." }, 400);
    /*
     * THE BYTES HAVE TO BE THE FILE THE PATH NAMED, COMPARED IN FULL.
     *
     * A size check alone was not enough, and this is the second thing the review caught: two files of
     * the same length are trivially arranged, so a bridge — or anything else holding the token — could
     * name a harmless file, pass the length check, and store something else entirely. What gets
     * written must be what was examined.
     *
     * The comparison is made against the bytes the SERVER read, not against a second read of the
     * same path: the file may change between the check and the body arriving, and the copy that was
     * checked is the only one whose contents any rule above has seen.
     */
    if (
      bytes.byteLength !== resolved.bytes.byteLength ||
      Buffer.compare(Buffer.from(bytes), Buffer.from(resolved.bytes)) !== 0
    )
      return context.json(
        { error: "That delivery does not match the file it names." },
        400,
      );

    const channelId = await channelOfThread({
      database: options.database,
      actorId: assertion.actorId,
      threadId: assertion.threadId,
    });
    if (!channelId)
      return context.json(
        {
          error:
            "That run is not in a conversation a file could be delivered to.",
        },
        409,
      );

    try {
      const delivered = await deliverFile({
        database: options.database,
        store: options.store,
        channelId,
        ownerUserId: assertion.actorId,
        // The signed assertion says which Bot ran; the body cannot.
        agentId: assertion.botId,
        /*
         * The name from the path that was CHECKED, not the one a header claimed. They are the same
         * string in practice; taking it from the verified side means a mismatch cannot decide what
         * the person sees.
         */
        name: resolved.name,
        bytes,
      });
      await options.onDelivered?.({
        channelId,
        threadId: assertion.threadId,
        file: delivered,
      });
      return context.json(delivered, 201);
    } catch (error) {
      if (error instanceof FileDeliveryRefused)
        return context.json({ error: error.message }, 400);
      throw error;
    }
  });

  return routes;
}
