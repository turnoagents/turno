import { RoutinesScreen } from "@/components/routines/routines-screen";

/**
 * The page with no column and no address of its own, for the screens that draw it on its own (the
 * app-frame tests do). The route is the real one; this is the same screen with nowhere to put an
 * opened routine.
 */
export function RoutinesPage() {
  return <RoutinesScreen onSearchChange={() => undefined} search={{}} />;
}
