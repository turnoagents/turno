import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { type AppVariables, requireAdmin } from "./auth/guards";
import type { Edition } from "./edition";
import type { SoloBlockers, WorkspaceModeStore } from "./workspace-mode";

export function createWorkspaceModeRoutes(
  store: WorkspaceModeStore,
  edition: Edition,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
  onChanged?: (mode: "solo" | "company") => Promise<void>,
  /**
   * What a switch to Solo would strand. Absent (a test that does not care), the switch is not checked.
   */
  blockers?: SoloBlockers,
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.put("/", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    const parsed = z
      .strictObject({ mode: z.enum(["solo", "company"]) })
      .safeParse(await context.req.json().catch(() => null));
    if (!parsed.success)
      return context.json({ error: "invalid_workspace_mode" }, 400);
    if (edition === "personal" && parsed.data.mode !== "solo") {
      return context.json({ error: "personal_edition_fixed" }, 409);
    }
    /*
     * Solo keeps no screen for other people or for invitations, so a switch that would leave either
     * behind would also leave the administrator unable to remove them. The administrator alone is fine.
     */
    if (parsed.data.mode === "solo" && blockers) {
      const people = await blockers.activePeople();
      const invitations = await blockers.openInvitations();
      if (people > 1 || invitations > 0)
        return context.json(
          {
            error: "solo_has_people",
            // The number that stops the switch: other active people (the administrator counted too), or,
            // with none, the open invitations. `people` and `invitations` say both.
            count: people > 1 ? people : invitations,
            people,
            invitations,
            message:
              "Remova as outras pessoas e os convites antes de mudar para Solo.",
          },
          409,
        );
    }
    await store.set(parsed.data.mode, context.var.actor.id);
    await onChanged?.(parsed.data.mode);
    return context.json({ mode: await store.get() });
  });
  return routes;
}
