import { describe, expect, test } from "bun:test";
import { notificationDestination } from "../src/links";

/*
 * WHERE A TAP ON A NOTIFICATION GOES (`MOBILE-APP` #122). The server sends `turno://` now; a
 * notification queued before the rename carries `openbotmobile://`, and it must still open the right
 * screen instead of doing nothing. Anything that is not a known screen in one of those two schemes
 * opens nothing: the link comes from outside the app.
 */
describe("a notification's link", () => {
  test("opens a conversation, in either scheme", () => {
    for (const scheme of ["turno", "openbotmobile"])
      expect(
        notificationDestination({
          url: `${scheme}://conversation?channelId=channel-a`,
        }),
      ).toEqual({
        pathname: "/conversation",
        params: { channelId: "channel-a" },
      });
  });

  test("opens the approvals inbox with the request named", () => {
    expect(
      notificationDestination({
        url: "turno://approvals?channelId=c&requestId=q1",
      }),
    ).toEqual({
      pathname: "/approvals",
      params: { channelId: "c", requestId: "q1" },
    });
  });

  test("a ping opens Needs you, which names no conversation", () => {
    expect(notificationDestination({ url: "turno://needs-you" })).toEqual({
      pathname: "/needs-you",
      params: {},
    });
    expect(
      notificationDestination({ url: "openbotmobile://needs-you" }),
    ).toEqual({ pathname: "/needs-you", params: {} });
  });

  test("another app's link, or a screen this app does not have, opens nothing", () => {
    for (const url of [
      "https://turno.example.com/conversation?channelId=c",
      "other://conversation?channelId=c",
      "turno://outra-tela?channelId=c",
      "turno://conversation",
      "turno://conversation?channelId=c#frag",
      "turno://user:pass@conversation?channelId=c",
    ])
      expect({ url, destination: notificationDestination({ url }) }).toEqual({
        url,
        destination: null,
      });
  });
});
