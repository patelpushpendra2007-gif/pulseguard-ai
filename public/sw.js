// PulseGuard AI Production Service Worker
// Handles offline PWA shell resilience & Background Sync of encrypted 64-byte SOS frames in IndexedDB.

const CACHE_NAME = 'pulseguard-shell-v2';
const DB_NAME = 'pulseguard-offline-db';
const DB_VERSION = 2;
const STORE_NAME = 'sos_outbox';
const IN_FLIGHT_LEASE_MS = 60000;
const FLUSH_LOCK_NAME = 'pulseguard-sos-flush';

const APP_SHELL_URLS = [
  '/',
  '/manifest.json',
  '/icons/icon-192.svg',
  '/icons/icon-512.svg',
  '/worklets/ring-buffer-processor.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL_URLS))
      .catch(() => undefined)
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          // Never let an error page or a redirect replace the cached offline shell.
          if (response.ok && response.type === 'basic') {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => undefined);
          }
          return response;
        })
        .catch(() => caches.match(request).then((cached) => cached || caches.match('/')))
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (response.ok && (url.pathname.startsWith('/_next/static/') || url.pathname.startsWith('/icons/') || url.pathname.startsWith('/worklets/'))) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => undefined);
        }
        return response;
      });
    })
  );
});

function openOutboxDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'localId' });
      }
      const store = req.transaction.objectStore(STORE_NAME);
      const cursorRequest = store.openCursor();
      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result;
        if (!cursor) return;
        const item = cursor.value;
        if (item.smsFrame52BBase64) {
          item.smsFrame64BBase64 = item.smsFrame52BBase64;
          delete item.smsFrame52BBase64;
        }
        if (item.incidentRow?.sms_frame_52b_b64) {
          item.incidentRow.sms_frame_64b_b64 = item.incidentRow.sms_frame_52b_b64;
          delete item.incidentRow.sms_frame_52b_b64;
        }
        cursor.update(item);
        cursor.continue();
      };
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function getPendingOutboxItems(db) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.getAll();
    req.onsuccess = () =>
      resolve((req.result || []).filter((item) => !item.synced && !item.failed));
    req.onerror = () => reject(req.error);
  });
}

// Applies `update(record)` (returning a patch, or null to skip) in one readwrite transaction.
function updateOutboxItem(db, localId, update) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const getReq = store.get(localId);
    getReq.onsuccess = () => {
      const record = getReq.result;
      const patch = record ? update(record) : null;
      if (!record || !patch) {
        resolve(null);
        return;
      }
      const next = Object.assign({}, record, patch);
      const putReq = store.put(next);
      putReq.onsuccess = () => resolve(next);
      putReq.onerror = () => reject(putReq.error);
    };
    getReq.onerror = () => reject(getReq.error);
  });
}

// Marks the item in flight so a page flush running at the same time skips it.
function claimOutboxItem(db, localId) {
  const now = Date.now();
  return updateOutboxItem(db, localId, (record) =>
    record.synced || record.failed || (record.inFlightUntil || 0) > now
      ? null
      : { inFlightUntil: now + IN_FLIGHT_LEASE_MS }
  );
}

async function markOutboxItemSynced(db, localId) {
  return updateOutboxItem(db, localId, () => ({
    synced: true,
    syncedAt: new Date().toISOString(),
    inFlightUntil: 0,
    lastError: undefined,
  }));
}

async function notifyClients(message) {
  const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of clients) {
    client.postMessage(message);
  }
}

async function flushOfflineSosOutboxUnlocked() {
  let db;
  try {
    db = await openOutboxDb();
    const pending = await getPendingOutboxItems(db);
    let flushedCount = 0;
    let needsPageFlush = false;

    for (const listed of pending) {
      if (!listed.supabaseUrl || !listed.supabaseAnonKey || !listed.incidentRow) {
        continue;
      }
      const item = await claimOutboxItem(db, listed.localId).catch(() => null);
      if (!item) continue;
      if (!item.accessToken) {
        // Only the page can get a session token.
        await updateOutboxItem(db, item.localId, () => ({ inFlightUntil: 0 })).catch(() => null);
        needsPageFlush = true;
        continue;
      }

      let res;
      try {
        res = await fetch(`${item.supabaseUrl}/rest/v1/incidents?on_conflict=client_ref`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: item.supabaseAnonKey,
            Authorization: `Bearer ${item.accessToken}`,
            Prefer: 'resolution=ignore-duplicates,return=representation',
          },
          body: JSON.stringify(
            Object.assign({}, item.incidentRow, {
              client_ref: item.localId,
              created_at: item.createdAt,
            })
          ),
        });
      } catch {
        // Still offline or transient error; retry on next sync event
        await updateOutboxItem(db, item.localId, () => ({ inFlightUntil: 0 })).catch(() => null);
        continue;
      }

      if (!res.ok) {
        const detail = await res.text().catch(() => '');
        const status = res.status;
        const retryable = status === 401 || status === 408 || status === 429 || status >= 500;
        if (status === 401) {
          // The stored token expired; the SW has no session to refresh it, so leave the item
          // for the page, which flushes with a fresh token.
          needsPageFlush = true;
        }
        const message = `HTTP ${status}${detail ? `: ${detail.slice(0, 200)}` : ''}`;
        await updateOutboxItem(db, item.localId, () =>
          retryable
            ? {
                inFlightUntil: 0,
                lastError: status === 401 ? 'Sign in again to deliver this SOS.' : message,
              }
            : { inFlightUntil: 0, failed: true, lastError: message }
        ).catch(() => null);
        continue;
      }

      // An ignored duplicate returns no rows: it was delivered (and notified) earlier.
      const insertedRows = await res.json().catch(() => []);
      const incidentId = insertedRows[0] && insertedRows[0].id;
      if (item.notifyPayload && incidentId) {
        await fetch('/api/dispatch/notify', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${item.accessToken}`,
          },
          body: JSON.stringify({ incidentId }),
        }).catch(() => undefined);
      }
      await markOutboxItemSynced(db, item.localId);
      flushedCount++;
    }

    if (flushedCount > 0) {
      await notifyClients({ type: 'PULSEGUARD_OUTBOX_SYNCED', flushedCount });
    }
    if (needsPageFlush) {
      await notifyClients({ type: 'PULSEGUARD_OUTBOX_NEEDS_PAGE_FLUSH' });
    }
  } finally {
    if (db) db.close();
  }
}

// Shares the page's lock so the SW and an open tab never flush at the same time.
function flushOfflineSosOutbox() {
  const locks = self.navigator && self.navigator.locks;
  if (locks && typeof locks.request === 'function') {
    return locks.request(FLUSH_LOCK_NAME, () => flushOfflineSosOutboxUnlocked());
  }
  return flushOfflineSosOutboxUnlocked();
}

self.addEventListener('sync', (event) => {
  if (event.tag === 'pulseguard-sos-sync') {
    event.waitUntil(flushOfflineSosOutbox());
  }
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'FLUSH_SOS_OUTBOX') {
    event.waitUntil(flushOfflineSosOutbox());
  }
});
