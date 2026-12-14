import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { BoardView } from "@/components/tasks/board/board-view";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import {
  type BoardFilters,
  emptyBoardFilters,
  readStoredHiddenStatuses,
  writeStoredHiddenStatuses,
} from "@/lib/board/filter";
import { useCardMotion } from "@/lib/board/use-card-motion";

function initialFilters(userId?: string | null): BoardFilters {
  /*
   * The phone opens on the list: the drawing has cards and pills, not five 196 px columns in a
   * 390 window. The desk keeps the board. This is the route's own first state; the person can
   * still switch with Quadro|Lista (#702).
   */
  const phone =
    typeof window !== "undefined" &&
    window.matchMedia("(max-width: 899px)").matches;
  return {
    ...emptyBoardFilters(),
    view: phone ? "list" : "board",
    hiddenStatuses: readStoredHiddenStatuses(userId),
  };
}

export function BoardPage() {
  const currentUser = useQuery(currentUserQueryOptions());
  const userId = currentUser.data?.id ?? null;
  // The page owns the filters so the page bar draws them; the board reads them (#337).
  const [filters, setFilters] = useState<BoardFilters>(() =>
    initialFilters(userId),
  );
  const loadedUserId = useRef<string | null>(userId);

  useEffect(() => {
    if (loadedUserId.current === userId) return;
    loadedUserId.current = userId;
    const stored = readStoredHiddenStatuses(userId);
    setFilters((previous) => ({ ...previous, hiddenStatuses: stored }));
  }, [userId]);

  const handleFiltersChange = (next: BoardFilters) => {
    setFilters(next);
    if (userId) {
      writeStoredHiddenStatuses(userId, next.hiddenStatuses);
    }
  };

  // The card the server moved is drawn by the Figma Motion board; see `use-card-motion`.
  useCardMotion();
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-slot="board-page">
      <BoardView filters={filters} onFiltersChange={handleFiltersChange} />
    </div>
  );
}
