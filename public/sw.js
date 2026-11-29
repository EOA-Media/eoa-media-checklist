const DEFAULT_NOTIFICATION = {
  title: 'EOA Media Checklist',
  body: 'You have a checklist update.',
  url: '/checklist',
};

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let payload = DEFAULT_NOTIFICATION;

  if (event.data) {
    try {
      payload = { ...DEFAULT_NOTIFICATION, ...event.data.json() };
    } catch {
      payload = { ...DEFAULT_NOTIFICATION, body: event.data.text() };
    }
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: '/pwa-192.png',
      badge: '/pwa-192.png',
      tag: payload.tag || 'eoa-checklist-update',
      data: { url: payload.url || '/checklist' },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const destination = new URL(
    event.notification.data?.url || '/checklist',
    self.location.origin
  ).href;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) {
          client.navigate(destination);
          return client.focus();
        }
      }

      return self.clients.openWindow(destination);
    })
  );
});
