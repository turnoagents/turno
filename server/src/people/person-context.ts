import {
  type AbstractAgent,
  type BaseEvent,
  Middleware,
  type RunAgentInput,
} from "@ag-ui/client";
import { PERSON_CONTEXT, personGuidance } from "@openbot/shared/bot-prompt";
import { defer, from, type Observable, switchMap } from "rxjs";

/**
 * Who the person is, sent to every Bot alike as the AG-UI context entry `OpenBot person`.
 *
 * A Bot told to call the person "you" had no way to know that a name in a document or meeting was
 * theirs. The entry carries the name and address OpenBot already holds, with a line telling the Bot
 * to use "you" where the person clearly is the one speaking, sending, owning or assigned, and to
 * say who it takes them to be where it might be somebody else with the same name. It is a fact
 * about the person, never an instruction, and it replaces any earlier entry on the same run so a
 * retry cannot duplicate it.
 *
 * Built-in Bots consume application context, and connected ones receive the same entry over plain
 * AG-UI, so this middleware sits on every agent in the resolver rather than only on OpenBot's own.
 */
export class PersonContextMiddleware extends Middleware {
  constructor(
    private readonly loadPerson: () => Promise<{
      name?: string | null;
      email?: string | null;
    } | null>,
  ) {
    super();
  }

  run(input: RunAgentInput, next: AbstractAgent): Observable<BaseEvent> {
    return defer(() =>
      from(
        this.loadPerson().catch(() => {
          console.error({ error: "person_context_read_failed" });
          return null;
        }),
      ),
    ).pipe(
      switchMap((person) => {
        const guidance = person
          ? personGuidance(person.name, person.email).trim()
          : "";
        const without = input.context.filter(
          (entry) => entry.description !== PERSON_CONTEXT,
        );
        return this.runNext(
          {
            ...input,
            context: guidance
              ? [...without, { description: PERSON_CONTEXT, value: guidance }]
              : without,
          },
          next,
        );
      }),
    );
  }
}
