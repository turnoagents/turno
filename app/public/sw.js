/*
 * Turno's web push worker (#282). Deliberately small: it receives a push, shows one notification,
 * and opens the page the payload names. It keeps no cache and makes no network request of its own,
 * so an old worker can never serve a stale app.
 *
 * The payload is the server's: `{ title, body, url, icon? }`, or the same fields under
 * `notification` with the URL under `data` (the shape a generic web-push library emits). Both are
 * accepted here so the worker and the sender can evolve without a silent blank notification.
 */

self.addEventListener("push", (event) => {
  let payload = {};
  if (event.data) {
    try {
      payload = event.data.json();
    } catch {
      payload = { body: event.data.text() };
    }
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    payload = {};

  const notification =
    payload.notification &&
    typeof payload.notification === "object" &&
    !Array.isArray(payload.notification)
      ? payload.notification
      : payload;
  const data =
    payload.data &&
    typeof payload.data === "object" &&
    !Array.isArray(payload.data)
      ? payload.data
      : {};
  const title =
    typeof notification.title === "string" && notification.title.trim()
      ? notification.title
      : "Turno";
  const body = typeof notification.body === "string" ? notification.body : "";
  const icon =
    typeof notification.icon === "string" && notification.icon
      ? notification.icon
      : "/icon-512.png";
  const url =
    typeof data.url === "string" && data.url
      ? data.url
      : typeof payload.url === "string" && payload.url
        ? payload.url
        : "/";

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon,
      badge: "/icon-512.png",
      data: { url },
      ...(typeof payload.tag === "string" && payload.tag
        ? { tag: payload.tag }
        : {}),
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(
    event.notification.data?.url ? event.notification.data.url : "/",
    self.location.origin,
  ).href;

  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      for (const client of windows) {
        if (new URL(client.url).origin !== self.location.origin) continue;
        await client.focus();
        if (client.url !== target && typeof client.navigate === "function") {
          try {
            await client.navigate(target);
          } catch {
            // The tab may have navigated itself in the meantime; focusing it is still the useful
            // half of the click.
          }
        }
        return;
      }
      await self.clients.openWindow(target);
    })(),
  );
});
