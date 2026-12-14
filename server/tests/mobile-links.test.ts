import { expect, test } from "bun:test";
import { notificationDestination } from "../../mobile/src/links";

test("native push opens only known screens and preserves canonical owner-scoped conversation IDs", () => {
  expect(
    notificationDestination({
      url: "turno://conversation?channelId=channel",
    }),
  ).toEqual({ pathname: "/conversation", params: { channelId: "channel" } });
  expect(
    notificationDestination({
      url: "turno://approvals?channelId=channel&requestId=q1",
    }),
  ).toEqual({
    pathname: "/approvals",
    params: { channelId: "channel", requestId: "q1" },
  });
  for (const url of [
    "https://evil.test",
    "turno://attacker?channelId=c",
    "turno://conversation/evil?channelId=c",
    "turno://conversation",
    "turno://user:password@conversation?channelId=c",
  ])
    expect(notificationDestination({ url })).toBeNull();
});

test("a ping opens the Needs you list, and a malformed Needs you link opens nothing", () => {
  expect(notificationDestination({ url: "turno://needs-you" })).toEqual({
    pathname: "/needs-you",
    params: {},
  });
  for (const url of [
    "turno://needs-you/evil",
    "turno://needs-you?channelId=c",
    "turno://needs-you#top",
    "turno://user:password@needs-you",
    "turno://needs-you:8080",
    "https://needs-you",
    "turno://needs-yours",
  ])
    expect(notificationDestination({ url })).toBeNull();
});
