'use client';

import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { formatDistance, formatEta } from '@/lib/geohash';

const REFRESH_MS = 15_000;

interface DemoIncidentData {
  id: string;
  status: string;
  emergency_type: string;
  lat: number;
  lng: number;
  responder_name: string;
  eta: string;
}

const DEMO_INCIDENT: DemoIncidentData = {
  id: 'demo000',
  status: 'EN_ROUTE',
  emergency_type: 'CODE_BLUE_SOS',
  lat: 32.6228,
  lng: 75.0124,
  responder_name: 'CUJ-Samba Quick Response Unit 01',
  eta: '4 min 15 sec (1.4 km away)',
};

// The server and the browser load this module at different times (and time zones), so the
// clock is shown only in the browser; rendering it on the server breaks hydration.
const DEMO_LAST_PING = new Date().toLocaleTimeString('en-IN');
const subscribeNever = () => () => undefined;

// Shape returned by /api/track/[id] (coarse, family-safe data only).
interface ActiveTrackingData {
  state: 'active';
  status: string;
  responderEtaSeconds: number | null;
  responderDistanceMeters: number | null;
  assignedHospital: string;
  greenCorridor: {
    ambulanceDispatched: boolean;
    trafficCleared: boolean;
    hospitalPreAlertPrepared: boolean;
  };
  expiresAt: string;
}

type TrackResponse = ActiveTrackingData | { state: 'closed' } | { state: 'expired' };

type TrackState =
  | { kind: 'loading' }
  | { kind: 'active'; data: ActiveTrackingData; fetchedAt: string; refreshError: string | null }
  | { kind: 'closed' }
  | { kind: 'expired' }
  | { kind: 'not_found' }
  | { kind: 'error'; message: string };

const STATUS_LABELS: Record<string, string> = {
  ACTIVE: 'Alert received · finding a responder',
  DISPATCHED: 'Responder assigned',
  EN_ROUTE: 'Responder on the way',
  STABILIZED: 'Patient stabilized',
};

export default function FamilyTrackPage() {
  const params = useParams();
  const rawId = params?.id;
  const id = (Array.isArray(rawId) ? rawId[0] : rawId) || 'demo000';
  // Only explicit demo links show the synthetic preview; real ids never fall back to it.
  const isDemo = id.toLowerCase().startsWith('demo');

  if (isDemo) return <DemoTracking id={id} />;
  return <LiveTracking key={id} id={id} />;
}

function LiveTracking({ id }: { id: string }) {
  const [state, setState] = useState<TrackState>({ kind: 'loading' });

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;

    const load = async () => {
      let next: TrackState;
      try {
        const res = await fetch(`/api/track/${encodeURIComponent(id)}`, { cache: 'no-store' });
        if (res.status === 404) {
          next = { kind: 'not_found' };
        } else if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { error?: string } | null;
          next = {
            kind: 'error',
            message: body?.error || `Tracking service returned ${res.status}.`,
          };
        } else {
          const body = (await res.json()) as TrackResponse;
          next =
            body.state === 'active'
              ? {
                  kind: 'active',
                  data: body,
                  fetchedAt: new Date().toLocaleTimeString('en-IN'),
                  refreshError: null,
                }
              : { kind: body.state };
        }
      } catch {
        next = { kind: 'error', message: 'Could not reach the tracking service.' };
      }
      if (cancelled) return;

      // Keep showing the last good status if a background refresh fails.
      setState((prev) =>
        next.kind === 'error' && prev.kind === 'active'
          ? { ...prev, refreshError: next.message }
          : next
      );
      // Keep refreshing until the incident is closed, expired or unknown.
      if (next.kind === 'active' || next.kind === 'error') {
        timer = window.setTimeout(() => void load(), REFRESH_MS);
      }
    };

    void load();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [id]);

  const badge =
    state.kind === 'loading'
      ? 'SYNCING...'
      : state.kind === 'active'
        ? state.data.status
        : state.kind === 'closed'
          ? 'CLOSED'
          : state.kind === 'expired'
            ? 'EXPIRED'
            : state.kind === 'not_found'
              ? 'NOT FOUND'
              : 'UNAVAILABLE';

  return (
    <TrackingShell id={id} badge={badge}>
      {state.kind === 'loading' && (
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-6 text-center text-sm text-slate-400">
          Loading live tracking status…
        </div>
      )}

      {state.kind === 'not_found' && (
        <Notice tone="amber" title="Tracking link not found or expired">
          This link does not match an active emergency. Tracking links stop working 24 hours
          after the alert. Please check the link you were sent, or call 112 for help.
        </Notice>
      )}

      {state.kind === 'expired' && (
        <Notice tone="amber" title="Tracking link expired">
          Live tracking is only available for 24 hours after an alert. Call 112 for an update on
          this emergency.
        </Notice>
      )}

      {state.kind === 'closed' && (
        <Notice tone="emerald" title="Emergency closed">
          Responders have closed this incident, so live tracking has ended.
        </Notice>
      )}

      {state.kind === 'error' && (
        <Notice tone="red" title="Tracking status unavailable">
          {state.message} We will keep retrying every {REFRESH_MS / 1000} seconds.
        </Notice>
      )}

      {state.kind === 'active' && (
        <>
          {state.refreshError && (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
              Could not refresh ({state.refreshError}). Showing the last known status.
            </div>
          )}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
              <p className="text-xs text-slate-400">Current Status</p>
              <p className="mt-1 text-base font-semibold text-rose-400">
                {STATUS_LABELS[state.data.status] ?? state.data.status}
              </p>
              <p className="mt-3 text-xs text-slate-400">Receiving Hospital</p>
              <p className="mt-0.5 text-sm text-slate-200">{state.data.assignedHospital}</p>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
              <p className="text-xs text-slate-400">Estimated Arrival (ETA)</p>
              <p className="mt-1 text-base font-semibold text-emerald-400">
                {state.data.responderEtaSeconds === null
                  ? 'Awaiting responder location'
                  : formatEta(state.data.responderEtaSeconds)}
              </p>
              <p className="mt-3 text-xs text-slate-400">Responder Distance (approx.)</p>
              <p className="mt-0.5 text-sm text-slate-200">
                {state.data.responderDistanceMeters === null
                  ? 'Not yet available'
                  : `≈ ${formatDistance(state.data.responderDistanceMeters)}`}
              </p>
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 text-xs">
            <p className="text-slate-400">Green Corridor</p>
            <ul className="mt-2 space-y-1 text-slate-200">
              <li>
                108 ambulance:{' '}
                {state.data.greenCorridor.ambulanceDispatched ? 'Dispatched' : 'Pending'}
              </li>
              <li>
                Traffic clearance:{' '}
                {state.data.greenCorridor.trafficCleared ? 'Cleared' : 'Pending'}
              </li>
              <li>
                Hospital pre-alert:{' '}
                {state.data.greenCorridor.hospitalPreAlertPrepared ? 'Prepared' : 'Pending'}
              </li>
            </ul>
          </div>

          <div className="flex flex-wrap justify-between gap-2 text-xs text-slate-500">
            <span>Last updated: {state.fetchedAt} · refreshes every 15 s</span>
            <span>
              Link expires: {new Date(state.data.expiresAt).toLocaleString('en-IN')}
            </span>
          </div>
          <p className="text-[11px] text-slate-500">
            For privacy, the exact location is shared only with responders.
          </p>
        </>
      )}
    </TrackingShell>
  );
}

