'use client';

import { useCallback, useEffect, useState } from 'react';
import { Ambulance, Clock3, Hospital, Route, ShieldCheck } from 'lucide-react';
import { readDemoIncidents } from '@/lib/demo/simulation';
import { readEvaluatorIncidents } from '@/lib/demo/evaluatorData';
import { formatDistance, formatEta, haversineMeters, estimateEtaSeconds } from '@/lib/geohash';
import { getGreenCorridorState } from '@/lib/tracking/greenCorridor';
import type { IncidentStatus } from '@/types/pulseguard';

interface ActiveTrackData {
  state: 'active';
  status: IncidentStatus;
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

type TrackData = ActiveTrackData | { state: 'closed' | 'expired' };

function getLocalDemoTrack(id: string): TrackData | null {
  const incident = [...readDemoIncidents(), ...readEvaluatorIncidents()].find(
    (item) => item.id === id
  );
  if (!incident) return null;
  if (incident.status === 'CLOSED') return { state: 'closed' };

  const expiry = new Date(incident.created_at).getTime() + 24 * 60 * 60 * 1000;
  if (!Number.isFinite(expiry) || Date.now() >= expiry) return { state: 'expired' };
  const corridor = getGreenCorridorState(incident);
  const dispatchedAt = corridor.ambulanceDispatchedAt
    ? Date.parse(corridor.ambulanceDispatchedAt)
    : null;
  const responderDistance =
    incident.responder_lat !== null && incident.responder_lng !== null
      ? haversineMeters(incident.lat, incident.lng, incident.responder_lat, incident.responder_lng)
      : null;
  const eta =
    dispatchedAt !== null
      ? Math.max(
          0,
          corridor.ambulanceEtaSeconds - Math.floor((Date.now() - dispatchedAt) / 1000)
        )
      : responderDistance === null
        ? null
        : estimateEtaSeconds(responderDistance);

  return {
    state: 'active',
    status: incident.status,
    responderEtaSeconds: eta,
    responderDistanceMeters:
      responderDistance === null ? null : Math.max(0, Math.round(responderDistance / 500) * 500),
    assignedHospital: corridor.assignedHospital || 'Awaiting confirmation',
    greenCorridor: {
      ambulanceDispatched: Boolean(corridor.ambulanceDispatchedAt),
      trafficCleared: Boolean(corridor.trafficClearedAt),
      hospitalPreAlertPrepared: Boolean(corridor.hospitalPreAlertAt),
    },
    expiresAt: new Date(expiry).toISOString(),
  };
}

function statusLabel(status: IncidentStatus): string {
  return status.replace('_', ' ');
}

export default function FamilyTrackingPage({ params }: { params: Promise<{ id: string }> }) {
  const [incidentId, setIncidentId] = useState<string | null>(null);
  const [track, setTrack] = useState<TrackData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    void params.then(({ id }) => {
      if (active) setIncidentId(id);
    });
    return () => {
      active = false;
    };
  }, [params]);

  const loadTrack = useCallback(async () => {
    if (!incidentId) return;
    try {
      const response = await fetch(`/api/track/${encodeURIComponent(incidentId)}`, {
        cache: 'no-store',
      });
      const result = (await response.json()) as TrackData | { error?: string };
      const localTrack = getLocalDemoTrack(incidentId);
      if (localTrack && localTrack.state !== 'active') {
        setTrack(localTrack);
        setError(null);
        return;
      }
      if (response.ok && 'state' in result) {
        setTrack(result);
        setError(null);
        return;
      }

      if (localTrack) {
        setTrack(localTrack);
        setError(null);
        return;
      }
      setTrack(null);
      setError(
        'Live tracking is temporarily unavailable. The tracking session may have expired.'
      );
    } catch {
      const localTrack = getLocalDemoTrack(incidentId);
      if (localTrack) {
        setTrack(localTrack);
        setError(null);
      } else {
        setError('Live tracking is temporarily unavailable.');
      }
    } finally {
      setLoading(false);
    }
  }, [incidentId]);

  useEffect(() => {
    if (!incidentId) return;
    const initialLoad = window.setTimeout(() => void loadTrack(), 0);
    const timer = window.setInterval(() => void loadTrack(), 15_000);
    return () => {
      window.clearTimeout(initialLoad);
      window.clearInterval(timer);
    };
  }, [incidentId, loadTrack]);

  return (
    <main className="min-h-screen bg-[#05080F] px-4 py-8 text-slate-100 sm:py-12">
      <div className="mx-auto max-w-xl">
        <header className="mb-6">
          <div className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-950/30 px-3 py-1.5 font-mono text-[10px] font-bold text-emerald-200">
            <ShieldCheck className="h-3.5 w-3.5" />
            TEMPORARY FAMILY TRACKING
          </div>
          <h1 className="mt-4 text-2xl font-extrabold text-white">Emergency response status</h1>
          <p className="mt-2 text-sm leading-6 text-slate-400">
            View-only status. This page does not display names, phone numbers, medical details, or
            precise location. Share this temporary link only with the intended family contact.
          </p>
        </header>

        {track && track.state !== 'active' ? (
          <section className="rounded-2xl border border-slate-700 bg-[#0B1120] p-6 text-center">
            <ShieldCheck className="mx-auto h-8 w-8 text-emerald-300" />
            <h2 className="mt-3 text-base font-bold text-white">
              Incident Closed — Temporary Tracking Session Purged.
            </h2>
            <p className="mt-2 text-xs text-slate-400">
              No live responder or corridor details are available for this session.
            </p>
          </section>
        ) : loading && !track ? (
          <section className="rounded-2xl border border-slate-800 bg-[#0B1120] p-6 text-center text-sm text-slate-400">
            Loading temporary status…
          </section>
        ) : error || !track ? (
          <section role="status" className="rounded-2xl border border-amber-500/30 bg-amber-950/20 p-5 text-sm text-amber-100">
            {error || 'Live tracking is temporarily unavailable.'}
          </section>
        ) : track?.state === 'active' ? (
          <section className="space-y-3">
            <article className="rounded-2xl border border-red-500/30 bg-[#0B1120] p-4">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-400">
                <ShieldCheck className="h-4 w-4 text-red-300" />
                Incident Status
              </div>
              <p className="mt-2 text-lg font-bold text-white">{statusLabel(track.status)}</p>
            </article>

            <article className="rounded-2xl border border-cyan-500/30 bg-[#0B1120] p-4">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-400">
                <Ambulance className="h-4 w-4 text-cyan-300" />
                Responder ETA / Distance
              </div>
              <p className="mt-2 text-base font-bold text-white">
                {track.responderEtaSeconds === null
                  ? 'Awaiting responder assignment'
                  : `${formatEta(track.responderEtaSeconds)}${
                      track.responderDistanceMeters === null
                        ? ''
                        : ` · approx. ${formatDistance(track.responderDistanceMeters)}`
                    }`}
              </p>
            </article>

            <article className="rounded-2xl border border-amber-500/30 bg-[#0B1120] p-4">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-400">
                <Hospital className="h-4 w-4 text-amber-300" />
                Assigned Hospital
              </div>
              <p className="mt-2 text-sm font-semibold text-white">{track.assignedHospital}</p>
            </article>

            <article className="rounded-2xl border border-emerald-500/30 bg-[#0B1120] p-4">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-400">
                <Route className="h-4 w-4 text-emerald-300" />
                Green Corridor Status
              </div>
              <ul className="mt-3 space-y-2 text-sm">
                <li className="flex items-center justify-between gap-3">
                  <span className="text-slate-300">108 Ambulance</span>
                  <span className={track.greenCorridor.ambulanceDispatched ? 'text-emerald-300' : 'text-slate-500'}>
                    {track.greenCorridor.ambulanceDispatched ? 'Dispatched' : 'Awaiting'}
                  </span>
                </li>
                <li className="flex items-center justify-between gap-3">
                  <span className="text-slate-300">Traffic clearance</span>
                  <span className={track.greenCorridor.trafficCleared ? 'text-emerald-300' : 'text-slate-500'}>
                    {track.greenCorridor.trafficCleared ? 'Marked clear' : 'Pending'}
                  </span>
                </li>
                <li className="flex items-center justify-between gap-3">
                  <span className="text-slate-300">ER pre-alert</span>
                  <span className={track.greenCorridor.hospitalPreAlertPrepared ? 'text-emerald-300' : 'text-slate-500'}>
                    {track.greenCorridor.hospitalPreAlertPrepared ? 'Prepared' : 'Pending'}
                  </span>
                </li>
              </ul>
            </article>

            <p className="flex items-center justify-center gap-1.5 pt-1 text-[10px] text-slate-500">
              <Clock3 className="h-3 w-3" />
              Temporary view expires {new Date(track.expiresAt).toLocaleString()}
            </p>
          </section>
        ) : null}
      </div>
    </main>
  );
}
