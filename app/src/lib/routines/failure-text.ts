import {
  type ConnectPrompt,
  readConnectPrompt,
} from "@openbot/shared/connect-prompt";
import { routinePlanFailure } from "@openbot/shared/model-fallback";
import i18n from "@/i18n";

/**
 * The sentence for a run's stored summary, in the person's language (#569).
 *
 * A plan refusal is a code the runner has stored since #553 (`provider_model_not_in_plan`). Rows
 * written before that kept the provider's English line; the two known spellings are normalised
 * here, so the calendar and the routine row say the same sentence the conversation does.
 */
const PROVIDER_FALLBACK_REFUSAL = "That fallback is no longer available.";

/**
 * The code and the sentence for a routine whose Bot could not be reached (#603).
 *
 * The server stores only the code on the failed run; the routines row, the calendar and the
 * conversation notice each read it here. The server writes the same sentence for the activity, from
 * `shared/routine-failure.ts`; the two are kept word for word.
 */
export const ROUTINE_AGENT_UNREACHABLE = "agent_unreachable";

export function routineAgentUnreachable(language: string): string {
  return language.startsWith("pt")
    ? "Não consegui falar com o agente desta rotina. Confira se ele está rodando e se o endereço na página de Configuração está certo; depois tente de novo."
    : "I couldn't reach this routine's agent. Check that it's running and that its address on its Setup page is right, then try again.";
}

/**
 * Why a run stopped at an app that is not connected, as a prompt the reconnect action can name.
 * The server stores the refusal with its marker (`[connect-app]{…}`); that JSON never reaches the
 * screen (#697 r2): the sentence below is what a person reads, and the action is the way out.
 */
export function routineConnectPrompt(
  summary: string | null | undefined,
): ConnectPrompt | null {
  return summary ? readConnectPrompt(summary.trim()) : null;
}

export function routineConnectSentence(
  prompt: ConnectPrompt,
  language = i18n.language,
): string {
  return language.startsWith("pt")
    ? `O ${prompt.title} precisa ser conectado de novo para esta rotina rodar.`
    : `${prompt.title} needs to be connected again before this routine can run.`;
}

export function routineFailureSummary(
  summary: string | null | undefined,
  language = i18n.language,
): string | null {
  if (!summary) return null;
  const text = summary.trim();
  const connect = readConnectPrompt(text);
  if (connect) return routineConnectSentence(connect, language);
  if (
    text === "provider_model_not_in_plan" ||
    text === PROVIDER_FALLBACK_REFUSAL
  )
    return routinePlanFailure(language.startsWith("pt") ? "pt-BR" : "en");
  if (text === ROUTINE_AGENT_UNREACHABLE)
    return routineAgentUnreachable(language);
  return summary;
}
