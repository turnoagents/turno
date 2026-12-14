import { expect, test } from "bun:test";
import { HostAccessRefusedError } from "../src/host-access/broker";
import { resolveHostPath } from "../src/host-access/paths";

const grant = (id: string, root?: string) => ({
  id,
  root,
  revoked: false,
});

test("an absolute path becomes the grant and the relative path inside it", () => {
  expect(
    resolveHostPath({
      grants: [grant("one", "/Users/me/Project")],
      path: "/Users/me/Project/reports/august.csv",
    }),
  ).toEqual({
    grantId: "one",
    relativePath: "reports/august.csv",
  });
  expect(
    resolveHostPath({
      grants: [grant("one", "/Users/me/Project")],
      path: "/Users/me/Project",
    }),
  ).toEqual({ grantId: "one", relativePath: "." });
});

test("the longest approved root wins when grants are nested", () => {
  expect(
    resolveHostPath({
      grants: [
        grant("outer", "/Users/me"),
        grant("inner", "/Users/me/Project"),
      ],
      path: "/Users/me/Project/src/main.ts",
    }),
  ).toEqual({ grantId: "inner", relativePath: "src/main.ts" });
});

test("a sibling with a shared prefix is outside, not inside", () => {
  expect(() =>
    resolveHostPath({
      grants: [grant("one", "/Users/me/Project")],
      path: "/Users/me/Project2/secret.txt",
    }),
  ).toThrow(HostAccessRefusedError);
});

test("a path outside every grant is refused before anything reaches the desktop", () => {
  expect(() =>
    resolveHostPath({
      grants: [grant("one", "/Users/me/Project")],
      path: "/etc/passwd",
    }),
  ).toThrow("outside the folders");
});

test("upward traversal is refused even when the prefix matches", () => {
  expect(() =>
    resolveHostPath({
      grants: [grant("one", "/Users/me/Project")],
      path: "/Users/me/Project/../secret",
    }),
  ).toThrow("traverse upward");
  expect(() =>
    resolveHostPath({
      grants: [grant("one", "/Users/me/Project")],
      path: "../secret",
      grantId: "one",
    }),
  ).toThrow("traverse upward");
});

test("a grantId wins and a path outside that grant is refused rather than switched", () => {
  expect(() =>
    resolveHostPath({
      grants: [
        grant("one", "/Users/me/Project"),
        grant("two", "/Users/me/Other"),
      ],
      path: "/Users/me/Other/file.txt",
      grantId: "one",
    }),
  ).toThrow(HostAccessRefusedError);
});

test("a relative path needs its grantId, or a single grant", () => {
  expect(
    resolveHostPath({
      grants: [grant("one", "/Users/me/Project")],
      path: "notes.md",
      grantId: "one",
    }),
  ).toEqual({ grantId: "one", relativePath: "notes.md" });
  expect(
    resolveHostPath({
      grants: [grant("one", "/Users/me/Project")],
      path: "notes.md",
    }),
  ).toEqual({ grantId: "one", relativePath: "notes.md" });
  expect(() =>
    resolveHostPath({
      grants: [grant("one"), grant("two")],
      path: "notes.md",
    }),
  ).toThrow("Choose an approved folder");
});

test("a listing with no path and one grant lists that grant", () => {
  expect(
    resolveHostPath({
      grants: [grant("one", "/Users/me/Project")],
      defaultPath: ".",
    }),
  ).toEqual({ grantId: "one", relativePath: "." });
});

test("a read with no path is refused", () => {
  expect(() =>
    resolveHostPath({
      grants: [grant("one", "/Users/me/Project")],
      grantId: "one",
      required: true,
    }),
  ).toThrow("A path is required");
});

test("Windows paths compare case-insensitively and keep the path as the person typed it", () => {
  expect(
    resolveHostPath({
      grants: [grant("one", String.raw`C:\Users\Me\Project`)],
      path: "c:/users/me/project/Reports/August.csv",
    }),
  ).toEqual({
    grantId: "one",
    relativePath: "Reports/August.csv",
  });
});

test("a Windows path outside the drive root is refused", () => {
  expect(() =>
    resolveHostPath({
      grants: [grant("one", String.raw`C:\Users\Me\Project`)],
      path: String.raw`C:\Users\Me\Project2\x.txt`,
    }),
  ).toThrow(HostAccessRefusedError);
});

test("a grant from an older desktop still works with relative paths, but not absolute ones", () => {
  expect(
    resolveHostPath({
      grants: [grant("one")],
      path: "notes.md",
      grantId: "one",
    }),
  ).toEqual({ grantId: "one", relativePath: "notes.md" });
  expect(() =>
    resolveHostPath({
      grants: [grant("one")],
      path: "/Users/me/Project/notes.md",
      grantId: "one",
    }),
  ).toThrow("older desktop");
});

test("the root itself and a UNC share are inside their own bounds", () => {
  expect(
    resolveHostPath({
      grants: [grant("root", "/")],
      path: "/Users/me/file.txt",
    }),
  ).toEqual({ grantId: "root", relativePath: "Users/me/file.txt" });
  expect(
    resolveHostPath({
      grants: [grant("share", String.raw`\\server\share`)],
      path: String.raw`\\server\share\notes.md`,
    }),
  ).toEqual({ grantId: "share", relativePath: "notes.md" });
});
