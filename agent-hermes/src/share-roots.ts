import { join } from "node:path";
import { profileNameFor } from "./profile-name";

/**
 * The folders one Bot's Hermes runs may hand a file over from (`F1`).
 *
 * THE SAME THREE ROOTS THE SERVER COMPUTES, in `sharedFileRoots` (server/src/agents/hermes-profiles.ts).
 * Both halves check a delivered path against them and they must agree: the bridge refuses what is
 * outside so it does not read a secret into memory, and the server refuses again because it is the
 * one that stores the bytes. A parity test keeps the two lists identical, the way `profileNameFor`
 * already is.
 *
 * WHY THE WORKING FOLDER IS `work` AND NOT THE PROFILE DIRECTORY. The profile directory holds `.env`,
 * `config.yaml` and `profile.yaml` beside whatever the run writes. The denied-name rule refuses those
 * by name anyway; not including them in the root is the narrower shape of the same decision.
 *
 * WHY THE MEDIA CACHES ARE HERE. Hermes writes a tool's image to `cache/images` and its speech to
 * `cache/audio` under the active profile (`gateway/platforms/base.py`), and those are exactly the
 * paths a `MEDIA:` marker names for a picture or a recording. Without them the feature would refuse
 * the files it exists for.
 */
export function sharedFileRoots(input: {
  /** The Hermes home this deployment owns, as the profile's own root. */
  home: string;
  botId: string;
}): string[] {
  const profile = join(input.home, "profiles", profileNameFor(input.botId));
  return [
    join(profile, "work"),
    join(profile, "cache", "images"),
    join(profile, "cache", "audio"),
  ];
}
