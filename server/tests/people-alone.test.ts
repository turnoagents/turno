import { describe, expect, test } from "bun:test";
import { companyHasOnePerson } from "../src/people/alone";
import type { PeopleStore } from "../src/people/store";

const page = (count: number) => ({
  people: Array.from({ length: count }, () => ({})),
  nextCursor: null,
});

const people = (count: number) =>
  ({
    list: async () => page(count),
  }) as unknown as Pick<PeopleStore, "list">;

describe("a company of one person", () => {
  test("is alone with one person", async () => {
    expect(await companyHasOnePerson(people(1))).toBe(true);
  });

  test("is not alone with two, which is where the subscription stops being shared", async () => {
    expect(await companyHasOnePerson(people(2))).toBe(false);
  });

  test("an empty roster is the degenerate one-person case", async () => {
    expect(await companyHasOnePerson(people(0))).toBe(true);
  });
});
