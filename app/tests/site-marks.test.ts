import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  registrableDomain,
  SITE_MARKS,
  siteDomain,
  siteMarkId,
} from "@/lib/sources/site-marks";

/*
 * #457: the site a source is from, and the mark the bundle already carries for it.
 *
 * The rule this file exists to keep: NO network request decides a logo (#381 N5). Everything the
 * screen can draw is decided here, from `shared/marks`, before anything renders — so two of these
 * tests are about what the table may promise (a file that exists, no invented artwork) and the rest
 * are about the domains a citation really carries.
 */
const marks = new Set(
  readdirSync(join(import.meta.dir, "../../shared/marks"))
    .filter((file) => file.endsWith(".svg"))
    .map((file) => file.slice(0, -".svg".length)),
);

describe("the site's domain", () => {
  test("a subdomain is read as the site it belongs to", () => {
    expect(siteDomain("docs.github.com")).toBe("docs.github.com");
    expect(siteDomain("en.wikipedia.org")).toBe("en.wikipedia.org");
    expect(registrableDomain("docs.github.com")).toBe("github.com");
    expect(registrableDomain("developer.apple.com")).toBe("apple.com");
    expect(registrableDomain("help.okta.com")).toBe("okta.com");
    expect(registrableDomain("en.wikipedia.org")).toBe("wikipedia.org");
  });

  test("www is not part of the name", () => {
    expect(siteDomain("www.google.com")).toBe("google.com");
    expect(siteDomain("WWW.GOOGLE.COM")).toBe("google.com");
    expect(siteDomain("www.google.com.")).toBe("google.com");
  });

  test("an address with a path or a port is read by its host", () => {
    expect(siteDomain("https://web.dev/passkeys")).toBe("web.dev");
    expect(siteDomain("http://localhost:3010/x")).toBeNull();
    expect(siteDomain("https://user@example.com:8443/a")).toBe("example.com");
  });

  test("a local address and an IP have no site mark", () => {
    for (const host of [
      "localhost",
      "app.localhost",
      "127.0.0.1",
      "192.168.0.1",
      "10.0.0.1:3000",
      "[::1]",
      "",
      "   ",
    ])
      expect(siteMarkId(host)).toBeNull();
  });

  test("a name with no dot is not a site", () => {
    expect(siteDomain("intranet")).toBeNull();
    expect(siteMarkId("intranet")).toBeNull();
  });

  test("a three-label suffix keeps its three labels", () => {
    expect(registrableDomain("docs.example.co.uk")).toBe("example.co.uk");
    expect(registrableDomain("site.github.io")).toBe("site.github.io");
    expect(registrableDomain("x.com")).toBe("x.com");
  });
});

describe("the mark of a site", () => {
  test("each site in the CEO's reference has its own mark", () => {
    expect(siteMarkId("web.dev")).toBe("google");
    expect(siteMarkId("developer.mozilla.org")).toBe("mdnwebdocs");
    expect(siteMarkId("1password.com")).toBe("1password");
    expect(siteMarkId("developer.apple.com")).toBe("apple");
    expect(siteMarkId("auth0.com")).toBe("auth0");
    expect(siteMarkId("docs.github.com")).toBe("github");
    expect(siteMarkId("help.okta.com")).toBe("okta");
    expect(siteMarkId("en.wikipedia.org")).toBe("wikipedia");
  });

  test("a subdomain takes the mark of the domain it belongs to", () => {
    expect(siteMarkId("docs.github.com")).toBe(siteMarkId("github.com"));
    expect(siteMarkId("help.okta.com")).toBe(siteMarkId("okta.com"));
    expect(siteMarkId("www.google.com")).toBe(siteMarkId("google.com"));
    expect(siteMarkId("mail.google.com")).toBe("google-color");
  });

  test("a domain nobody vendored falls to the world", () => {
    expect(siteMarkId("example.com")).toBeNull();
    expect(siteMarkId("some-blog.dev")).toBeNull();
  });

  test("a domain that merely ends in a branded name is not that brand", () => {
    // The bug a suffix search would cause: the owner of `notgoogle.com` is not Google.
    expect(siteMarkId("notgoogle.com")).toBeNull();
    expect(siteMarkId("github.com.example.org")).toBeNull();
    expect(siteMarkId("mygithub.io")).toBeNull();
  });
});

describe("what the table may promise", () => {
  test("every id in the table is a file in shared/marks", () => {
    const missing = [...new Set(Object.values(SITE_MARKS))].filter(
      (id) => !marks.has(id),
    );
    expect(missing).toEqual([]);
  });

  test("no entry is empty, and every key is a domain", () => {
    for (const [domain, id] of Object.entries(SITE_MARKS)) {
      expect(id.trim()).not.toBe("");
      expect(domain).toBe(domain.toLowerCase());
      expect(domain.includes(".")).toBe(true);
      expect(domain.startsWith("www.")).toBe(false);
      expect(domain.includes("/")).toBe(false);
    }
  });

  test("the table names no mark it invented", () => {
    // A mark id is a file name; nothing here is drawn for this screen (shared/marks/README.md).
    for (const id of Object.values(SITE_MARKS))
      expect(id).toMatch(/^[a-z0-9-]+$/);
  });
});

describe("nothing is fetched", () => {
  test("the table and its lookups ask no network", () => {
    /*
     * The whole point of #381 N5 is that resolving a logo is a table read. This test pins that: if a
     * future change reaches for `fetch`, an `Image`, or a URL template, it has to do it somewhere
     * this module is imported — and the lookup itself refuses to be a request. Comments are read out
     * first, because this file explains that rule with the very words the rule forbids.
     */
    const source = readFileSync(
      join(import.meta.dir, "../src/lib/sources/site-marks.ts"),
      "utf8",
    )
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    for (const forbidden of [
      "fetch(",
      "http://",
      "https://",
      "new Image",
      "XMLHttpRequest",
    ])
      expect(source).not.toContain(forbidden);
    // And it answers from the table, synchronously.
    expect(siteMarkId("docs.github.com")).toBe("github");
  });
});
