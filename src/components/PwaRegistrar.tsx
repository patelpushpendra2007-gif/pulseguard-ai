'use client';

import { useEffect } from 'react';
import { flushOfflineOutboxClient } from '@/lib/offline/outbox';

export default function PwaRegistrar() {
  useEffect(() => {
    if (typeof window === 'undefined') return;

    // flushOfflineOutboxClient serializes itself, so overlapping triggers are safe.
    const flushOutbox = () => {
      flushOfflineOutboxClient()
        .then((flushed) => {
          window.dispatchEvent(
            new CustomEvent('pulseguard-outbox-updated', { detail: { flushedCount: flushed } })
          );
        })
        .catch(() => undefined);
    };

    const handleSwMessage = (event: MessageEvent) => {
      if (event.data?.type === 'PULSEGUARD_OUTBOX_SYNCED') {
        window.dispatchEvent(
          new CustomEvent('pulseguard-outbox-updated', { detail: event.data })
        );
      } else if (event.data?.type === 'PULSEGUARD_OUTBOX_NEEDS_PAGE_FLUSH') {
        // The SW's stored token expired; the page can flush with a fresh session token.
        flushOutbox();
      }
    };

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker
        .register('/sw.js', { scope: '/' })
        .catch(() => undefined);

      navigator.serviceWorker.addEventListener('message', handleSwMessage);
    }

    window.addEventListener('online', flushOutbox);
    if (navigator.onLine) {
      flushOutbox();
    }

    return () => {
      window.removeEventListener('online', flushOutbox);
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', handleSwMessage);
      }
    };
  }, []);

  return null;
}
