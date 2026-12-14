import { expect, test } from "bun:test";
import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type RunAgentInput,
} from "@ag-ui/client";
import { PERSON_CONTEXT, personGuidance } from "@openbot/shared/bot-prompt";
import { lastValueFrom, of, toArray } from "rxjs";
import { PersonContextMiddleware } from "../src/people/person-context";

class CaptureAgent extends AbstractAgent {
  requests: RunAgentInput[] = [];
  run(input: RunAgentInput) {
    this.requests.push(input);
    return of<BaseEvent>({
      type: EventType.MESSAGES_SNAPSHOT,
      messages: input.messages,
    });
  }
}

const input = (): RunAgentInput => ({
  runId: "run",
  threadId: "thread",
  messages: [{ id: "user", role: "user", content: "Hello" }],
  context: [{ description: "Task", value: "Keep this" }],
  tools: [],
  state: {},
  forwardedProps: {},
});

test("sends who the person is as a fact, without touching the messages", async () => {
  const person = { name: "Heidi Lund", email: "heidi@example.test" };
  const agent = new CaptureAgent({ agentId: "a" });
  const events = await lastValueFrom(
    new PersonContextMiddleware(async () => person)
      .run(input(), agent)
      .pipe(toArray()),
  );
  const request = agent.requests[0]!;
  expect(request.context).toContainEqual({
    description: PERSON_CONTEXT,
    value: personGuidance(person.name, person.email),
  });
  expect(request.messages).toEqual(input().messages);
  expect(events[0]).toEqual({
    type: EventType.MESSAGES_SNAPSHOT,
    messages: input().messages,
  });
});

test("a later run replaces the entry and a cleared person removes it", async () => {
  let person: { name?: string | null; email?: string | null } | null = {
    name: "Heidi Lund",
    email: "heidi@example.test",
  };
  const middleware = new PersonContextMiddleware(async () => person);
  const agent = new CaptureAgent({ agentId: "a" });
  await lastValueFrom(middleware.run(input(), agent).pipe(toArray()));
  person = { name: "Heidi Lund", email: null };
  await lastValueFrom(
    middleware.run(agent.requests[0]!, agent).pipe(toArray()),
  );
  expect(
    agent.requests[1]!.context.filter(
      (entry) => entry.description === PERSON_CONTEXT,
    ),
  ).toEqual([
    { description: PERSON_CONTEXT, value: personGuidance("Heidi Lund", null) },
  ]);

  person = null;
  await lastValueFrom(
    middleware.run(agent.requests[1]!, agent).pipe(toArray()),
  );
  expect(agent.requests[2]!.context).toEqual(input().context);
});

test("a failed read leaves the run as it was", async () => {
  const agent = new CaptureAgent({ agentId: "a" });
  await lastValueFrom(
    new PersonContextMiddleware(async () => {
      throw new Error("database unavailable");
    })
      .run(input(), agent)
      .pipe(toArray()),
  );
  expect(agent.requests[0]).toEqual(input());
});
