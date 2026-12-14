// Adapted from CopilotKit/OpenBot PR #2965, commit 4b3cb9f88dd425076108975fcb47140b2d53f4fd (MIT).
import { describe, expect, test } from "bun:test";
import {
  HTML_ONLY_PREFIX,
  NATIVE_UI_GUIDANCE,
  NATIVE_UI_GUIDANCE_DESCRIPTION,
  offersNativeCatalog,
  withNativeUiGuidance,
} from "@/lib/copilot/a2ui-guidance";
import { GENERATIVE_UI_DESIGN_SKILL } from "@/lib/copilot/generative-ui";

describe("native A2UI guidance and read_ui_guide instruction (#764)", () => {
  test("detects when a run advertises the native catalog in forwardedProps", () => {
    expect(
      offersNativeCatalog({
        copilotkit: {
          ui: { "1.0": { supportedCatalogIds: ["turno/ui@1"] } },
        },
      }),
    ).toBe(true);
    expect(offersNativeCatalog({})).toBe(false);
    expect(offersNativeCatalog(undefined)).toBe(false);
  });

  test("adds NATIVE_UI_GUIDANCE telling the Bot to call read_ui_guide once it decides to draw", () => {
    const input = {
      context: [
        { description: "Supplied facts", value: "The trip lasts three days." },
        { description: "Design", value: GENERATIVE_UI_DESIGN_SKILL },
      ],
      forwardedProps: {
        copilotkit: {
          ui: { "1.0": { supportedCatalogIds: ["turno/ui@1"] } },
        },
      },
    };
    const once = withNativeUiGuidance(input);
    expect(withNativeUiGuidance(once)).toBe(once);
    expect(once.context).toHaveLength(3);
    expect(once.context[1]?.value).toBe(
      `${HTML_ONLY_PREFIX}\n\n${GENERATIVE_UI_DESIGN_SKILL}`,
    );
    expect(once.context[2]).toEqual({
      description: NATIVE_UI_GUIDANCE_DESCRIPTION,
      value: NATIVE_UI_GUIDANCE,
    });
    expect(NATIVE_UI_GUIDANCE).toContain(
      "When read_ui_guide is offered, call it once before drawing.",
    );
  });
});
