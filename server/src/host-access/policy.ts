/**
 * Whether this person may give a Bot a folder new (#551).
 *
 * Two gates, in order. `localComputer` and `useBots` already decide whether the person may use a
 * computer at all; the company switch `membersCanGrantFolders` is the narrower decision the admin
 * makes on the Folders page. The personal edition and a Solo workspace have no company policy, so
 * they stay open; the switch only narrows a company.
 *
 * Read per request: an admin turning the switch off applies to the next chooser, not to the next
 * restart. A failed read fails closed, like every capability gate.
 */
import type { Edition } from "../edition";
import { currentEdition } from "../edition";
import type { WorkspaceMode } from "../workspace-mode";

export type FolderGrantRefusal =
  | "admin"
  | "use_bots"
  | "local_computer"
  | "unavailable";

export type FolderGrantPolicy = {
  allowed: boolean;
  reason: FolderGrantRefusal | null;
};

export type FolderGrantPolicyDeps = {
  /** The stored company switch; absent in a deployment that does not have it yet reads true. */
  settings: () => Promise<{ membersCanGrantFolders: boolean }>;
  capability: (
    actorId: string,
    capability: "useBots" | "localComputer",
  ) => Promise<boolean>;
  workspaceMode: () => Promise<WorkspaceMode>;
  /** Defaults to the process edition; a test can pin it. */
  edition?: () => Edition;
};

const OPEN: FolderGrantPolicy = { allowed: true, reason: null };

/** The sentence a refused member reads. The route turns it into `{ error }`. */
export function folderGrantRefusal(reason: FolderGrantRefusal): string {
  switch (reason) {
    case "admin":
      return "An admin has turned off folder approval for members. Folders already approved keep working; ask an admin to turn it back on.";
    case "use_bots":
      return 'An admin has turned off "Use Bots" for you, so that wasn\'t done.';
    case "local_computer":
      return 'An admin has turned off "Local computer access" for you, so that wasn\'t done.';
    case "unavailable":
      return "The company's folder policy could not be read, so that wasn't done.";
  }
}

export function createFolderGrantPolicy(deps: FolderGrantPolicyDeps) {
  const edition = deps.edition ?? currentEdition;
  return async (actorId: string): Promise<FolderGrantPolicy> => {
    if (edition() === "personal") return OPEN;
    try {
      if ((await deps.workspaceMode()) === "solo") return OPEN;
      const settings = await deps.settings();
      if (!settings.membersCanGrantFolders)
        return { allowed: false, reason: "admin" };
      if (!(await deps.capability(actorId, "useBots")))
        return { allowed: false, reason: "use_bots" };
      if (!(await deps.capability(actorId, "localComputer")))
        return { allowed: false, reason: "local_computer" };
      return OPEN;
    } catch {
      return { allowed: false, reason: "unavailable" };
    }
  };
}
