import { expect, test } from "bun:test";
import { dataRowCount } from "./delivered";

/**
 * The preview table draws its first row as the header, and the server's `totalRows` counts that
 * header. The footer must talk about data rows only; otherwise a sheet showing everything says
 * "Showing 2 of 3 rows" because the header is mistaken for a third row.
 */
test("the header is not a data row", () => {
  expect(dataRowCount(3)).toBe(2);
  expect(dataRowCount(1)).toBe(0);
  expect(dataRowCount(0)).toBe(0);
  expect(dataRowCount(-1)).toBe(0);
});
