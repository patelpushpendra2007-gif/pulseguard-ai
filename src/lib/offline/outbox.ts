// Real IndexedDB Offline SOS Outbox & Background Sync / BLE Mesh Broadcast Utility

import { getSupabaseBrowserClient } from '@/lib/supabase/client';

const DB_NAME = 'pulseguard-offline-db';
const DB_VERSION = 2;
const STORE_NAME = 'sos_outbox';

export interface OfflineSosOutboxItem {
  localId: string;
  createdAt: string;
  synced: boolean;
  syncedAt?: string;
  supabaseUrl: string;
  supabaseAnonKey: string;
  accessToken: string;
  incidentRow: Record<string, unknown>;
  notifyPayload: Record<string, unknown> | null;
  smsFrame64BBase64: string;
  /** Rejected by the server (4xx other than 401/408/429); will not be retried. */
  failed?: boolean;
  lastError?: string;
  /** Epoch ms until which a page or the service worker is delivering this item. */
  inFlightUntil?: number;
}

// Long enough for one POST + notify; a crashed flusher only blocks the item this long.
const IN_FLIGHT_LEASE_MS = 60_000;
const FLUSH_LOCK_NAME = 'pulseguard-sos-flush';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (event) => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'localId' });
      }
      if (event.oldVersion < 2 && db.objectStoreNames.contains(STORE_NAME)) {
        const store = req.transaction?.objectStore(STORE_NAME);
        const cursorRequest = store?.openCursor();
        if (cursorRequest) {
          cursorRequest.onsuccess = () => {
            const cursor = cursorRequest.result;
            if (!cursor) return;
            const item = cursor.value as OfflineSosOutboxItem & {
              smsFrame52BBase64?: string;
            };
            if (item.smsFrame52BBase64) {
              item.smsFrame64BBase64 = item.smsFrame52BBase64;
              delete item.smsFrame52BBase64;
            }
            if (item.incidentRow.sms_frame_52b_b64) {
              item.incidentRow.sms_frame_64b_b64 = item.incidentRow.sms_frame_52b_b64;
              delete item.incidentRow.sms_frame_52b_b64;
            }
            cursor.update(item);
            cursor.continue();
          };
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function enqueueOfflineSos(item: OfflineSosOutboxItem): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.put(item);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });

    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.ready.catch(() => null);
      if (reg && 'sync' in reg) {
        const syncReg = reg as ServiceWorkerRegistration & {
          sync?: { register: (tag: string) => Promise<void> };
        };
        await syncReg.sync?.register('pulseguard-sos-sync').catch(() => undefined);
      }
    }
    window.dispatchEvent(new CustomEvent('pulseguard-outbox-updated', { detail: { queued: 1 } }));
  } finally {
    db.close();
  }
}

type OutboxPatch = Partial<
  Pick<OfflineSosOutboxItem, 'synced' | 'syncedAt' | 'failed' | 'lastError' | 'inFlightUntil'>
>;

/** Applies `update` to one stored item in a single readwrite transaction. */
async function updateOutboxItem(
  localId: string,
  update: (row: OfflineSosOutboxItem) => OutboxPatch | null
): Promise<OfflineSosOutboxItem | null> {
  const db = await openDb();
  try {
    return await new Promise<OfflineSosOutboxItem | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const getReq = store.get(localId);
      getReq.onsuccess = () => {
        const row = getReq.result as OfflineSosOutboxItem | undefined;
        const patch = row ? update(row) : null;
        if (!row || !patch) {
          resolve(null);
          return;
        }
        const next = { ...row, ...patch };
        const putReq = store.put(next);
        putReq.onsuccess = () => resolve(next);
        putReq.onerror = () => reject(putReq.error);
      };
      getReq.onerror = () => reject(getReq.error);
    });
  } finally {
    db.close();
  }
}

/**
 * Atomically marks an item in flight. IndexedDB serializes readwrite transactions on the store,
 * so a concurrent flush (another tab or the service worker) sees the claim and skips the item.
 */
function claimOutboxItem(localId: string): Promise<OfflineSosOutboxItem | null> {
  const now = Date.now();
  return updateOutboxItem(localId, (row) =>
    row.synced || row.failed || (row.inFlightUntil ?? 0) > now
      ? null
      : { inFlightUntil: now + IN_FLIGHT_LEASE_MS }
  );
}

export async function listOfflineOutbox(): Promise<OfflineSosOutboxItem[]> {
  try {
    const db = await openDb();
    try {
      return await new Promise<OfflineSosOutboxItem[]>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.getAll();
        req.onsuccess = () => resolve((req.result as OfflineSosOutboxItem[]) || []);
        req.onerror = () => reject(req.error);
      });
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}