function DemoTracking({ id }: { id: string }) {
  const incident = { ...DEMO_INCIDENT, id };
  const lastPing = useSyncExternalStore(
    subscribeNever,
    () => DEMO_LAST_PING,
    () => '--:--:--'
  );
  const mapUrl = `https://www.openstreetmap.org/export/embed.html?bbox=${incident.lng - 0.015}%2C${incident.lat - 0.01}%2C${incident.lng + 0.015}%2C${incident.lat + 0.01}&layer=mapnik&marker=${incident.lat}%2C${incident.lng}`;

  return (
    <TrackingShell id={id} badge={incident.status}>
      <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
        Evaluator Demo Feed · Encrypted location &amp; responder telemetry preview (CUJ / Samba Corridor).
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <p className="text-xs text-slate-400">Incident Type</p>
          <p className="text-base font-semibold text-rose-400 mt-1">{incident.emergency_type}</p>
          <p className="text-xs text-slate-400 mt-3">Verified GPS Coordinates</p>
          <p className="text-sm font-mono text-slate-200 mt-0.5">
            {incident.lat.toFixed(4)}° N, {incident.lng.toFixed(4)}° E
          </p>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <p className="text-xs text-slate-400">Assigned Responder</p>
          <p className="text-base font-semibold text-cyan-300 mt-1">{incident.responder_name}</p>
          <p className="text-xs text-slate-400 mt-3">Estimated Arrival (ETA)</p>
          <p className="text-sm font-semibold text-emerald-400 mt-0.5">{incident.eta}</p>
        </div>
      </div>

      <div className="rounded-xl border border-slate-800 bg-slate-900/70 overflow-hidden">
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-800 text-xs text-slate-400">
          <span>Live GeoHash Beacon Map</span>
          <span>Last Ping: {lastPing}</span>
        </div>
        <iframe
          title="Live Incident Location"
          src={mapUrl}
          className="w-full h-72 border-0"
          loading="lazy"
        />
      </div>

      <a
        href={`https://www.google.com/maps?q=${incident.lat},${incident.lng}`}
        target="_blank"
        rel="noreferrer"
        className="inline-flex px-4 py-2 rounded-lg bg-cyan-500 text-slate-950 font-semibold text-sm hover:bg-cyan-400 transition"
      >
        Open in Google Maps
      </a>
    </TrackingShell>
  );
}

function TrackingShell({
  id,
  badge,
  children,
}: {
  id: string;
  badge: string;
  children: ReactNode;
}) {
  return (
    <main className="min-h-screen bg-slate-950 text-slate-100 p-4 md:p-8">
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
          <div>
            <p className="text-xs font-mono uppercase tracking-wider text-cyan-400">
              PulseGuard AI · E2EE Family Telemetry Link
            </p>
            <h1 className="text-xl md:text-2xl font-bold text-white mt-1">
              Live Emergency Tracking · #{id}
            </h1>
          </div>
          <span className="px-3 py-1 rounded-full text-xs font-semibold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
            {badge}
          </span>
        </div>

        {children}

        <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
          <Link
            href="/portal/command"
            className="px-4 py-2 rounded-lg border border-slate-700 text-slate-200 text-sm hover:bg-slate-800 transition"
          >
            ← Back to 112 Command
          </Link>
        </div>
      </div>
    </main>
  );
}

function Notice({
  tone,
  title,
  children,
}: {
  tone: 'amber' | 'emerald' | 'red';
  title: string;
  children: ReactNode;
}) {
  const toneClass =
    tone === 'amber'
      ? 'border-amber-500/40 bg-amber-500/10 text-amber-100'
      : tone === 'emerald'
        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-100'
        : 'border-red-500/40 bg-red-500/10 text-red-100';
  return (
    <div className={`rounded-xl border p-5 text-sm ${toneClass}`}>
      <p className="font-semibold">{title}</p>
      <p className="mt-1 text-xs opacity-90">{children}</p>
    </div>
  );
}
