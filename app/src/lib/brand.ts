import { outcomeForPerson } from "@openbot/shared/approval-outcomes";
import i18n, { brandText } from "@/i18n";
import { appConfig } from "@/lib/generated/application-config";

/**
 * A sentence written once with the upstream name, said with the deployment's product name. Text
 * that reaches the screen from `@openbot/shared` (the Recorder's disclosure, the outcome of a step
 * that did not run, the desktop's update notice) is not translated through `t()`, so it goes
 * through this on its way in.
 */
export function branded(text: string): string {
  return brandText(text, appConfig.brand.productName);
}

/** What a person reads for a step's answer: `outcomeForPerson`, in the deployment's name. */
export function personOutcome(text: string): string {
  /*
   * `outcomeForPerson` answers in English, and a person reads it on a Portuguese screen ("You
   * declined it." in the pane of a refused command, #383 N1). The sentences it knows have their
   * translation in the catalogue; a sentence it does not know (a boundary or the computer speaking)
   * is shown as it is.
   */
  const said = outcomeForPerson(text);
  return branded(i18n.t(said, { defaultValue: said }));
}