export async function markOutboxItemSyncedClient(localId: string): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const getReq = store.get(localId);
      getReq.onsuccess = () => {
        const row = getReq.result as OfflineSosOutboxItem | undefined;
        if (!row) {
          resolve();
          return;
        }
        row.synced = true;
        row.syncedAt = new Date().toISOString();
        row.inFlightUntil = 0;
        row.lastError = undefined;
        const putReq = store.put(row);
        putReq.onsuccess = () => resolve();
        putReq.onerror = () => reject(putReq.error);
      };
      getReq.onerror = () => reject(getReq.error);
    });
  } finally {
    db.close();
  }
}

export async function eraseOfflineOutboxLocal(): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.clear();
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

export async function clearOfflineOutbox(): Promise<void> {
  try {
    await eraseOfflineOutboxLocal();
  } catch {
    // Preserve legacy best-effort behavior; privacy actions can use the strict erasure function.
  }
}

async function freshAccessToken(item: OfflineSosOutboxItem): Promise<string> {
  // The token saved at queue time expires after ~1 h; use the live (auto-refreshed) session
  // when it belongs to the same user as the queued incident.
  try {
    const { data } = (await getSupabaseBrowserClient()?.auth.getSession()) ?? { data: null };
    const session = data?.session;
    if (session?.access_token && session.user.id === item.incidentRow.victim_id) {
      return session.access_token;
    }
  } catch {
    // fall back to the stored token
  }
  return item.accessToken;
}

async function deliverOutboxItem(item: OfflineSosOutboxItem): Promise<boolean> {
  const accessToken = await freshAccessToken(item);
  if (!item.supabaseUrl || !item.supabaseAnonKey || !accessToken) {
    await updateOutboxItem(item.localId, () => ({
      inFlightUntil: 0,
      lastError: 'Sign in again to deliver this SOS.',
    }));
    return false;
  }

  let res: Response;
  try {
    // client_ref is UNIQUE: a retry of an already-delivered SOS is ignored, not duplicated.
    res = await fetch(`${item.supabaseUrl}/rest/v1/incidents?on_conflict=client_ref`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: item.supabaseAnonKey,
        Authorization: `Bearer ${accessToken}`,
        Prefer: 'resolution=ignore-duplicates,return=representation',
      },
      body: JSON.stringify({
        ...item.incidentRow,
        client_ref: item.localId,
        created_at: item.createdAt,
      }),
    });
  } catch {
    // Still offline: release the claim and keep it queued for the next retry.
    await updateOutboxItem(item.localId, () => ({ inFlightUntil: 0 })).catch(() => null);
    return false;
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    const retryable = res.status === 401 || res.status === 408 || res.status === 429 || res.status >= 500;
    const message = `HTTP ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`;
    await updateOutboxItem(item.localId, () =>
      retryable
        ? {
            inFlightUntil: 0,
            lastError: res.status === 401 ? 'Sign in again to deliver this SOS.' : message,
          }
        : { inFlightUntil: 0, failed: true, lastError: message }
    ).catch(() => null);
    return false;
  }

  // An ignored duplicate returns no rows: it was delivered (and notified) earlier.
  const insertedRows = (await res.json().catch(() => [])) as Array<{ id: string }>;
  const incidentId = insertedRows[0]?.id;
  if (item.notifyPayload && incidentId) {
    await fetch('/api/dispatch/notify', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ incidentId }),
    }).catch(() => undefined);
  }
  await markOutboxItemSyncedClient(item.localId);
  return true;
}

async function flushOutboxOnce(): Promise<number> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return 0;
  const items = await listOfflineOutbox();
  let flushed = 0;

  for (const listed of items) {
    if (listed.synced || listed.failed) continue;
    const item = await claimOutboxItem(listed.localId).catch(() => null);
    if (!item) continue;
    if (await deliverOutboxItem(item)) flushed++;
  }

  return flushed;
}

let inFlightFlush: Promise<number> | null = null;

/**
 * Flushes the outbox once at a time. The SW sync, the `online` event, page mount and the manual
 * button can all call this concurrently; without serialization the same SOS was POSTed twice.
 */
export async function flushOfflineOutboxClient(): Promise<number> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return 0;
  const locks = (navigator as Navigator & { locks?: LockManager }).locks;
  if (locks?.request) {
    return locks.request(FLUSH_LOCK_NAME, () => flushOutboxOnce());
  }
  inFlightFlush ??= flushOutboxOnce().finally(() => {
    inFlightFlush = null;
  });
  return inFlightFlush;
}
