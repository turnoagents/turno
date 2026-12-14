import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";
import { createPortal } from "react-dom";

/**
 * THE RIGHT END OF A CONVERSATION'S TOP BAR, FOR WHAT THE CONVERSATION BELOW KNOWS AND THE BAR DOES NOT.
 *
 * The CEO's rule (13/11): the model picker lives at the right end of the conversation's top bar, in
 * every state, never beside Send and never floating over the thread, where it covered the text. The
 * bar is drawn by the route, or by a skin's frame; the model's state (catalogue, the run's model,
 * saving) is read by `ChannelChat` far below both. Lifting it up would move the chat's queries out
 * of the component that owns them, so the bar publishes a place instead and the chat portals its
 * menu into it.
 *
 * TWO BARS CAN PUBLISH A PLACE, AND THE ONE ON SCREEN WINS. OpenBot's own look shows the route's
 * conversation header. The frame hides that header and shows one bar of its own above the page, so
 * its frame publishes a place with a higher `priority`, and the menu goes there.
 *
 * A screen with no provider (a test rendering the view alone) gets the menu drawn in place, so
 * nothing depends on the slot existing to be reachable.
 */
type Slot = {
  node: HTMLElement | null;
  register: (priority: number, node: HTMLElement | null) => void;
};

const ConversationHeaderSlotContext = createContext<Slot | null>(null);

export function ConversationHeaderSlotProvider({
  children,
}: {
  children: ReactNode;
}) {
  const [nodes, setNodes] = useState<ReadonlyMap<number, HTMLElement>>(
    () => new Map(),
  );
  const register = useCallback((priority: number, node: HTMLElement | null) => {
    setNodes((current) => {
      if ((current.get(priority) ?? null) === node) return current;
      const next = new Map(current);
      if (node) next.set(priority, node);
      else next.delete(priority);
      return next;
    });
  }, []);
  const value = useMemo(() => {
    let node: HTMLElement | null = null;
    let best = Number.NEGATIVE_INFINITY;
    for (const [priority, candidate] of nodes) {
      if (priority > best) {
        best = priority;
        node = candidate;
      }
    }
    return { node, register };
  }, [nodes, register]);
  return (
    <ConversationHeaderSlotContext.Provider value={value}>
      {children}
    </ConversationHeaderSlotContext.Provider>
  );
}

/**
 * Where a bar puts the slot: its last child, so the model is the bar's right end. Empty, it takes
 * no room. `priority` is for a skin's own bar, which replaces the route's (see above).
 */
export function ConversationHeaderEnd({
  className,
  priority = 0,
}: {
  className?: string;
  priority?: number;
}) {
  const slot = useContext(ConversationHeaderSlotContext);
  const register = slot?.register;
  const ref = useCallback(
    (node: HTMLElement | null) => register?.(priority, node),
    [register, priority],
  );
  return (
    <div
      className={className ?? "flex shrink-0 items-center empty:hidden"}
      data-slot="conversation-header-end"
      ref={ref}
    />
  );
}

/** Draw `children` in the top bar's slot when the screen has one, and in place when it does not. */
export function IntoConversationHeader({ children }: { children: ReactNode }) {
  const slot = useContext(ConversationHeaderSlotContext);
  if (!slot) return <>{children}</>;
  return slot.node ? createPortal(children, slot.node) : null;
}
