import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { serveVideo } from "../src/static-media";

let base: string;
let app: Hono;
beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), "static-media-"));
  await mkdir(join(base, "dist", "onboarding"), { recursive: true });
  await mkdir(join(base, "dist", "folder.mov"));
  await writeFile(join(base, "dist", "onboarding", "wave.mov"), "0123456789");
  await writeFile(join(base, "secret.mov"), "secret");
  app = new Hono();
  app.use("/*", serveVideo(join(base, "dist")));
  app.all("*", (context) => context.text("next", 404));
});
afterAll(() => rm(base, { recursive: true, force: true }));

const get = (path: string, range?: string, method = "GET") =>
  app.request(path, { method, headers: range ? { range } : {} });

test("Safari's probe for the first two bytes gets a 206 with the type and the total", async () => {
  const answer = await get("/onboarding/wave.mov", "bytes=0-1");
  expect(answer.status).toBe(206);
  expect(answer.headers.get("content-type")).toBe("video/quicktime");
  expect(answer.headers.get("content-range")).toBe("bytes 0-1/10");
  expect(answer.headers.get("content-length")).toBe("2");
  expect(await answer.text()).toBe("01");
});

test("open-ended, suffix and oversized ranges", async () => {
  expect(await (await get("/onboarding/wave.mov", "bytes=7-")).text()).toBe(
    "789",
  );
  expect(await (await get("/onboarding/wave.mov", "bytes=-2")).text()).toBe(
    "89",
  );
  const long = await get("/onboarding/wave.mov", "bytes=8-999");
  expect(long.headers.get("content-range")).toBe("bytes 8-9/10");
  expect(await long.text()).toBe("89");
});

test("a range past the end is refused, and no range is the whole file", async () => {
  const past = await get("/onboarding/wave.mov", "bytes=50-60");
  expect(past.status).toBe(416);
  expect(past.headers.get("content-range")).toBe("bytes */10");
  const whole = await get("/onboarding/wave.mov");
  expect(whole.status).toBe(200);
  expect(whole.headers.get("accept-ranges")).toBe("bytes");
  expect(await whole.text()).toBe("0123456789");
});

test("HEAD has the headers and no body", async () => {
  const head = await get("/onboarding/wave.mov", "bytes=0-1", "HEAD");
  expect(head.status).toBe(206);
  expect(await head.text()).toBe("");
});

test("nothing outside the root, no folder, no missing file and no POST", async () => {
  for (const path of [
    "/../secret.mov",
    "/%2e%2e/secret.mov",
    "/..%2fsecret.mov",
    "/onboarding/..%2f..%2fsecret.mov",
    "/folder.mov",
    "/missing.mov",
    "/onboarding/wave.txt",
  ])
    expect((await get(path)).status).toBe(404);
  expect((await get("/onboarding/wave.mov", undefined, "POST")).status).toBe(
    404,
  );
});
