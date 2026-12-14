import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { client } from "@/lib/client";
import {
  inBackground,
  putNewPersonInCache,
  putPersonInCache,
} from "@/lib/in-background";
import { type Person, peopleKeys } from "./queries";

const FALLBACK = "Could not update that person";

function invalidatePeople(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: peopleKeys.all });
}

export function setPersonRoleMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (variables: {
      userId: string;
      role: "admin" | "user";
    }): Promise<Person> =>
      client(`/api/admin/people/${variables.userId}/role`, "person", {
        method: "POST",
        body: { role: variables.role },
        fallback: FALLBACK,
      }),
    onSuccess: (person) => {
      if (person) putPersonInCache(queryClient, person);
      inBackground(invalidatePeople(queryClient));
    },
  });
}

/**
 * Remove somebody's access, or give it back.
 *
 * One mutation rather than two, because the row is a single decision with two directions and the
 * screen renders the same control either way.
 */
export function setPersonAccessMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (variables: {
      userId: string;
      revoked: boolean;
    }): Promise<Person> =>
      client(`/api/admin/people/${variables.userId}/access`, "person", {
        method: "POST",
        body: { revoked: variables.revoked },
        fallback: FALLBACK,
      }),
    onSuccess: (person) => {
      if (person) putPersonInCache(queryClient, person);
      inBackground(invalidatePeople(queryClient));
    },
  });
}

/** What an administrator sends to add somebody who will sign in through the deployment. */
export type NewPerson = {
  name: string;
  email: string;
  role: "admin" | "user";
};

/** What an administrator sends to invite somebody by email. */
export type NewInvitation = {
  email: string;
  role: "admin" | "user";
};

/** The invitation the server recorded, before the person accepts it. */
export type Invitation = {
  id: string;
  email: string;
  role: "admin" | "user";
  expiresAt: string;
  /** The one-time invitation URL, shown once by the screen. */
  acceptUrl: string;
};

/**
 * Add a person who has not signed in yet.
 *
 * The route does not exist on this server yet; the screen and its tests use the contract in the
 * W3m/B2-ui report. It is intentionally separate from `role` and `access`, which act on people the
 * identity provider has already delivered.
 */
export function createPersonMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (person: NewPerson): Promise<Person> =>
      client("/api/admin/people", "person", {
        method: "POST",
        body: person,
        fallback: "Could not create that person",
      }),
    onSuccess: (person) => {
      if (person) putNewPersonInCache(queryClient, person);
      inBackground(invalidatePeople(queryClient));
    },
  });
}

/**
 * Invite somebody by email.
 *
 * The server owns the one-time link and the transport; this screen only asks for the address and
 * the role. A deployment without an email transport answers 503 and the dialog says so.
 */
export function invitePersonMutationOptions() {
  return mutationOptions({
    mutationFn: (invitation: NewInvitation): Promise<Invitation> =>
      client("/api/admin/people/invitations", "invitation", {
        method: "POST",
        body: invitation,
        fallback: "Could not send that invitation",
      }),
  });
}

/**
 * Cancel an open invitation (#17). The link stops working immediately.
 */
export function cancelInvitationMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (
      invitationId: string,
    ): Promise<{ id: string; cancelled: true }> => {
      const response = await client(
        `/api/admin/people/invitations/${encodeURIComponent(invitationId)}`,
        {
          method: "DELETE",
          fallback: "Could not cancel that invitation",
        },
      );
      return (await response.json()) as { id: string; cancelled: true };
    },
    onSuccess: () => {
      inBackground(invalidatePeople(queryClient));
    },
  });
}
