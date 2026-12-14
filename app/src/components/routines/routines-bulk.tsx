import { IconPlayerPause, IconPlayerPlay } from "@tabler/icons-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { undoToast } from "@/components/ui/undo-toast";
import i18n from "@/i18n";
import { setRoutineEnabled } from "@/lib/routines/mutations";
import {
  type RoutineRecord,
  routineKeys,
  routinesQueryOptions,
} from "@/lib/routines/queries";
import { registerUndo, unregisterUndo } from "@/lib/routines/undo";

/**
 * Pause all / Resume all for the routines list shown (#611).
 *
 * "Pause all" turns off every routine that is on in the list, without asking, and says how many it
 * paused in a toast with Undo. "Resume all" then turns back on only the ones that action paused and
 * that are still off: one that was already paused stays off, and one the person switches by hand
 * leaves the set for good. Each list keeps its own set (the whole page, or one Bot's routines), in
 * `sessionStorage`, so leaving the page and coming back still offers Resume all.
 *
 * There is no batch route on the server (#611): each routine keeps its own `PUT .../enabled`, which
 * is the same call its switch makes, with four in flight at a time. A refusal stops the queue there;
 * only the ones actually turned off are remembered and offered on Undo.
 */
export const ROUTINE_BULK_CONCURRENCY = 4;

function storageKey(agentId: string | undefined): string {
  return `openbot.routines.paused-by-all.${agentId ?? "all"}`;
}

function readPausedByAll(agentId: string | undefined): string[] {
  try {
    if (typeof sessionStorage === "undefined") return [];
    const ids: unknown = JSON.parse(
      sessionStorage.getItem(storageKey(agentId)) ?? "[]",
    );
    return Array.isArray(ids)
      ? ids.filter((id): id is string => typeof id === "string")
      : [];
  } catch {
    return [];
  }
}

function writePausedByAll(
  agentId: string | undefined,
  ids: readonly string[],
): void {
  try {
    if (typeof sessionStorage === "undefined") return;
    if (ids.length) {
      sessionStorage.setItem(storageKey(agentId), JSON.stringify(ids));
    } else {
      sessionStorage.removeItem(storageKey(agentId));
    }
  } catch {
    // No storage: the set still lives for as long as this page is open.
  }
}

type Offer = "pause" | "resume" | null;

type RoutinesBulkValue = {
  /** Null when the list does not need the button: fewer than two routines, or nothing to act on. */
  offer: Offer;
  /** How many rows the button would act on, and whether a filter is narrowing the list. */
  count: number;
  filtered: boolean;
  busy: boolean;
  error: string | null;
  run: () => void;
  /** A routine switched by hand is the person's again, never resumed by the bulk action. */
  forget: (id: string) => void;
  /** The rows the list is showing, so a filtered action touches only those (#697 r2). */
  setVisible: (ids: readonly string[], filtered: boolean) => void;
};

const RoutinesBulkContext = createContext<RoutinesBulkValue | null>(null);

export function useRoutinesBulk(): RoutinesBulkValue | null {
  return useContext(RoutinesBulkContext);
}

/** The rows the bulk action may touch: the list shown, never one hidden by a Bot's own page. */
function rowsFor(
  routines: readonly RoutineRecord[],
  agentId: string | undefined,
  visible: { ids: readonly string[]; filtered: boolean } | null,
): RoutineRecord[] {
  return routines.filter(
    (routine) =>
      (agentId === undefined || routine.agentId === agentId) &&
      (visible === null || visible.ids.includes(routine.id)),
  );
}

function offerFor(
  rows: readonly RoutineRecord[],
  paused: readonly string[],
  resumeWhenAllPaused: boolean,
  filtered: boolean,
): Offer {
  // One row under a filter is still "pause these 1"; the unfiltered list keeps the old rule that a
  // single routine is the row's own switch, not a bulk action.
  if (rows.length < (filtered ? 1 : 2)) return null;
  if (rows.some((row) => !row.enabled && paused.includes(row.id)))
    return "resume";
  // The CEO's new tab: when everything is off, the button is still the way back, even if hand
  // switches turned them off rather than this action.
  if (resumeWhenAllPaused && rows.every((row) => !row.enabled)) return "resume";
  return rows.some((row) => row.enabled) ? "pause" : null;
}

