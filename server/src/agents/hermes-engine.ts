/**
 * Whether a Bot runs on the Hermes engine. An explicit `engine` marker in its configuration decides;
 * a Bot without one, made before the marker existed, is Hermes when its endpoint is the managed
 * Hermes bridge. Other remote agents (LangGraph and the rest) are never Hermes Bots.
 */
export function runsOnHermes(
  configuration: unknown,
  managedEndpoint: string | undefined,
): boolean {
  if (!configuration || typeof configuration !== "object") return false;
  const { engine, endpoint } = configuration as {
    engine?: unknown;
    endpoint?: unknown;
  };
  if (typeof engine === "string") return engine === "hermes";
  return (
    managedEndpoint !== undefined &&
    typeof endpoint === "string" &&
    endpoint === managedEndpoint
  );
}
