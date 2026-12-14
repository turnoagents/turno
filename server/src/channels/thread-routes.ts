import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../auth/guards";
import { isReaction, type ReactionGroup, type Reactions } from "./reactions";
import type { ThreadIdentity } from "./thread-identity";

/**
 * A thread id for a conversation this deployment keeps no channel for.
 *
 * The direct Bot chat is CopilotKit's own component, and left to itself it generates an id in the
 * browser that says nothing about where the conversation came from. Minting it here puts those
 * threads in the same namespace as every channel's, so one project shared by two deployments can
 * still tell whose conversations are whose.
 *
 * Behind the session guard because a thread id is the name of somewhere a conversation will be
 * stored, and there is no reason for anybody signed out to be handed one.
 */

/**
 * Answers whether Intelligence still has a given thread for a given person.
 *
 * Two outcomes only, and deliberately not a third: `"known"` means the thread is there, `"unknown"`
 * means Intelligence has clearly said it is not. A check that failed to get either answer — a
 * timeout, a 5xx, a client that was never configured right — is not a value this type can hold; the
 * function that implements it throws instead, so `GET /:threadId` below can tell "this thread is
 * gone" from "this thread could not be checked" and answer 502 for the second rather than quietly
 * reporting it as gone.
 */
export type ThreadReader = (
  threadId: string,
  userId: string,
) => Promise<"known" | "unknown">;

/**
 * A UUID-shaped string, nothing more. Not the format `thread-identity.ts` mints — this route also
 * has to answer for a thread a *different* deployment minted, or one minted before this deployment
 * had a name, and `identity.owns` is false for both of those without either meaning the thread is
 * gone. The only question this route can honestly ask is Intelligence's own; the shape check exists
 * only to keep a string that could not possibly be a thread id from reaching Intelligence at all.
 */
