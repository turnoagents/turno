/**
 * Which Turno app is asking, and whether the server still serves it.
 *
 * Adapted from CopilotKit/OpenBot (MIT), `shared/client-version.ts` at commit `1e15cfe82`.
 * The upstream module also judges whether the server is too old for the app; Turno's first
 * version of the gate keeps only the app-too-old half, which is the one the research asked for.
 *
 * Every app sends `Turno-Client: <kind>/<version>` on every request. A server names the oldest
 * release it serves for a kind in `TURNO_MINIMUM_CLIENTS`; a client below it is refused with
 * `CLIENT_UPDATE_REQUIRED`. A request with no header is not one of our apps and passes.
 */

/** The request header an app names itself in. */
export const CLIENT_HEADER = "Turno-Client";

/** The apps that identify themselves here. A program of someone's own sends nothing. */
export const CLIENT_KINDS = ["web", "desktop", "mobile", "recorder"] as const;
export type ClientKind = (typeof CLIENT_KINDS)[number];

/** One app named in the header, with the version it says it is. */
export type NamedClient = { kind: ClientKind; version: string };

/** The oldest release served, by app. Absent means every release of that app is served. */
export type MinimumClients = Partial<Record<ClientKind, string>>;

/** The problem code a server answers an app below its minimum with. */
export const CLIENT_UPDATE_REQUIRED = "CLIENT_UPDATE_REQUIRED";

/** `<kind>/<version>`, as an app sends it. */
export function clientToken(kind: ClientKind, version: string): string {
  return `${kind}/${version}`;
}

/**
 * The OpenBot apps a header names, each with the version as written. The one reading of the header:
 * a list of `<kind>/<version>` separated by spaces, like a User-Agent (Turno Desktop adds its own
 * to the one its window's page sent), at most eight read. A token whose kind is not one of ours is
 * not read; the version is left as written here, for the caller to judge.
 */
export function clientTokens(
  value: string | null | undefined,
): { kind: ClientKind; written: string }[] {
  if (!value?.trim()) return [];
  const tokens: { kind: ClientKind; written: string }[] = [];
  for (const token of value.trim().split(/\s+/).slice(0, 8)) {
    const slash = token.indexOf("/");
    if (slash < 1) continue;
    const kind = token.slice(0, slash).toLowerCase();
    if (!(CLIENT_KINDS as readonly string[]).includes(kind)) continue;
    tokens.push({ kind: kind as ClientKind, written: token.slice(slash + 1) });
  }
  return tokens;
}

/**
 * The apps a header names with a release number, which is what a minimum is held against.
 * One whose version is not a release is not read.
 */
export function parseClientHeader(
  value: string | null | undefined,
): NamedClient[] {
  return clientTokens(value)
    .filter(({ written }) => isVersion(written))
    .map(({ kind, written }) => ({ kind, version: written }));
}

const VERSION =
  /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:-([0-9A-Za-z.-]{1,64}))?$/;

/** Whether `value` is a release number: `1.2.0`, `1.2.0-rc.1`, with or without a leading v. */
export function isVersion(value: unknown): value is string {
  return typeof value === "string" && VERSION.test(value);
}

/**
 * Release order, by semantic versioning's rules (semver.org, section 11): numbers first, and a
 * pre-release (`1.2.0-rc.1`) before its release. Undefined when either is not a release number.
 */
export function compareVersions(a: string, b: string): number | undefined {
  const left = VERSION.exec(a);
  const right = VERSION.exec(b);
  if (!left || !right) return undefined;
  for (const index of [1, 2, 3]) {
    const difference = Number(left[index]) - Number(right[index]);
    if (difference !== 0) return Math.sign(difference);
  }
  const [leftPre, rightPre] = [left[4], right[4]];
  if (leftPre === rightPre) return 0;
  if (leftPre === undefined) return 1;
  if (rightPre === undefined) return -1;
  const leftParts = leftPre.split(".");
  const rightParts = rightPre.split(".");
  for (let i = 0; i < Math.max(leftParts.length, rightParts.length); i++) {
    const l = leftParts[i];
    const r = rightParts[i];
    if (l === undefined) return -1;
    if (r === undefined) return 1;
    const ln = /^\d+$/.test(l) ? Number(l) : undefined;
    const rn = /^\d+$/.test(r) ? Number(r) : undefined;
    if (ln !== undefined && rn !== undefined) {
      if (ln !== rn) return Math.sign(ln - rn);
      continue;
    }
    if (ln !== undefined) return -1;
    if (rn !== undefined) return 1;
    if (l !== r) return l < r ? -1 : 1;
  }
  return 0;
}

/**
 * The minimums an operator wrote, as `web=1.2.0,desktop=1.3.0`. Blanks separate entries too, so
 * `web = 1.2.0` reads the same. An entry whose kind or version is not one we know is left out;
 * the server logs it once at boot rather than refusing every request over a typo.
 */
export function parseMinimumClients(
  value: string | null | undefined,
): MinimumClients {
  const minimums: MinimumClients = {};
  if (!value?.trim()) return minimums;
  for (const entry of value.replace(/\s*=\s*/g, "=").split(/[,\s]+/)) {
    const equals = entry.indexOf("=");
    if (equals < 1) continue;
    const kind = entry.slice(0, equals).trim().toLowerCase();
    const version = entry.slice(equals + 1).trim();
    if (!(CLIENT_KINDS as readonly string[]).includes(kind)) continue;
    if (!isVersion(version)) continue;
    minimums[kind as ClientKind] = version;
  }
  return minimums;
}

/** One app refused because it is older than the server serves. */
export type ClientVersionRefusal = {
  kind: ClientKind;
  version: string;
  minimumVersion: string;
};

/**
 * The first app in the header below its kind's minimum, or null when every named app is served.
 * A kind with no minimum is served, and a header naming no app is not an app we can judge.
 */
export function clientVersionRefusal(
  header: string | null | undefined,
  minimums: MinimumClients,
): ClientVersionRefusal | null {
  for (const client of parseClientHeader(header)) {
    const minimumVersion = minimums[client.kind];
    if (!minimumVersion) continue;
    const order = compareVersions(client.version, minimumVersion);
    if (order !== undefined && order < 0)
      return {
        kind: client.kind,
        version: client.version,
        minimumVersion,
      };
  }
  return null;
}
