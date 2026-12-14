import { expect, test } from "bun:test";
import type { DeliveryAccount, DeliveryBinding } from "../src/delivery/types";
import { createWorkspaceDeliveryPolicy } from "../src/delivery/workspace-mode";

test("Solo pauses company and Slack bindings, but allows an owner's personal channel", async () => {
  const personal = {
    id: "p",
    mode: "personal",
    ownerType: "person",
    ownerUserId: "a",
  } as DeliveryAccount;
  const company = {
    ...personal,
    id: "c",
    mode: "company",
    ownerType: "company",
  } as DeliveryAccount;
  const policy = createWorkspaceDeliveryPolicy({
    edition: "team",
    mode: { get: async () => "solo" },
    account: async (id) =>
      id === "p" ? personal : id === "c" ? company : null,
  });
  const binding = {
    transport: "telegram",
    ownerUserId: "a",
    accountId: "p",
    audience: "owner",
  } as DeliveryBinding;
  expect(await policy.allowBinding(binding)).toBe(true);
  expect(await policy.allowBinding({ ...binding, accountId: "c" })).toBe(false);
  expect(await policy.allowBinding({ ...binding, accountId: "unknown" })).toBe(
    false,
  );
  expect(await policy.allowBinding({ ...binding, ownerUserId: "other" })).toBe(
    false,
  );
  expect(await policy.allowBinding({ ...binding, audience: "external" })).toBe(
    false,
  );
  expect(await policy.allowBinding({ ...binding, transport: "slack" })).toBe(
    false,
  );
});

test("a mode read failure does not authorize a binding", async () => {
  const policy = createWorkspaceDeliveryPolicy({
    edition: "team",
    mode: {
      get: async () => {
        throw Error("offline");
      },
    },
    account: async () => null,
  });
  await expect(
    policy.allowBinding({ transport: "slack" } as DeliveryBinding),
  ).rejects.toThrow("offline");
});
