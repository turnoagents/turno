import { describe, expect, test } from "bun:test";
import { searchIndexRemoveIds } from "../src/persistence/local-intelligence";

/**
 * #640: the production delete reached PostgreSQL as a text scalar (`malformed array literal:
 * "<uuid>"`), not as a list. The SQL now turns the ids into an explicit JSON array and this helper
 * accepts both the array and that scalar shape.
 */
describe("search index delete ids", () => {
  test("an array stays an array", () => {
    expect(searchIndexRemoveIds(["a", "b"])).toEqual(["a", "b"]);
  });

  test("the scalar shape seen in production becomes a one-item array", () => {
    expect(
      searchIndexRemoveIds("84f9a774-effd-4262-b295-ab2e63c17605"),
    ).toEqual(["84f9a774-effd-4262-b295-ab2e63c17605"]);
  });

  test("empty or missing ids write nothing", () => {
    expect(searchIndexRemoveIds("")).toEqual([]);
    expect(searchIndexRemoveIds(undefined)).toEqual([]);
  });
});
