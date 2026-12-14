// Adapted from CopilotKit/OpenBot, PR #3830 and PR #3843 (MIT).
// See THIRD_PARTY_NOTICES.md and LICENSE-MIT-COPILOTKIT.

/**
 * Other refs that name the same action as a shipped skill's first-party ref,
 * when the deployment connects that app through a broker (Composio or Arcade)
 * instead of the built-in OAuth connector.
 *
 * Keys are `<serverId>/<toolName>` refs declared in `examples/ * /skills.yaml`.
 * Every broker in `BROKER_ID_PREFIXES` has its own column in `APP_TOOLS` so
 * adding a new broker fails typecheck until every shipped tool names its
 * equivalent (or explicitly marks `[]`).
 */

/** Prefix each broker puts on its server ids (`composio-<slug>`, `arcade-<slug>`). */
const BROKER_ID_PREFIXES = {
  composio: "composio-",
  arcade: "arcade-",
} as const;

type Broker = keyof typeof BROKER_ID_PREFIXES;

/** Broker tool names for one first-party app action, per broker. */
type BrokerNames = Record<Broker, readonly string[]>;

/**
 * Shipped first-party app tool refs and their brokered equivalents.
 *
 * - Composio uses `<composio-app>/<ACTION_NAME>`.
 * - Arcade uses `<arcade-Toolkit>/<ActionName>` (case-sensitive).
 */
const APP_TOOLS: Record<string, BrokerNames> = {
  "google-drive/search_files": {
    composio: [
      "composio-googledrive/GOOGLEDRIVE_FIND_FILE",
      "composio-googledrive/GOOGLEDRIVE_LIST_FILES",
    ],
    arcade: ["arcade-GoogleDrive/SearchFiles"],
  },
  "google-drive/list_recent_files": {
    composio: ["composio-googledrive/GOOGLEDRIVE_LIST_FILES"],
    arcade: ["arcade-GoogleDrive/ListFiles"],
  },
  "google-drive/get_file_metadata": {
    composio: ["composio-googledrive/GOOGLEDRIVE_GET_FILE_METADATA"],
    arcade: ["arcade-GoogleDrive/GetFileMetadata"],
  },
  "google-drive/read_file_content": {
    composio: [
      "composio-googledrive/GOOGLEDRIVE_GET_FILE_CONTENT",
      "composio-googledrive/GOOGLEDRIVE_DOWNLOAD_FILE",
    ],
    arcade: [
      "arcade-GoogleDrive/GetFileContent",
      "arcade-GoogleDrive/DownloadFile",
    ],
  },
  "notion/notion-search": {
    composio: [
      "composio-notion/NOTION_SEARCH_NOTION_PAGE",
      "composio-notion/NOTION_QUERY_DATABASE",
    ],
    arcade: [
      "arcade-NotionToolkit/SearchByTitle",
      "arcade-Notion/SearchByTitle",
    ],
  },
  "notion/notion-fetch": {
    composio: [
      "composio-notion/NOTION_FETCH_DATA",
      "composio-notion/NOTION_FETCH_ROW",
      "composio-notion/NOTION_GET_PAGE_CONTENT",
    ],
    arcade: [
      "arcade-NotionToolkit/GetPageContentById",
      "arcade-Notion/GetPageContentById",
    ],
  },
};

/** Flattened lookup: first-party ref -> all brokered alias refs across every broker. */
const APP_TOOL_ALIASES: Readonly<Record<string, readonly string[]>> =
  Object.fromEntries(
    Object.entries(APP_TOOLS).map(([ref, byBroker]) => [
      ref,
      Object.values(byBroker).flat(),
    ]),
  );

/**
 * Every ref that stands for `ref`: `ref` itself plus any brokered aliases
 * registered for it in `APP_TOOL_ALIASES`.
 */
export function toolNamesOf(ref: string): readonly string[] {
  const aliases = APP_TOOL_ALIASES[ref];
  return aliases ? [ref, ...aliases] : [ref];
}

/**
 * Whether a granted/offered tool `held` satisfies a skill's `declared` ref —
 * either by exact ref match or because `held` is a registered broker alias for
 * `declared` (same app and same action).
 */
export function isDeclaredTool(declared: string, held: string): boolean {
  if (declared === held) return true;
  return APP_TOOL_ALIASES[declared]?.includes(held) ?? false;
}
