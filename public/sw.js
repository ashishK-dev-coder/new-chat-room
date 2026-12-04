// Ephemeral Document Collaboration Service Worker
// Enables native mobile system notifications, lockscreen wake-up, and phone chime alerts

const SW_META_CACHE = 'word-sw-meta-v1';
const AUTHOR_ID_CACHE_KEY = '/__sw_device_author_id__';

self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

let lastActiveReportTime = 0;
let isClientActivelyFocused = false;
let registeredAuthorId = null;

async function persistAuthorId(authorId) {
  if (authorId !== 'author-1' && authorId !== 'author-2') return;
  registeredAuthorId = authorId;
  try {
    const cache = await caches.open(SW_META_CACHE);
    await cache.put(AUTHOR_ID_CACHE_KEY, new Response(authorId));
  } catch {
    // ignore
  }
}

async function getDeviceAuthorId() {
  if (registeredAuthorId === 'author-1' || registeredAuthorId === 'author-2') {
    return registeredAuthorId;
  }
  try {
    const cache = await caches.open(SW_META_CACHE);
    const res = await cache.match(AUTHOR_ID_CACHE_KEY);
    if (res) {
      const text = (await res.text()).trim();
      if (text === 'author-1' || text === 'author-2') {
        registeredAuthorId = text;
        return text;
      }
    }
  } catch {
    // ignore
  }
  return null;
}

// Real-time heartbeat & author identity sync from document tab
self.addEventListener('message', (event) => {
  if (!event.data) return;

  if (event.data.type === 'SET_AUTHOR_IDENTITY') {
    if (event.data.authorId === 'author-1' || event.data.authorId === 'author-2') {
      event.waitUntil(persistAuthorId(event.data.authorId));
    }
  } else if (event.data.type === 'CLIENT_STATE') {
    isClientActivelyFocused = Boolean(event.data.isActivelyFocused);
    lastActiveReportTime = event.data.timestamp || Date.now();
    if (event.data.authorId === 'author-1' || event.data.authorId === 'author-2') {
      event.waitUntil(persistAuthorId(event.data.authorId));
    }
  }
});

// High-Urgency Web Push Handler: Wakes up phone from lock screen & Doze mode
self.addEventListener('push', (event) => {
  let payload = {
    title: 'Document Notice',
    body: 'New clause updated in document framework.',
  };

  try {
    if (event.data) {
      const parsed = event.data.json();
      if (parsed) {
        payload = parsed;
      }
    }
  } catch {
    // fallback
  }

  event.waitUntil(
    (async () => {
      // 1. Strict Author Isolation: Never notify Author 1 on mobile when Author 1 sent from laptop (or vice versa)
      const deviceAuthorId = await getDeviceAuthorId();
      if (
        deviceAuthorId &&
        payload.targetAuthorId &&
        (payload.targetAuthorId === 'author-1' || payload.targetAuthorId === 'author-2') &&
        payload.targetAuthorId !== deviceAuthorId
      ) {
        return;
      }
      if (
        deviceAuthorId &&
        payload.senderId &&
        payload.senderId === deviceAuthorId
      ) {
        return;
      }

      const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const hasFocusedClient = clientList.some(
        (client) => client.visibilityState === 'visible' && client.focused
      );

      // Only suppress push if heartbeat is fresh (< 10s) AND user is unlocked & actively looking at chat
      const isHeartbeatFresh = Date.now() - lastActiveReportTime < 10000;
      const isUserActivelyLookingAtChat =
        isClientActivelyFocused && isHeartbeatFresh && hasFocusedClient;

      if (isUserActivelyLookingAtChat) {
        return;
      }

      const notifTag =
        payload.tag ||
        (payload.messageId ? `doc-notice-${payload.messageId}` : `doc-notice-${Date.now()}`);

      // Screen is OFF, phone is locked, tab is hidden, or document is locked in Protected View:
      // Show system notification on lock screen, play default phone sound, and vibrate!
      return self.registration.showNotification(payload.title || 'Document Notice', {
        body: payload.body || 'New clause updated in document framework.',
        icon: '/file.svg',
        badge: '/file.svg',
        tag: notifTag,
        renotify: true,
        silent: false, // Ensures default phone notification chime/ringtone plays
        vibrate: [350, 150, 350], // Crisp alert vibration
        data: {
          url: '/',
        },
      });
    })()
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      // Focus open Word window if available
      for (let i = 0; i < clientList.length; i++) {
        const client = clientList[i];
        if ('focus' in client) {
          return client.focus();
        }
      }
      // Otherwise open the document window
      if (self.clients.openWindow) {
        return self.clients.openWindow('/');
      }
    })
  );
});
