import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The same shape a profile's profile name has (see profile-name.ts). */
const PROFILE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/**
 * The API key this profile's Hermes gateway accepts at `/p/<profile>`: the `API_SERVER_KEY` the server
 * wrote into the profile's own `.env`. Undefined when the profile or its key is not there.
 */
export function profileApiKey(
  profilesHome: string,
  profile: string,
): string | undefined {
  if (!PROFILE.test(profile)) return undefined;
  let contents: string;
  try {
    contents = readFileSync(
      join(profilesHome, "profiles", profile, ".env"),
      "utf8",
    );
  } catch {
    return undefined;
  }
  const key = /^API_SERVER_KEY=(.+)$/m.exec(contents)?.[1]?.trim();
  return key || undefined;
}