function failureText(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

export function RoutinesBulkProvider({
  agentId,
  children,
  resumeWhenAllPaused = false,
}: {
  agentId?: string;
  children: ReactNode;
  /**
   * Offer Resume all when every routine in the list is paused, whoever paused it. The Routines tab
   * asks for this (CEO, 04/12); a Bot's own list keeps the conservative rule it had.
   */
  resumeWhenAllPaused?: boolean;
}) {
  const queryClient = useQueryClient();
  const routines = useQuery(routinesQueryOptions());
  const [paused, setPaused] = useState<string[]>(() =>
    readPausedByAll(agentId),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [seen, setSeen] = useState<{
    ids: readonly string[];
    filtered: boolean;
  } | null>(null);
  const busyRef = useRef(false);
  const lastRun = useRef<{ at: number; offer: Offer }>({ at: 0, offer: null });

  useEffect(() => {
    setPaused(readPausedByAll(agentId));
    setError(null);
  }, [agentId]);

  // The shortcut is this screen's: leaving it takes the offer with it.
  useEffect(() => () => unregisterUndo("bulk:pause"), []);

  const rows = useMemo(
    () => rowsFor(routines.data?.routines ?? [], agentId, seen),
    [agentId, routines.data, seen],
  );
  const latest = useRef({ rows, paused });
  latest.current = { rows, paused };
  const setVisible = useCallback(
    (ids: readonly string[], filtered: boolean) => {
      setSeen((current) =>
        current !== null &&
        current.filtered === filtered &&
        current.ids.length === ids.length &&
        current.ids.every((id, index) => id === ids[index])
          ? current
          : { ids: [...ids], filtered },
      );
    },
    [],
  );

  const remember = useCallback(
    (ids: readonly string[]) => {
      setPaused([...ids]);
      writePausedByAll(agentId, ids);
    },
    [agentId],
  );

  const apply = useCallback(
    async (
      targets: readonly RoutineRecord[],
      enabled: boolean,
    ): Promise<{
      changed: string[];
      failed: string[];
      failure: unknown;
    }> => {
      const queue = [...targets];
      const changed: string[] = [];
      let failure: unknown = null;
      const worker = async () => {
        while (queue.length && !failure) {
          const routine = queue.shift();
          if (!routine) return;
          try {
            await setRoutineEnabled(routine.id, enabled);
            changed.push(routine.id);
          } catch (reason) {
            failure = reason;
            return;
          }
        }
      };
      await Promise.all(
        Array.from(
          { length: Math.min(ROUTINE_BULK_CONCURRENCY, queue.length) },
          () => worker(),
        ),
      );
      return {
        changed,
        failed: targets
          .filter((routine) => !changed.includes(routine.id))
          .map((routine) => routine.id),
        failure,
      };
    },
    [],
  );

  const refresh = useCallback(
    () => queryClient.invalidateQueries({ queryKey: routineKeys.all }),
    [queryClient],
  );

  const resumeIds = useCallback(
    async (ids: readonly string[]) => {
      if (busyRef.current) return;
      const targets = latest.current.rows.filter(
        (routine) => !routine.enabled && ids.includes(routine.id),
      );
      if (!targets.length) {
        remember(latest.current.paused.filter((id) => !ids.includes(id)));
        return;
      }
      busyRef.current = true;
      setBusy(true);
      setError(null);
      try {
        const { changed, failure } = await apply(targets, true);
        const changedIds = new Set(changed);
        remember(latest.current.paused.filter((id) => !changedIds.has(id)));
        if (failure) setError(failureText(failure));
        await refresh();
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [apply, refresh, remember],
  );

  /** Pauses `targets`; a refusal keeps the successful ones in the set and offers Retry for the rest. */
  const pauseTargets = async (targets: readonly RoutineRecord[]) => {
    if (busyRef.current || !targets.length) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const { changed, failed, failure } = await apply(targets, false);
      if (changed.length) {
        remember([...new Set([...latest.current.paused, ...changed])]);
      }
      const failedRows = targets.filter((routine) =>
        failed.includes(routine.id),
      );
      if (failedRows.length) {
        if (failure) setError(failureText(failure));
        const pausedPart = i18n.t("{{paused}} of {{total}} routines paused", {
          paused: changed.length,
          total: targets.length,
        });
        const failedPart =
          failedRows.length === 1
            ? i18n.t("1 did not pause")
            : i18n.t("{{count}} did not pause", {
                count: failedRows.length,
              });
        const id = toast.add({
          title: `${pausedPart}; ${failedPart}`,
          type: "warning",
          timeout: 0,
          actionProps: {
            children: i18n.t("Retry"),
            onClick: () => {
              toast.close(id);
              void pauseTargets(failedRows);
            },
          },
        });
      } else if (changed.length) {
        const title =
          changed.length === 1
            ? i18n.t("1 routine paused")
            : i18n.t("{{count}} routines paused", { count: changed.length });
        let closed = false;
        const undoPause = () => {
          if (closed) return;
          closed = true;
          undoToast.close(id);
          unregisterUndo("bulk:pause");
          void resumeIds(changed);
        };
        const id = undoToast.add({
          title,
          timeout: 8_000,
          actionProps: { onClick: undoPause },
        });
        registerUndo("bulk:pause", undoPause);
        // The offer ends with the toast; a shortcut minutes later must not resume anything.
        setTimeout(() => unregisterUndo("bulk:pause"), 8_000);
      }
      await refresh();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const run = async () => {
    if (busyRef.current) return;
    const current = latest.current.rows;
    const offer = offerFor(
      current,
      latest.current.paused,
      resumeWhenAllPaused,
      seen?.filtered === true,
    );
    /*
     * A DOUBLE CLICK IS ONE ACTION (#697 r2), but Pause followed by Resume is two: only a repeat of
     * the same offer inside a second is dropped, never the opposite action.
     */
    const now = Date.now();
    if (lastRun.current.offer === offer && now - lastRun.current.at < 900)
      return;
    lastRun.current = { at: now, offer };

    if (offer === "resume") {
      const ids =
        resumeWhenAllPaused &&
        !current.some(
          (row) => !row.enabled && latest.current.paused.includes(row.id),
        )
          ? current.filter((row) => !row.enabled).map((row) => row.id)
          : latest.current.paused;
      await resumeIds(ids);
      return;
    }
    if (offer !== "pause") return;
    await pauseTargets(current.filter((routine) => routine.enabled));
  };

  const forget = useCallback(
    (id: string) => {
      if (!latest.current.paused.includes(id)) return;
      remember(latest.current.paused.filter((kept) => kept !== id));
    },
    [remember],
  );

  const value: RoutinesBulkValue = {
    offer: offerFor(rows, paused, resumeWhenAllPaused, seen?.filtered === true),
    count: rows.length,
    filtered: seen?.filtered === true,

    busy,
    error,
    run: () => void run(),
    forget,
    setVisible,
  };
  return (
    <RoutinesBulkContext.Provider value={value}>
      {children}
    </RoutinesBulkContext.Provider>
  );
}

export function RoutinesBulkButton() {
  const { t } = useTranslation();
  const bulk = useRoutinesBulk();
  if (!bulk?.offer) return null;
  const label = bulk.filtered
    ? t(
        bulk.offer === "pause"
          ? "Pause these {{count}}"
          : "Resume these {{count}}",
        {
          count: bulk.count,
        },
      )
    : t(bulk.offer === "pause" ? "Pause all" : "Resume all");
  return (
    <Button
      aria-label={label}
      className="shrink-0"
      disabled={bulk.busy}
      onClick={bulk.run}
      size="sm"
      title={label}
      type="button"
      variant="outline"
    >
      {bulk.offer === "pause" ? <IconPlayerPause /> : <IconPlayerPlay />}
      {/* At 390 the bar has no room for the words; the icon and the accessible name keep it whole. */}
      <span className="max-sm:hidden">{label}</span>
    </Button>
  );
}
