import { revendaDefinition } from "./revenda/definition";
import type { VerticalDefinition } from "./types";

/**
 * The vertical definitions this build ships.
 *
 * A composition root, deliberately separate from the registry: `verticals/index.ts` knows only
 * definitions as an interface, and a package with no `vertical.yaml` activates none of these. A
 * second vertical is added here and in its package; no core file names one.
 */
export function builtInVerticals(): readonly VerticalDefinition[] {
  return [revendaDefinition()];
}
