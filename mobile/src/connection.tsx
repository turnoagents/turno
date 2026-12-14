import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { type AuthClient, clientFor } from "./auth";
import {
  forgetServerAddress,
  savedServerAddress,
  saveServerAddress,
} from "./server";

/**
 * THE ADDRESS, THE CLIENT AND WHO IS SIGNED IN, shared by every screen (`MOBILE-APP` #122).
 *
 * Three things that used to be module constants are now read once and handed down: the address the
 * person chose, the sign-in client made for it, and the session that client holds. `null` while the
 * address is still being read; `address: null` once read means nobody has chosen one yet, which is
 * when the app shows the connect screen.
 *
 * THE SESSION IS READ HERE, NOT IN EACH SCREEN. `useSession` belongs to a client and calling it
 * conditionally breaks the rules of hooks, so the one component that always has a client reads it,
 * and screens read the answer from here.
 */
export type SignedIn = {
  name: string | null;
  email: string;
  userId: string;
};

export type Session = {
  address: string | null;
  client: AuthClient | null;
  /** True until the stored address has been read. */
  loading: boolean;
  /** Nobody signed in, or not known yet. */
  user: SignedIn | null;
  /** True while the session is being read for the first time. */
  pending: boolean;
  setAddress: (input: string) => Promise<void>;
  clearAddress: () => Promise<void>;
};

const ConnectionContext = createContext<Session | null>(null);

/**
 * THE SAME CLIENT OUTSIDE REACT. `api()` is called from handlers and from module code that cannot
 * take a hook, and every screen already sits under the provider. It is set while the provider
 * renders, which happens before any screen does, so a screen never reads a stale address.
 */
let shared: { address: string | null; client: AuthClient | null } = {
  address: null,
  client: null,
};

export function currentConnection() {
  return shared;
}

/**
 * The session, read once by the one component that has a client. A separate component on purpose:
 * it mounts only when there is a client, so the hook is never called conditionally.
 */
function SessionReader({
  client,
  onSession,
}: {
  client: AuthClient;
  onSession: (session: { user: Session["user"]; pending: boolean }) => void;
}) {
  const { data, isPending } = client.useSession();
  const user = data?.user
    ? {
        name: data.user.name ?? null,
        email: data.user.email,
        userId: data.user.id,
      }
    : null;
  const id = user?.userId ?? null;
  const name = user?.name ?? null;
  const email = user?.email ?? null;
  /*
   * The session is reported when the IDENTITY changes, not on every render: `useSession` hands back a
   * new object each time, and a parent that stored it would re-render this reader for ever.
   */
  useEffect(() => {
    onSession({
      user: id && email ? { name, email, userId: id } : null,
      pending: isPending,
    });
  }, [id, name, email, isPending, onSession]);
  return null;
}

export function ConnectionProvider({ children }: { children: ReactNode }) {
  const [address, setAddressState] = useState<string | null>(null);
  /*
   * THE CLIENT IS HELD IN AN OBJECT, NOT IN STATE DIRECTLY. It is a callable Proxy — the auth client
   * is a function whose properties are the routes — and `setState` treats a function argument as an
   * updater: it would call the client and store whatever it returned, which is a Promise, and every
   * screen would then read `useSession` off it. Wrapping it keeps React from calling it.
   */
  const [held, setHeld] = useState<{ client: AuthClient } | null>(null);
  const client = held?.client ?? null;
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    savedServerAddress()
      .then((saved) => {
        if (!alive) return;
        setAddressState(saved);
        // `clientFor` keeps one client per address, so this is the same object on every read.
        if (saved) setHeld({ client: clientFor(saved) });
      })
      .catch(() => {
        // An unreadable store is the same as no address: the person chooses again.
        if (alive) setAddressState(null);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const setAddress = useCallback(async (input: string) => {
    const stored = await saveServerAddress(input);
    setHeld({ client: clientFor(stored) });
    setAddressState(stored);
  }, []);

  const clearAddress = useCallback(async () => {
    await forgetServerAddress();
    shared = { address: null, client: null };
    setHeld(null);
    setAddressState(null);
  }, []);

  /*
   * ONE PROVIDER, WHICHEVER STATE IT IS IN. Swapping between two provider components for "no
   * address yet" and "address chosen" unmounted everything below: the connect screen started over
   * at its first step the moment the address was kept, so the person never saw it succeed. The
   * session is therefore read by a sibling — `<SessionReader>` — and handed up; `children` sits at
   * the same position in both states and keeps its own state across the change.
   */
  const [session, setSession] = useState<{
    user: Session["user"];
    pending: boolean;
  }>({ user: null, pending: false });

  // `api()` and the pairing call read the address and client outside React.
  shared = { address: address ?? null, client: client ?? null };

  const value = useMemo<Session>(
    () => ({
      address: address ?? null,
      client: client ?? null,
      loading,
      user: session.user,
      pending: session.pending,
      setAddress,
      clearAddress,
    }),
    [
      address,
      client,
      loading,
      session.user,
      session.pending,
      setAddress,
      clearAddress,
    ],
  );

  return (
    <ConnectionContext.Provider value={value}>
      {client ? <SessionReader client={client} onSession={setSession} /> : null}
      {children}
    </ConnectionContext.Provider>
  );
}

export function useConnection(): Session {
  const value = useContext(ConnectionContext);
  if (!value)
    throw new Error("useConnection must be used inside ConnectionProvider.");
  return value;
}
