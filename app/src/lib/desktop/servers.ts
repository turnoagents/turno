import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { invokeDesktop } from "./queries";

/**
 * Where Turno runs, as the Servers menu offers it: this computer, or a server the person added.
 * `signedIn` is whether a sign-in for that server is kept on this computer, so choosing it needs
 * no browser.
 */
export type ServerRow = {
  /** The normalised address; null for this computer. */
  address: string | null;
  /** Whether the app shows this one now. */
  current: boolean;
  signedIn: boolean;
};

export const serverKeys = {
  all: ["desktop", "servers"] as const,
};

/**
 * The list the menu draws. Read from the desktop app, which keeps it in `connection.json`; a
 * browser has no list, and the menu is not drawn there at all.
 */
export function serversQueryOptions() {
  return queryOptions({
    queryKey: serverKeys.all,
    queryFn: (): Promise<ServerRow[]> => invokeDesktop("servers"),
    /*
     * ONE READ PER APP OPENING (#604). The menu is drawn on every page, and on a signed build that
     * read is the Keychain; a short stale time made each page ask again, which is what turned an
     * ACL prompt after an update into a prompt on every page. The cache lives as long as this
     * webview does, and choosing or adding a server invalidates it.
     */
    staleTime: Infinity,
    gcTime: Infinity,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    retry: false,
  });
}

/**
 * Choosing a row. This computer starts what runs here; a server with a sign-in kept is shown
 * again, and one without opens its sign-in. The window leaves this page either way, so there is
 * nothing to invalidate on success.
 */
export function chooseServerMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (address: string | null): Promise<void> =>
      invokeDesktop("choose_server", { address }),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: serverKeys.all }),
  });
}

/** Add server: the address is checked and the browser signs in; the window shows that Turno. */
export function addServerMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (address: string): Promise<void> =>
      invokeDesktop("add_server", { address }),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: serverKeys.all }),
  });
}
