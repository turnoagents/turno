import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * The old Collections address. Collections were the library's folders before the Library existed
 * (#325); the address keeps working and lands on the one screen those files now live in.
 */
export const Route = createFileRoute("/_authed/_app/collections")({
  beforeLoad: () => {
    throw redirect({ to: "/library", replace: true });
  },
});
