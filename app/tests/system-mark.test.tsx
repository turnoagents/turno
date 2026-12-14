import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { render } from "@testing-library/react";
import { SystemMark } from "@/components/phone/system-mark";

/** The phone's mark follows what the system says, in one place, for every row that draws it. */
beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());

function markOf(name: string, system: string): string | null {
  const view = render(<SystemMark name={name} system={system} />);
  const mark = view.container.querySelector("[data-system]");
  return mark?.getAttribute("data-system") ?? null;
}

test("Apple for an iPhone or an iPad, Android for an Android, generic when unknown", () => {
  expect(markOf("iPhone de Ana", "iOS 19")).toBe("ios");
  expect(markOf("iPad de Ana", "iPadOS 19")).toBe("ios");
  expect(markOf("Pixel 9", "Android 16")).toBe("android");
  expect(markOf("Aparelho", "")).toBe("generic");
  expect(markOf("Mac", "macOS 15")).toBe("generic");
});
