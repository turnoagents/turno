import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { toast } from "@/components/ui/toast";
import { accountKeys } from "@/lib/auth/account";
import { invokeDesktop } from "@/lib/desktop/queries";
import { modelKeys } from "@/lib/models/queries";

/**
 * What the account row does on this Mac (#391): enter the Turno account when there is none, and
 * leave it when there is one. One hook for the three frames, so the menu cannot offer one thing in
 * the sidebar and another in the compact window.
 *
 * Entering is `link_account`, without an address: the page does not choose where the person's
 * account token goes. Leaving is `sign_out_account`, which revokes it and leaves the installation
 * and every server's sign-in alone.
 *
 * Block 6 of the review: the menu is told to read the account again when either ends, so the name
 * and the Sair button appear at once instead of up to 30 s later (`staleTime` of the account
 * query), and a failure reaches the person as an error toast rather than being swallowed.
 */
export function useAccountAction(linked: boolean) {
  const queryClient = useQueryClient();
  /*
   * SIGNING IN OR OUT CHANGES WHAT THE PERSON CAN RUN (#456). The Turno account is not the model
   * account, but leaving it ends the session the catalogue was read with and entering it can bring a
   * plan's models back; the catalogue is held for five minutes, so without this the screen keeps
   * drawing the previous account's models. `ai-step` already does both; this is the same invalidation
   * where the account row starts or ends a session.
   */
  const reread = async () => {
    await queryClient.invalidateQueries({ queryKey: accountKeys.all });
    await queryClient.invalidateQueries({ queryKey: modelKeys.all });
  };
  const { t } = useTranslation();
  // The command's `said` is written in Rust, in English, and the app opens in Portuguese (#391,
  // review 3.5b). The sentence the person reads is the page's own, which is translated.
  const failedFor = (signingIn: boolean) => () =>
    toast.add({
      title: signingIn
        ? t("Couldn't sign in. Try again.")
        : t("Couldn't sign out. Try again."),
      type: "error",
    });
  const signIn = useMutation({
    mutationFn: (): Promise<void> => invokeDesktop("link_account"),
    onSuccess: reread,
    onError: failedFor(true),
  });
  const signOut = useMutation({
    mutationFn: (): Promise<void> => invokeDesktop("sign_out_account"),
    onSuccess: reread,
    onError: failedFor(false),
  });
  return {
    linked,
    pending: signIn.isPending || signOut.isPending,
    /** Enter the account, or leave it: whichever the menu is offering. */
    run: () => (linked ? signOut.mutate() : signIn.mutate()),
  };
}
