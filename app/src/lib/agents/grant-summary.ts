import i18n from "@/i18n";

/**
 * How widely something is granted, in words rather than a fraction.
 *
 * "0/3" needs decoding and reads as a score. The two ends are the ones worth recognising without
 * reading (nothing holds it, or everything does), so they are named, and the middle is the only
 * case that gets a number. Said in the screen's language: the words used to come out in English on
 * a Portuguese screen.
 */
export function grantSummary(held: number, total: number): string {
  if (held === 0) return i18n.t("No agents");
  if (held === total)
    return total === 1 ? i18n.t("1 agent") : i18n.t("All agents");
  return i18n.t("{{held}} of {{total}} agents", { held, total });
}
