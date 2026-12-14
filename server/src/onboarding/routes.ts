import { onboardingAboutInputSchema } from "@openbot/shared/about-you";
import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../auth/guards";
import { type ProfileStore, profilePatch } from "../people/profile";
import {
  type CentralInterestForwarder,
  createMemoryOnboardingAboutStore,
  type OnboardingAboutStore,
} from "./about-store";

/**
 * Onboarding routes (#505, #809):
 * - `/about` (GET/PUT): stores the optional "About you" answers from the final step of the tour
 *   (segment, solo/team usage, business opt-in) in `onboarding_profile`, and forwards team or
 *   business interest to central without ever blocking entry.
 * - `/profile` (GET/PUT): kept for reading/updating existing user profile data without losing data
 *   for people who already completed onboarding.
 */
export function createOnboardingRoutes(
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
  deps: {
    profile: ProfileStore;
    about?: OnboardingAboutStore;
    forwardInterest?: CentralInterestForwarder;
  },
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  const aboutStore = deps.about ?? createMemoryOnboardingAboutStore();
  routes.use("*", requireUser);

  routes.get("/profile", async (context) =>
    context.json({ profile: await deps.profile.read(context.var.actor.id) }),
  );

  routes.put("/profile", async (context) => {
    const parsed = profilePatch.safeParse(
      await context.req.json().catch(() => undefined),
    );
    if (!parsed.success)
      return context.json(
        {
          error:
            "Check the name, area, mode and up to three goals. Other needs its short text.",
        },
        400,
      );
    return context.json({
      profile: await deps.profile.save(context.var.actor.id, parsed.data),
    });
  });

  routes.get("/about", async (context) => {
    const about = await aboutStore.read(context.var.actor.id);
    return context.json({ about });
  });

  routes.put("/about", async (context) => {
    const parsed = onboardingAboutInputSchema.safeParse(
      await context.req.json().catch(() => undefined),
    );
    if (!parsed.success) {
      return context.json({ error: "Invalid onboarding answers." }, 400);
    }

    const actor = context.var.actor;
    let about = await aboutStore.save(actor.id, parsed.data);

    // Only forward to central when the person opted into team or business (#505/#809).
    if (
      deps.forwardInterest &&
      (about.usage === "team" || about.wantsBusiness)
    ) {
      const synced = await deps
        .forwardInterest({
          email: actor.email ?? null,
          segment: about.segment,
          usage: about.usage,
          wantsBusiness: about.wantsBusiness,
        })
        .catch(() => false);
      if (synced) {
        await aboutStore.markCentralSynced(actor.id);
        about = await aboutStore.read(actor.id);
      }
    }

    return context.json({ about });
  });

  return routes;
}
