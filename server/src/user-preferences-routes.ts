import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { delegatedRoutineRequireApprovalInSnapshot } from "./admin/controls";
import type { AppVariables } from "./auth/guards";
import type { UserPreferencesStore } from "./user-preferences";

/*
 * Each preference is optional so one control can save its own without restating the others, and
 * the merge in Postgres keeps the rest. Strict, so an unknown key is refused rather than stored, and
 * at least one key, so an empty body is a mistake rather than a no-op write.
 */
const preferencesPatch = z
  .strictObject({
    messageListEmphasis: z.enum(["agent", "thread"]).optional(),
    selfHostBannerDismissed: z.boolean().optional(),
    narration: z.enum(["on", "off"]).optional(),
    /** The look's key, which builds before #397 saved. Accepted and ignored. */
    skin: z.string().max(64).optional(),
    proactive: z.enum(["on", "off"]).optional(),
    // Whether an agent's revision of one of this person's skills waits for them (`SKILL-AUTO`).
    skillsReviseRequiresApproval: z.boolean().optional(),
    delegatedRoutineRequiresApproval: z.boolean().optional(),
    /*
     * The person's own opt-in for keeping learning evidence (`LEARN-LOOP`). Here and nowhere else:
     * there is no administrative route that sets it for somebody, which is what "an admin cannot turn
     * it on over their head" means in practice.
     */
    learningSignalsOptIn: z.boolean().optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0);

export function userPreferencesRoutes(
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
  store?: UserPreferencesStore,
) {
  const app = new Hono<{ Variables: AppVariables }>();
  app.use("*", requireUser);
  app.get("/delegated-routine-policy", (context) =>
    context.json({ required: delegatedRoutineRequireApprovalInSnapshot() }),
  );
  app.get("/", async (context) => {
    if (!store)
      return context.json(
        { error: "User preferences are not available." },
        503,
      );
    return context.json({
      preferences: await store.read(context.var.actor.id),
    });
  });
  app.patch("/", async (context) => {
    if (!store)
      return context.json(
        { error: "User preferences are not available." },
        503,
      );
    const parsed = preferencesPatch.safeParse(
      await context.req.json().catch(() => undefined),
    );
    if (!parsed.success) {
      return context.json(
        {
          error:
            "Choose agent or thread for message list emphasis, true or false for the self-host banner, on or off for narration or check-ins, and true or false for skill revisions that wait for you.",
        },
        400,
      );
    }
    /*
     * THE OLD LOOK'S KEY IS READ AND DROPPED (#397). It is here so an older desktop app's save is
     * not refused over a preference this build no longer has; passing it on would write a key back
     * into the row that nothing reads.
     */
    const { skin: _oldLook, ...preferences } = parsed.data;
    return context.json({
      preferences: await store.patch(context.var.actor.id, preferences),
    });
  });
  return app;
}
