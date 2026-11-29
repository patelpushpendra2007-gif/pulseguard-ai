'use client';

import { useMemo, useState, useSyncExternalStore } from 'react';
import { Copy, MessageSquare, Wifi, WifiOff } from 'lucide-react';
import type { TriggerType } from '@/types/pulseguard';

interface OfflineSmsFallbackProps {
  latitude: number | null;
  longitude: number | null;
  geohash: string | null;
  emergencyType: TriggerType;
  bloodGroup: string | null;
  allergies: string | null;
  medicalConditions: string | null;
}

const TRIGGER_LABELS: Record<TriggerType, string> = {
  MANUAL_SOS: 'Manual SOS',
  SAFEWORD_VOICE: 'Voice safeword SOS',
  PPG_BIOMETRIC_DISTRESS: 'Biometric distress',
  AUTOMOTIVE_CRASH_OBD: 'Vehicle crash',
  AUTOMOTIVE_ROLLOVER_IMU: 'Vehicle rollover',
  PULSEBOX_HARDWARE_SOS: 'PulseBox hardware SOS',
};

function subscribeToNetworkStatus(callback: () => void): () => void {
  window.addEventListener('online', callback);
  window.addEventListener('offline', callback);
  return () => {
    window.removeEventListener('online', callback);
    window.removeEventListener('offline', callback);
  };
}

function getNetworkStatus(): boolean {
  return navigator.onLine;
}

export default function OfflineSmsFallback({
  latitude,
  longitude,
  geohash,
  emergencyType,
  bloodGroup,
  allergies,
  medicalConditions,
}: OfflineSmsFallbackProps) {
  const isOnline = useSyncExternalStore(subscribeToNetworkStatus, getNetworkStatus, () => true);
  const [simulateOffline, setSimulateOffline] = useState(false);
  const [copyStatus, setCopyStatus] = useState<string | null>(null);
  const isOffline = !isOnline || simulateOffline;
  const smsBody = useMemo(() => {
    const location =
      latitude !== null && longitude !== null
        ? `GPS: ${latitude.toFixed(6)}, ${longitude.toFixed(6)}`
        : geohash
          ? `GeoHash: ${geohash}`
          : 'GPS: unavailable';
    const medicalInfo = [
      allergies?.trim() ? `Allergies: ${allergies.trim()}` : null,
      medicalConditions?.trim() ? `Conditions: ${medicalConditions.trim()}` : null,
    ]
      .filter(Boolean)
      .join('; ');
    return [
      'PULSEGUARD EMERGENCY SOS — Please dispatch help.',
      `Emergency type: ${TRIGGER_LABELS[emergencyType]}.`,
      location,
      bloodGroup ? `Blood group: ${bloodGroup}.` : null,
      medicalInfo ? `Medical info: ${medicalInfo}.` : null,
      'Call back via 112 if needed.',
    ]
      .filter(Boolean)
      .join(' ');
  }, [allergies, bloodGroup, emergencyType, geohash, latitude, longitude, medicalConditions]);

  const smsUri = useMemo(() => `sms:112?body=${encodeURIComponent(smsBody)}`, [smsBody]);

  const copyPayload = async () => {
    setCopyStatus(null);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(smsBody);
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = smsBody;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        const copied = document.execCommand('copy');
        textarea.remove();
        if (!copied) throw new Error('Clipboard access is unavailable in this browser.');
      }
      setCopyStatus('SMS payload copied.');
    } catch (reason) {
      setCopyStatus(
        reason instanceof Error ? reason.message : 'Could not copy the SMS payload.'
      );
    }
  };

  return (
    <section className="rounded-2xl border border-slate-800 bg-[#0B1120] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-bold text-white">
            <MessageSquare className="h-4 w-4 text-amber-300" />
            Offline SMS fallback · 112
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Prepares a plain-text emergency message with your latest available location and saved
            medical details.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[10px] font-semibold ${
              isOffline
                ? 'border-red-500/40 bg-red-950/30 text-red-200'
                : 'border-emerald-500/30 bg-emerald-950/30 text-emerald-200'
            }`}
          >
            {isOffline ? <WifiOff className="h-3 w-3" /> : <Wifi className="h-3 w-3" />}
            {simulateOffline && isOnline ? 'DEMO OFFLINE' : isOffline ? 'OFFLINE' : 'ONLINE'}
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={simulateOffline}
            onClick={() => setSimulateOffline((current) => !current)}
            className={`rounded-lg border px-2.5 py-1.5 text-[10px] font-semibold ${
              simulateOffline
                ? 'border-amber-500/40 bg-amber-950/30 text-amber-200'
                : 'border-slate-700 bg-slate-900 text-slate-300'
            }`}
          >
            Simulate Offline Mode: {simulateOffline ? 'ON' : 'OFF'}
          </button>
        </div>
      </div>

      {isOffline && (
        <div className="mt-4 rounded-xl border border-amber-500/25 bg-amber-950/10 p-3">
          <div className="flex flex-wrap gap-2">
            <a
              href={smsUri}
              className="inline-flex items-center gap-2 rounded-lg bg-amber-600 px-3 py-2 text-xs font-bold text-white hover:bg-amber-500"
            >
              <MessageSquare className="h-3.5 w-3.5" />
              Open SMS to 112
            </a>
            <button
              type="button"
              onClick={() => void copyPayload()}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-200 hover:border-cyan-500/40"
            >
              <Copy className="h-3.5 w-3.5" />
              Copy SMS Payload
            </button>
          </div>
          <details className="mt-3">
            <summary className="cursor-pointer text-[11px] font-medium text-slate-400">
              Preview message (contains emergency location and medical information)
            </summary>
            <p className="mt-2 whitespace-pre-wrap break-words rounded-lg bg-slate-950/70 p-3 font-mono text-[11px] leading-5 text-slate-300">
              {smsBody}
            </p>
          </details>
          {copyStatus && (
            <p role="status" className="mt-2 text-[11px] text-emerald-300">
              {copyStatus}
            </p>
          )}
          <p className="mt-2 text-[10px] leading-4 text-amber-100/70">
            SMS is not encrypted. Review the message before sending; on a laptop, use Copy SMS
            Payload for a demo.
          </p>
        </div>
      )}
    </section>
  );
}
