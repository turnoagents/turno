import { describe, expect, test } from "bun:test";
import {
  SETTINGS_SIDEBAR_ITEMS,
  settingsSidebarItems,
} from "../src/components/settings/settings-sidebar";

describe("settings sidebar", () => {
  test("Browsers links to /settings/browsers, right after Approvals", () => {
    const titles = SETTINGS_SIDEBAR_ITEMS.map((item) => item.title);
    const browsers = SETTINGS_SIDEBAR_ITEMS[titles.indexOf("Browsers")];

    expect(browsers?.linkOptions).toEqual({ to: "/settings/browsers" });
    expect(titles.indexOf("Browsers")).toBe(titles.indexOf("My approvals") + 1);
  });

  test("Learning links to /settings/learning, right after Browsers", () => {
    const titles = SETTINGS_SIDEBAR_ITEMS.map((item) => item.title);
    const learning =
      SETTINGS_SIDEBAR_ITEMS[titles.indexOf("What I learned from you")];

    expect(learning?.linkOptions).toEqual({ to: "/settings/learning" });
    expect(titles.indexOf("What I learned from you")).toBe(
      titles.indexOf("Browsers") + 1,
    );
  });
});

test("a postgres deployment without Intelligence hides Learning, Browsers and learned skills", () => {
  for (const edition of ["team", "personal"] as const) {
    const titles = settingsSidebarItems(edition, false).map(
      (item) => item.title,
    );
    expect(titles).not.toContain("What I learned from you");
    expect(titles).not.toContain("Browsers");
    expect(titles).not.toContain("Automatic learning");
  }
});

test("an installation with Intelligence keeps every row", () => {
  const titles = settingsSidebarItems("personal", true).map(
    (item) => item.title,
  );
  expect(titles).toContain("What I learned from you");
  expect(titles).toContain("Browsers");
  expect(titles).toContain("Skills");
});
