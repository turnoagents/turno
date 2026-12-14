import { ne } from "drizzle-orm";
import type { Database } from "../db/client";
import { users } from "../db/schema";
import { DEV_ACTOR } from "./dev-actor";
import type { AuthenticatedActor } from "./guards";
import { mayGrantRole, RoleRefusedError, setRole } from "./roles";

/** Reconcile only an employee verified by the pinned authority; retain existing local history IDs. */
export function organizationUserStore(
  database: Database,
  /**
   * Whether accounts here are identities and not members (#448), and who the configuration names.
   *
   * This is the third writer of a role: an organization authority materializes a local user from its
   * own verdict, and `user.role` there is authority-supplied. With guest accounts on, that verdict
   * must not be able to make a guest a member of the workspace, so the grant goes through the same
   * gate as the other two. Refused loudly: this runs at sign-in, where a silent downgrade would
   * leave somebody signed in with no role and no explanation.
   */
  identityOnly = false,
  initialAdminEmails: readonly string[] = [],
) {
  return async (user: AuthenticatedActor) => {
    /*
     * REFUSED BEFORE THE ROW (#448). The check used to sit after the upsert, which created the user
     * and then threw: the refusal read as a failed sign-in while leaving a person behind, and the
     * next attempt would find them. Asking first means a refused guest writes nothing at all.
     */
    if (
      !mayGrantRole({
        email: user.email,
        identityOnly,
        initialAdminEmails,
      })
    )
      throw new RoleRefusedError();
    const [local] = await database
      .insert(users)
      .values({
        id: user.id,
        email: user.email,
        name: user.name,
        image: user.image,
      })
      .onConflictDoUpdate({
        target: users.email,
        setWhere: ne(users.id, DEV_ACTOR.id),
        set: {
          email: user.email,
          name: user.name,
          image: user.image,
          updatedAt: new Date(),
        },
      })
      .returning({ id: users.id });
    if (!local || local.id === DEV_ACTOR.id)
      throw new Error(
        "Organization sign-in cannot use the standalone account.",
      );
    await setRole(database, local.id, user.role);
    return { ...user, id: local.id };
  };
}
