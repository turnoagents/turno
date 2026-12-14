/**
 * Who may search which base, decided in one place.
 *
 * THE ACTOR IS THE PERSON WHO STARTED THE RUN, never the Bot's owner. A Bot shared with a team does
 * not carry its owner's private documents into somebody else's conversation; the person asking
 * reaches their own bases and the company's, and nothing else.
 *
 * The three cases the rest of the knowledge feature depends on:
 *
 *  1. A member's run: their personal bases + every company base.
 *  2. A run with no member (the site's visitor, a WhatsApp contact, a routine with no owner):
 *     only the company bases an administrator bound to that Bot.
 *  3. Nobody and no Bot: nothing.
 *
 * A member is a row in `users`, not merely a non-empty id: a visitor id minted by the site's widget
 * must never be mistaken for a person who can read a personal base.
 */
export type KnowledgeScopeReader = {
  /** Whether this id names a person in this installation. */
  isMember(userId: string): Promise<boolean>;
  /** The person's own bases. */
  personalBaseIds(userId: string): Promise<string[]>;
  /** Every company base in the installation. */
  companyBaseIds(): Promise<string[]>;
  /** Company bases an administrator bound to one Bot. */
  boundCompanyBaseIds(agentId: string): Promise<string[]>;
};

export type KnowledgeScope = {
  /** Present only for the member case; used for tests and diagnostics, never for a query. */
  memberUserId: string | null;
  personalBaseIds: string[];
  companyBaseIds: string[];
  /** Both lists, de-duplicated, the order the search uses. */
  baseIds: string[];
};

export type KnowledgeScopeInput = {
  /** The person who started the run, or null/empty when nobody did. */
  actorId?: string | null;
  /** The Bot the run belongs to. */
  agentId?: string | null;
};

function clean(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

export function createKnowledgeScopeResolver(reader: KnowledgeScopeReader) {
  return async function resolve(
    input: KnowledgeScopeInput,
  ): Promise<KnowledgeScope> {
    const actorId = clean(input.actorId);
    const agentId = clean(input.agentId);
    const member = actorId ? await reader.isMember(actorId) : false;

    if (member && actorId) {
      const personal = await reader.personalBaseIds(actorId);
      const company = await reader.companyBaseIds();
      return {
        memberUserId: actorId,
        personalBaseIds: unique(personal),
        companyBaseIds: unique(company),
        baseIds: unique([...personal, ...company]),
      };
    }

    /*
     * Nobody who can be named. Only the company's bases, and only the ones this Bot was given:
     * an anonymous visitor must not be able to enumerate the whole company's knowledge.
     */
    const company = agentId ? await reader.boundCompanyBaseIds(agentId) : [];
    return {
      memberUserId: null,
      personalBaseIds: [],
      companyBaseIds: unique(company),
      baseIds: unique(company),
    };
  };
}

export type ResolveKnowledgeScope = ReturnType<
  typeof createKnowledgeScopeResolver
>;
