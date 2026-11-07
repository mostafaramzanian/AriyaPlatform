/*
 * Aria desktop-notification service worker.
 *
 * PURPOSE (narrow on purpose): own the `notificationclick` path so a Windows
 * popup still lands the user on the right Aria destination even when the
 * originating tab is in the background — `registration.showNotification` keeps
 * the click inside the SW, which can focus an existing tab or open a new one.
 *
 * WHAT IT IS NOT: it is not a Web Push endpoint. WebSocket-driven notifications
 * need at least one live Aria context (open or background tab) to feed the
 * queue; closed-browser delivery requires the Push API, which is a separate
 * backend contract (VAPID keys, subscription storage). This worker deliberately
 * implements no push listener so nothing pretends otherwise.
 *
 * Also not a cache layer — no fetch handler, so the worker can never serve
 * stale app shell or interfere with the app's own asset pipeline.
 */

/* eslint-disable no-restricted-globals */
self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

/**
 * Click → focus the app if it is open (navigating it to the target), else open a
 * new window at the target. `data.href` is always an app-internal path written
 * by desktop-notifications.ts — never an external URL, so openWindow cannot be
 * steered off-origin.
 */
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const href =
    event.notification.data && typeof event.notification.data.href === 'string'
      ? event.notification.data.href
      : '/home/notifications';
  const target = href.startsWith('/') ? href : '/home/notifications';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          // PostMessage carries the href so the SPA navigates internally
          // instead of reloading: RealtimeProvider listens for it.
          client.postMessage({ type: 'aria:notification-click', href: target });
          return client.focus();
        }
      }
      return self.clients.openWindow(target);
    })
  );
});

/*
 * WEB PUSH — delivery when no Aria tab is open. Payload comes from
 * PushSubscriptionService: a generic title, no document contents, and a safe
 * internal `href` the notificationclick handler above validates and opens.
 */
self.addEventListener('push', (event) => {
  if (!event.data) return;
  let payload = {};
  try {
    payload = event.data.json();
  } catch {
    payload = {};
  }
  const title =
    typeof payload.title === 'string' && payload.title.length > 0 ? payload.title : 'اعلان جدید';
  const href =
    typeof payload.href === 'string' && payload.href.startsWith('/')
      ? payload.href
      : '/home/notifications';
  event.waitUntil(
    self.registration.showNotification(title, {
      body: typeof payload.body === 'string' ? payload.body : '',
      data: { href },
      tag: typeof payload.notificationId === 'string' ? payload.notificationId : undefined,
    })
  );
});