const PLAUSIBLE_THREAD_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createThreadRoutes(
  identity: ThreadIdentity,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
  /**
   * Absent when this deployment has no way to ask Intelligence about a thread — no client, or a
   * caller that chose not to build one. `GET /:threadId` is then not registered at all, rather than
   * registered and answering 502 to everyone: a route that cannot possibly succeed should not exist.
   * `POST /mint` needs no reader and is unaffected either way.
   */
  readThread?: ThreadReader,
  /**
   * The emoji on a one-Bot conversation's messages (#474), and the pointer that says it is unread.
   *
   * Both are optional together: a deployment that has not wired them registers no such route at all,
   * which is every test older than them. Membership is not guessed here — `readThread` is the same
   * check the messages themselves go through, so a thread of another person is not found.
   */
  personal?: {
    reactions: Reactions;
    /** Whether a message id is one this conversation holds (#474 review). */
    messageExists: (
      conversation: { kind: "thread"; threadId: string },
      messageId: string,
    ) => Promise<boolean>;
    /** Move this person's read pointer to before a message, so the conversation reads as unread. */
    markUnreadFrom: (
      ownerUserId: string,
      threadId: string,
      messageId: string,
    ) => Promise<boolean>;
  },
) {
  const routes = new Hono<{ Variables: AppVariables }>();

  routes.post("/mint", requireUser, (context) =>
    context.json({ threadId: identity.mint() }),
  );

  if (readThread) {
    /*
     * What this buys the browser: proof, before it sends a single message, that a thread id it
     * remembers from last time is one Intelligence still has. If the answer is no, it can start a
     * fresh thread knowing there is provably nothing left in the old one to lose. Without this route
     * that is not what happens — the browser sends anyway, Intelligence silently starts a new, empty
     * thread under the remembered id, and the person is answered as though the conversation were new
     * with nothing on screen to say their history is gone.
     */
    routes.get("/:threadId", requireUser, async (context) => {
      const threadId = context.req.param("threadId");
      if (!PLAUSIBLE_THREAD_ID.test(threadId)) {
        return context.json({ error: "Not a thread id." }, 400);
      }

      try {
        const status = await readThread(threadId, context.var.actor.id);
        return context.json({ known: status === "known" });
      } catch {
        // The reader throws for everything short of a clean known/unknown answer, and what it threw
        // may name an upstream host or otherwise be unfit for a browser to see, so only its kind is
        // logged, not its content. The browser gets "the check failed", which is exactly as much as
        // it is owed: enough to know not to trust `known: false`, nothing that was not already true
        // before this request.
        console.error(
          JSON.stringify({
            type: "thread-status-check-failed",
            note: "Could not determine whether Intelligence still has this thread.",
          }),
        );
        return context.json({ error: "Could not check thread status." }, 502);
      }
    });
  }

  if (personal && readThread) {
    /*
     * THE MESSAGE MUST EXIST IN THIS CONVERSATION (#474 review). Without this the PUT accepted any id
     * at all — of any length, from any conversation — and wrote a row for it, which a later read
     * would then carry for ever. The id is bounded, and the message is looked for in the thread's own
     * stored runs before anything is written.
     */
    const messageInThread = async (threadId: string, messageId: string) =>
      messageId.length <= 160 &&
      (await personal.messageExists({ kind: "thread", threadId }, messageId));
    /*
     * A THREAD IS THE PERSON'S WHEN THE READER SAYS IT IS. `readThread` asks Intelligence for the
     * thread *as this user*, which is the same question the messages are answered through, so an id
     * from somebody else's conversation reads as not found — never as "exists but not yours", which
     * would tell a caller that the conversation is there.
     */
    const owns = async (threadId: string, userId: string) =>
      (await readThread(threadId, userId)) === "known";

    /*
     * EVERY REACTION IN THE CONVERSATION, in one read (#474).
     *
     * The transcript draws all of them on opening, so one query per message would be forty round
     * trips. Answered as a list because a map with arbitrary message ids as keys is awkward on the
     * wire and ambiguous when a message has none.
     */
    routes.get("/:threadId/reactions", requireUser, async (context) => {
      const threadId = context.req.param("threadId");
      if (!(await owns(threadId, context.var.actor.id)))
        return context.json({ error: "Thread not found." }, 404);
      const groups = await personal.reactions.forConversation(
        { kind: "thread", threadId },
        context.var.actor.id,
      );
      return context.json({
        reactions: [...groups].map(([messageId, reactions]) => ({
          messageId,
          reactions,
        })),
      });
    });

    routes.put(
      "/:threadId/messages/:messageId/reactions",
      requireUser,
      async (context) => {
        const threadId = context.req.param("threadId");
        const messageId = context.req.param("messageId");
        const body = (await context.req.json().catch(() => null)) as {
          emoji?: unknown;
        } | null;
        if (!isReaction(body?.emoji))
          return context.json(
            { error: "That is not one of the reactions." },
            400,
          );
        if (!(await owns(threadId, context.var.actor.id)))
          return context.json({ error: "Thread not found." }, 404);
        const conversation = { kind: "thread" as const, threadId };
        if (!(await messageInThread(threadId, messageId)))
          return context.json({ error: "That message is not here." }, 404);
        await personal.reactions.add({
          conversation,
          messageId,
          userId: context.var.actor.id,
          emoji: body.emoji,
        });
        return context.json(
          await chips(
            personal.reactions,
            conversation,
            messageId,
            context.var.actor.id,
          ),
        );
      },
    );

    routes.delete(
      "/:threadId/messages/:messageId/reactions/:emoji",
      requireUser,
      async (context) => {
        const threadId = context.req.param("threadId");
        const messageId = context.req.param("messageId");
        // Already decoded by the router: decoding it again turns a literal `%` into a thrown 500.
        const emoji = context.req.param("emoji");
        if (!isReaction(emoji))
          return context.json(
            { error: "That is not one of the reactions." },
            400,
          );
        if (!(await owns(threadId, context.var.actor.id)))
          return context.json({ error: "Thread not found." }, 404);
        const conversation = { kind: "thread" as const, threadId };
        if (!(await messageInThread(threadId, messageId)))
          return context.json({ error: "That message is not here." }, 404);
        await personal.reactions.remove({
          conversation,
          messageId,
          userId: context.var.actor.id,
          emoji,
        });
        return context.json(
          await chips(
            personal.reactions,
            conversation,
            messageId,
            context.var.actor.id,
          ),
        );
      },
    );

    /*
     * MARK UNREAD FROM A MESSAGE (#474). The dot is a pointer, so this moves it back to just before
     * the message the person picked. Answered 204: there is nothing to say beyond "it moved".
     */
    routes.post("/:threadId/unread", requireUser, async (context) => {
      const threadId = context.req.param("threadId");
      const body = (await context.req.json().catch(() => null)) as {
        messageId?: unknown;
      } | null;
      if (typeof body?.messageId !== "string" || !body.messageId)
        return context.json({ error: "A message id is required." }, 400);
      if (!(await owns(threadId, context.var.actor.id)))
        return context.json({ error: "Thread not found." }, 404);
      /*
       * A MESSAGE THAT IS NO LONGER HERE IS A 404, NOT A 500 (#474 review). The run it lived in may
       * have been pruned; the answer says so, and the screen tells the person rather than showing a
       * dot that will never appear.
       */
      const pointed = await personal.markUnreadFrom(
        context.var.actor.id,
        threadId,
        body.messageId,
      );
      if (!pointed)
        return context.json({ error: "That message is no longer here." }, 404);
      return context.body(null, 204);
    });
  }

  return routes;
}

/** One message's reactions as they now stand, which is what every reaction route answers with. */
async function chips(
  reactions: Reactions,
  conversation: { kind: "thread"; threadId: string },
  messageId: string,
  viewerId: string,
): Promise<{ messageId: string; reactions: ReactionGroup[] }> {
  const groups = await reactions.forConversation(conversation, viewerId, [
    messageId,
  ]);
  return { messageId, reactions: groups.get(messageId) ?? [] };
}
