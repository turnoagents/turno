/**
 * What a person reads when a routine's firing could not reach its Bot.
 *
 * The routine runner stores a CODE (`agent_unreachable`) on the failed run, never the socket's
 * sentence: the same row is read by the routines page, the calendar and the conversation, each in
 * the language the person is reading. The server and the app both use this function, so the code
 * cannot resolve to two different sentences (#603).
 */
export const ROUTINE_AGENT_UNREACHABLE = "agent_unreachable";

export function routineAgentUnreachable(locale: "pt-BR" | "en"): string {
  return locale === "pt-BR"
    ? "Não consegui falar com o agente desta rotina. Confira se ele está rodando e se o endereço na página de Configuração está certo; depois tente de novo."
    : "I couldn't reach this routine's agent. Check that it's running and that its address on its Setup page is right, then try again.";
}
