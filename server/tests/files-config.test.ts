import { describe, expect, test } from "bun:test";
import { MAX_OBJECT_BYTES } from "@openbot/shared/attachments";
import { UPLOAD_BODY_LIMIT_BYTES, uploadBodyLimitBytes } from "../src/app";
import { filesConfigFromEnvironment } from "../src/config";

const base = { DATABASE_URL: "postgres://unused" };

describe("FILES_STORE", () => {
  test("unset or postgres changes nothing", () => {
    expect(filesConfigFromEnvironment(base)).toBeUndefined();
    expect(
      filesConfigFromEnvironment({ ...base, FILES_STORE: "postgres" }),
    ).toBeUndefined();
  });

  test("s3 reads the bucket, normalises the prefix and defaults to path style at a custom endpoint", () => {
    const files = filesConfigFromEnvironment({
      ...base,
      FILES_STORE: "s3",
      S3_BUCKET: "turno",
      S3_REGION: "sa-east-1",
      S3_ENDPOINT: "http://127.0.0.1:9000",
      FILES_PREFIX: "/tenant/files/",
      S3_ACCESS_KEY_ID: "key",
      S3_SECRET_ACCESS_KEY: "secret",
    });
    expect(files).toMatchObject({
      driver: "s3",
      bucket: "turno",
      region: "sa-east-1",
      endpoint: "http://127.0.0.1:9000",
      forcePathStyle: true,
      prefix: "tenant/files/",
    });
  });

  test("refuses a half credential and an unknown driver", () => {
    expect(() =>
      filesConfigFromEnvironment({
        ...base,
        FILES_STORE: "s3",
        S3_BUCKET: "turno",
        S3_ACCESS_KEY_ID: "key",
      }),
    ).toThrow("go together");
    expect(() =>
      filesConfigFromEnvironment({ ...base, FILES_STORE: "gcs" }),
    ).toThrow('"postgres" or "s3"');
    expect(() =>
      filesConfigFromEnvironment({ ...base, FILES_STORE: "s3" }),
    ).toThrow("S3_BUCKET");
  });
});

describe("the upload door", () => {
  test("grows to fit a 100 MB object only when a bucket is configured", () => {
    expect(uploadBodyLimitBytes(undefined)).toBe(UPLOAD_BODY_LIMIT_BYTES);
    const ceiling = uploadBodyLimitBytes({
      driver: "s3",
      bucket: "turno",
      region: "us-east-1",
      forcePathStyle: false,
      prefix: "",
    });
    expect(ceiling).toBeGreaterThan(MAX_OBJECT_BYTES);
    expect(ceiling - MAX_OBJECT_BYTES).toBeGreaterThan(0);
  });
});
