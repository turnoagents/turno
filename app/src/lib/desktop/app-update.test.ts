import { expect, test } from "bun:test";
import { appUpdateState } from "./app-update";

const base = { version: null, current: "1.0.4", installing: null };

test("no newer version is up to date", () => {
  expect(appUpdateState(base)).toEqual({ kind: "upToDate", current: "1.0.4" });
});

test("a newer version is available, also when only a check found it", () => {
  expect(appUpdateState({ ...base, version: "1.0.5" }).kind).toBe("available");
  expect(
    appUpdateState(base, {
      found: "available",
      version: "1.0.6",
      current: "1.0.4",
    }),
  ).toEqual({ kind: "available", current: "1.0.4", version: "1.0.6" });
});

test("a download reports its percentage once the size is known", () => {
  const installing = { downloaded: 25, total: 100, restarting: false };
  expect(appUpdateState({ ...base, version: "1.0.5", installing })).toEqual({
    kind: "downloading",
    current: "1.0.4",
    version: "1.0.5",
    percent: 25,
    waiting: null,
  });
  expect(
    appUpdateState({
      ...base,
      version: "1.0.5",
      installing: { downloaded: 5, total: null, restarting: false },
    }),
  ).toMatchObject({ kind: "downloading", percent: null });
});

test("an installed update is ready to restart", () => {
  const installing = { downloaded: 100, total: 100, restarting: true };
  expect(appUpdateState({ ...base, version: "1.0.5", installing }).kind).toBe(
    "readyToRestart",
  );
});

test("a build that never updates itself says so", () => {
  expect(appUpdateState({ ...base, updatesItself: false }).kind).toBe(
    "notOffered",
  );
});
