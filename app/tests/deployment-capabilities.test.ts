import { expect, test } from "bun:test";
import { offersIntelligence, offersMemory } from "@/lib/deployment/queries";

test("a postgres deployment says it has no Intelligence, and an older server keeps it", () => {
  expect(offersIntelligence({ intelligence: false })).toBe(false);
  expect(offersIntelligence({ intelligence: true })).toBe(true);
  expect(offersIntelligence(undefined)).toBe(true);
});

test("memory is offered in both editions, not by Intelligence's entitlement", () => {
  // A deployment without Intelligence keeps memory in its own tables; CAX11 is one (#326).
  expect(offersMemory({ edition: "team", intelligence: false })).toBe(true);
  expect(offersMemory({ edition: "team", intelligence: true })).toBe(true);
  // The personal edition keeps its own tables too, with no Intelligence store (#547).
  expect(offersMemory({ edition: "personal", intelligence: true })).toBe(true);
  expect(offersMemory({ edition: "personal", intelligence: false })).toBe(true);
});
