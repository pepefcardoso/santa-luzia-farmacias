// Minimal Service Worker for optional staff Web Push alerts (F3a-08).
// No caching, no fetch interception, no sensitive data stored.

const DEFAULT_TARGET_URL = "/admin/pedidos";

function resolveSafeAdminUrl(rawUrl) {
  if (
    typeof rawUrl === "string" &&
    rawUrl.startsWith("/admin/") &&
    !rawUrl.startsWith("//") &&
    !rawUrl.includes("://")
  ) {
    return rawUrl;
  }
  return DEFAULT_TARGET_URL;
}

self.addEventListener("push", (event) => {
  let title = "Novo pedido";
  let body = "";
  let url = DEFAULT_TARGET_URL;

  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === "object") {
        if (typeof parsed.title === "string" && parsed.title.trim()) {
          title = parsed.title.trim();
        }
        if (typeof parsed.body === "string") {
          body = parsed.body.trim();
        }
        url = resolveSafeAdminUrl(parsed.url);
      }
    } catch {
      // Ignore malformed payloads and fall back to generic notification
    }
  }

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: "/img/favicon.png",
      data: { url },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = resolveSafeAdminUrl(event.notification?.data?.url);

  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((clientList) => {
        for (const client of clientList) {
          if (
            typeof client.url === "string" &&
            client.url.includes(DEFAULT_TARGET_URL) &&
            "focus" in client
          ) {
            return client.focus();
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow(targetUrl);
        }
        return undefined;
      }),
  );
});
