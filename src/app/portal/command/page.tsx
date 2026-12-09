'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Clock,
  Lock,
  LockOpen,
  RadioTower,
  ShieldAlert,
} from 'lucide-react';
import AppNavbar from '@/components/AppNavbar';
import DemoEvaluatorBadge from '@/components/DemoEvaluatorBadge';
import FamilyTrackLinkButton from '@/components/FamilyTrackLinkButton';
import LiveMapClient from '@/components/LiveMapClient';
import GreenCorridorPanel from '@/components/command/GreenCorridorPanel';
import type { MapMarkerPoint } from '@/components/LiveIncidentMap';
import { usePortalAccess } from '@/hooks/useSupabaseProfile';
import { getSupabaseBrowserClient } from '@/lib/supabase/client';
import { PROFILE_COLUMNS } from '@/lib/supabase/profileColumns';
import {
  isDemoIncident,
  mergeDemoIncidents,
  readDemoIncidents,
  subscribeDemoIncidents,
  updateLocalDemoIncident,
} from '@/lib/demo/simulation';
import {
  getEvaluatorHardwareNodes,
  getEvaluatorResponder,
  readEvaluatorIncidents,
  updateEvaluatorIncident,
} from '@/lib/demo/evaluatorData';
import {
  DRIVING_SPEED_MPS,
  estimateEtaSeconds,
  formatDistance,
  formatEta,
  haversineMeters,
} from '@/lib/geohash';
import type { HardwareNode, Incident, IncidentStatus, Profile } from '@/types/pulseguard';

const STATUS_BADGE: Record<IncidentStatus, string> = {
  ACTIVE: 'border-red-500/50 bg-red-500/20 text-red-300',
  DISPATCHED: 'border-amber-500/50 bg-amber-500/20 text-amber-200',
  EN_ROUTE: 'border-cyan-500/50 bg-cyan-500/20 text-cyan-200',
  STABILIZED: 'border-emerald-500/50 bg-emerald-500/20 text-emerald-200',
  CLOSED: 'border-slate-700 bg-slate-800 text-slate-400',
};

const NEXT_STATUS_OPTIONS: Record<IncidentStatus, IncidentStatus[]> = {
  ACTIVE: ['DISPATCHED', 'EN_ROUTE', 'STABILIZED', 'CLOSED'],
  DISPATCHED: ['EN_ROUTE', 'STABILIZED', 'CLOSED'],
  EN_ROUTE: ['STABILIZED', 'CLOSED'],
  STABILIZED: ['CLOSED'],
  CLOSED: [],
};

// Without an assigned responder the only valid move is CLOSED; DISPATCHED/EN_ROUTE/
// STABILIZED would orphan the incident (no responder will ever pick it up).
function getNextStatusOptions(incident: Incident): IncidentStatus[] {
  const options = NEXT_STATUS_OPTIONS[incident.status];
  return incident.responder_id ? options : options.filter((status) => status === 'CLOSED');
}

const FALLBACK_POLL_MS = 15_000;

function uniqueChannelSuffix(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function getAesGcmAuthTagHex(frameBase64: string): string | null {
  try {
    const binary = atob(frameBase64);
    if (binary.length !== 64) return null;
    return Array.from(binary.slice(-16), (character) =>
      character.charCodeAt(0).toString(16).padStart(2, '0')
    ).join('');
  } catch {
    return null;
  }
}

export default function CommandDeskPortalPage() {
  const {
    loading,
    profile,
    authorized,
    demoEvaluatorAccess,
    demoEvaluatorMode,
  } = usePortalAccess(['dispatcher', 'admin']);

  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [responders, setResponders] = useState<Profile[]>([]);
  const [hardwareNodes, setHardwareNodes] = useState<HardwareNode[]>([]);
  const [deviceHashes, setDeviceHashes] = useState<Record<string, string>>({});
  const [statusFilter, setStatusFilter] = useState<'ALL' | IncidentStatus>('ALL');
  const [commandError, setCommandError] = useState<string | null>(null);
  const [corridorIncidentId, setCorridorIncidentId] = useState('');
  const [demoFallbackActive, setDemoFallbackActive] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const hashDeviceUids = async () => {
      const entries = await Promise.all(
        hardwareNodes.map(async (node) => {
          const digest = await crypto.subtle.digest(
            'SHA-256',
            new TextEncoder().encode(node.device_uid)
          );
          const hash = Array.from(new Uint8Array(digest), (byte) =>
            byte.toString(16).padStart(2, '0')
          ).join('');
          return [node.id, hash] as const;
        })
      );
      if (!cancelled) setDeviceHashes(Object.fromEntries(entries));
    };

    void hashDeviceUids().catch((error: unknown) => {
      if (!cancelled) {
        setCommandError(
          `Device SHA-256 calculation failed: ${
            error instanceof Error ? error.message : 'Unknown cryptographic error.'
          }`
        );
      }
    });

    return () => {
      cancelled = true;
    };
  }, [hardwareNodes]);

  const applyEvaluatorData = useCallback(async (message: string) => {
    setIncidents(await readEvaluatorIncidents());
    setResponders([getEvaluatorResponder()]);
    setHardwareNodes(getEvaluatorHardwareNodes());
    setCommandError(message);
    setDemoFallbackActive(true);
  }, []);

  const loadCommandFeed = useCallback(async () => {
    const supabase = getSupabaseBrowserClient();
    if (demoEvaluatorAccess) {
      await applyEvaluatorData(
        'Synthetic preview data only. No Supabase rows are read or changed.'
      );
      return;
    }
    if (!profile) return;
    if (!supabase) {
      setIncidents(mergeDemoIncidents([], readDemoIncidents()));
      setResponders([]);
      setHardwareNodes([]);
      setDemoFallbackActive(false);
      return;
    }

    const [
      { data: incRows, error: incErr },
      { data: respRows, error: responderError },
      { data: nodeRows, error: nodeError },
    ] = await Promise.all([
        supabase.from('incidents').select('*').order('created_at', { ascending: false }).limit(100),
        supabase
          .from('profiles')
          .select(PROFILE_COLUMNS)
          .eq('role', 'responder')
          .eq('is_available', true),
        supabase.from('hardware_nodes').select('*'),
      ]);

    const queryError = incErr || responderError || nodeError;
    if (queryError) {
      if (demoEvaluatorMode) {
        await applyEvaluatorData(
          `Live data is restricted (${queryError.message}); showing synthetic preview data.`
        );
        return;
      }
      setCommandError(queryError.message);
      return;
    }

    setCommandError(null);
    setDemoFallbackActive(false);
    setIncidents(mergeDemoIncidents((incRows as Incident[]) || [], readDemoIncidents()));
    setResponders((respRows as unknown as Profile[]) || []);
    setHardwareNodes((nodeRows as HardwareNode[]) || []);
  }, [applyEvaluatorData, demoEvaluatorAccess, demoEvaluatorMode, profile]);

  useEffect(() => {
    const refreshCommandFeed = () => {
      void loadCommandFeed().catch((error: unknown) => {
        setCommandError(
          `Command feed update failed: ${
            error instanceof Error ? error.message : 'Unknown error.'
          }`
        );
      });
    };
    return subscribeDemoIncidents(refreshCommandFeed);
  }, [loadCommandFeed]);

  useEffect(() => {
    const t = setTimeout(() => {
      void loadCommandFeed().catch((error: unknown) => {
        setCommandError(
          `Command feed load failed: ${error instanceof Error ? error.message : 'Unknown error.'}`
        );
      });
    }, 0);
    return () => clearTimeout(t);
  }, [loadCommandFeed]);

  // Realtime reads the loader through a ref so it only resubscribes when the user changes.
  const loadCommandFeedRef = useRef(loadCommandFeed);
  useEffect(() => {
    loadCommandFeedRef.current = loadCommandFeed;
  }, [loadCommandFeed]);
  const profileId = profile?.id ?? null;

  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase || !profileId || demoEvaluatorAccess) return;

    const refresh = (label: string) => {
      void loadCommandFeedRef.current().catch((error: unknown) => {
        setCommandError(
          `Command ${label} refresh failed: ${
            error instanceof Error ? error.message : 'Unknown error.'
          }`
        );
      });
    };

    // removeChannel() is async: reusing a fixed name on re-run can hand back the
    // still-leaving channel, whose subscribe() is then a no-op.
    let subscribed = false;
    const channel = supabase
      .channel(`command-desk-${uniqueChannelSuffix()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'incidents' }, () =>
        refresh('incident')
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles' }, () =>
        refresh('profile')
      )
      .subscribe((status) => {
        subscribed = status === 'SUBSCRIBED';
      });

    // Slow fallback poll so the desk never freezes while realtime is down.
    const pollId = window.setInterval(() => {
      if (!subscribed) refresh('fallback');
    }, FALLBACK_POLL_MS);

    return () => {
      window.clearInterval(pollId);
      void supabase.removeChannel(channel);
    };
  }, [demoEvaluatorAccess, profileId]);

  const handleLifecycleTransition = async (incident: Incident, targetStatus: IncidentStatus) => {
    if (!getNextStatusOptions(incident).includes(targetStatus)) return;
    if (demoEvaluatorAccess || demoFallbackActive) {
      const timestamp = new Date().toISOString();
      try {
        await updateEvaluatorIncident(incident.id, {
          status: targetStatus,
          accepted_at:
            targetStatus === 'DISPATCHED'
              ? incident.accepted_at || timestamp
              : incident.accepted_at,
          en_route_at: targetStatus === 'EN_ROUTE' ? timestamp : incident.en_route_at,
          stabilized_at: targetStatus === 'STABILIZED' ? timestamp : incident.stabilized_at,
          closed_at: targetStatus === 'CLOSED' ? timestamp : incident.closed_at,
          ephemeral_key_revoked: targetStatus === 'CLOSED' || incident.ephemeral_key_revoked,
          ephemeral_key_revoked_at:
            targetStatus === 'CLOSED' ? timestamp : incident.ephemeral_key_revoked_at,
        });
        setIncidents(await readEvaluatorIncidents());
      } catch (error) {
        setCommandError(
          `Evaluator crypto update failed: ${
            error instanceof Error ? error.message : 'Unknown error.'
          }`
        );
      }
      return;
    }

    const supabase = getSupabaseBrowserClient();
    const nowIso = new Date().toISOString();
    const updates: Record<string, unknown> = { status: targetStatus };
    const localUpdates: Partial<Omit<Incident, 'triage_notes'>> = { status: targetStatus };
    if (targetStatus === 'DISPATCHED' && !incident.accepted_at) {
      updates.accepted_at = nowIso;
      localUpdates.accepted_at = nowIso;
    }
    if (targetStatus === 'EN_ROUTE') {
      updates.en_route_at = nowIso;
      localUpdates.en_route_at = nowIso;
    }
    if (targetStatus === 'STABILIZED') {
      updates.stabilized_at = nowIso;
      localUpdates.stabilized_at = nowIso;
    }
    if (targetStatus === 'CLOSED') {
      updates.closed_at = nowIso;
      updates.ephemeral_key_revoked = true;
      updates.ephemeral_key_revoked_at = nowIso;
      localUpdates.closed_at = nowIso;
      localUpdates.ephemeral_key_revoked = true;
      localUpdates.ephemeral_key_revoked_at = nowIso;
    }

    // Simulated incidents that only exist on this device are updated locally.
    const localOnlyDemo = readDemoIncidents().some(
      (demoIncident) => demoIncident.id === incident.id && !demoIncident.synced
    );
    if (!supabase || localOnlyDemo) {
      if (!isDemoIncident(incident)) {
        setCommandError('Supabase is unavailable; only simulated incidents can be updated locally.');
        return;
      }
      updateLocalDemoIncident(incident.id, localUpdates);
      return;
    }

    const { data: changedRows, error } = await supabase
      .from('incidents')
      .update(updates)
      .eq('id', incident.id)
      .eq('status', incident.status)
      .select('id');
    if (error) {
      setCommandError(error.message);
      return;
    }
    if (!changedRows || changedRows.length === 0) {
      // Refresh first: a successful load clears commandError.
      await loadCommandFeed();
      setCommandError('This incident changed elsewhere; the live status has been refreshed.');
      return;
    }
    updateLocalDemoIncident(incident.id, localUpdates);
    await loadCommandFeed();
  };

  const filteredIncidents = useMemo(
    () =>
      statusFilter === 'ALL'
        ? incidents
        : incidents.filter((inc) => inc.status === statusFilter),
    [incidents, statusFilter]
  );
  const openIncidents = incidents.filter((incident) => incident.status !== 'CLOSED');
  const corridorIncident =
    openIncidents.find((incident) => incident.id === corridorIncidentId) ?? openIncidents[0] ?? null;

  // GeoHash cluster summary derived strictly from real DB incidents
  const geohashClusters = useMemo(() => {
    const counts = new Map<string, { geohash: string; active: number; total: number }>();
    for (const inc of incidents) {
      const prefix6 = inc.geohash.slice(0, 6);
      const cur = counts.get(prefix6) || { geohash: prefix6, active: 0, total: 0 };
      cur.total++;
      if (inc.status !== 'CLOSED') cur.active++;
      counts.set(prefix6, cur);
    }
    return Array.from(counts.values()).sort((a, b) => b.active - a.active);
  }, [incidents]);

  // Real Audit Log derived directly from PostgreSQL incident timestamps & hardware pings
  const auditEvents = useMemo(() => {
    const entries: Array<{ ts: string; tag: string; detail: string }> = [];
    for (const inc of incidents.slice(0, 20)) {
      entries.push({
        ts: inc.created_at,
        tag: inc.trigger_type,
        detail: `${inc.victim_name} @ ${inc.geohash} · SHA256:${inc.payload_sha256.slice(0, 12)}`,
      });
      if (inc.accepted_at) {
        entries.push({
          ts: inc.accepted_at,
          tag: 'DISPATCHED',
          detail: `Accepted by ${inc.responder_name || 'Responder'}`,
        });
      }
      if (inc.en_route_at) {
        entries.push({
          ts: inc.en_route_at,
          tag: 'EN_ROUTE',
          detail: `Responder en route to ${inc.victim_name}`,
        });
      }
      if (inc.stabilized_at) {
        entries.push({
          ts: inc.stabilized_at,
          tag: 'STABILIZED',
          detail: `Patient stabilized (${inc.victim_name})`,
        });
      }
      if (inc.closed_at) {
        entries.push({
          ts: inc.closed_at,
          tag: 'KEYS_REVOKED',
          detail: `Incident closed; ephemeral ECDH P-256 keys shredded`,
        });
      }
    }
    for (const node of hardwareNodes) {
      if (node.last_ping_at) {
        entries.push({
          ts: node.last_ping_at,
          tag: `IOT_${node.node_type}`,
          detail: `${node.device_uid} (${node.status}) @ ${node.geohash}`,
        });
      }
    }
    return entries.sort((a, b) => new Date(b.ts).getTime() - new Date(a.ts).getTime()).slice(0, 25);
  }, [incidents, hardwareNodes]);

  const mapMarkers: MapMarkerPoint[] = useMemo(() => {
    const pts: MapMarkerPoint[] = [];
    for (const inc of filteredIncidents) {
      if (inc.status === 'CLOSED') continue;
      pts.push({
        id: `inc-${inc.id}`,
        lat: inc.lat,
        lng: inc.lng,
        kind: 'victim',
        title: `${inc.victim_name} · ${inc.status}`,
        subtitle: `${inc.trigger_type} · ${inc.geohash}`,
      });
      if (inc.responder_lat != null && inc.responder_lng != null) {
        pts.push({
          id: `inc-resp-${inc.id}`,
          lat: inc.responder_lat,
          lng: inc.responder_lng,
          kind: 'responder',
          title: inc.responder_name || 'Assigned Responder',
          subtitle: `En route to ${inc.victim_name}`,
        });
      }
    }
    for (const resp of responders) {
      if (resp.current_lat != null && resp.current_lng != null) {
        pts.push({
          id: `resp-${resp.id}`,
          lat: resp.current_lat,
          lng: resp.current_lng,
          kind: 'responder',
          title: resp.full_name,
          subtitle: `${resp.responder_tier || 'Responder'} · Available`,
        });
      }
    }
    for (const node of hardwareNodes) {
      pts.push({
        id: `node-${node.id}`,
        lat: node.lat,
        lng: node.lng,
        kind: node.node_type === 'PULSEBOX_AED' ? 'aed' : 'obd',
        title: node.label,
        subtitle: `${node.device_uid} (${node.status}) · SHA-256 ${deviceHashes[node.id]?.slice(0, 16) ?? 'calculating'}…`,
      });
    }
    return pts;
  }, [filteredIncidents, responders, hardwareNodes, deviceHashes]);

  const activeCells = useMemo(
    () =>
      Array.from(
        new Set(incidents.filter((i) => i.status !== 'CLOSED').map((i) => i.geohash))
      ),
    [incidents]
  );

  const firstPin = mapMarkers[0];
  const mapCenter = firstPin
    ? { lat: firstPin.lat, lng: firstPin.lng }
    : null;

  if (!authorized) {
    return (
      <div className="min-h-screen bg-[#05080F] p-8 text-center text-sm text-slate-300">
        {loading ? 'Loading your account...' : 'Redirecting to your assigned portal...'}
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#05080F] text-slate-100">
      <AppNavbar profile={profile} />

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
        {/* Header & Live Counts */}
        <section className="rounded-2xl border border-slate-800 bg-[#0B1120] p-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="flex items-center gap-2 font-mono text-xs text-cyan-400">
                <RadioTower className="h-4 w-4" />
                PORTAL C · SMART CITY POLICE 112 &amp; TRIAGE COMMAND DESK
              </div>
              <h1 className="mt-1 text-xl font-extrabold text-white sm:text-2xl">
                Real-Time Emergency Command Map &amp; Encrypted Payload Desk
              </h1>
              <div className="mt-2">
                <DemoEvaluatorBadge active={demoEvaluatorAccess || demoFallbackActive} />
              </div>
            </div>

            <div className="flex flex-wrap gap-2 font-mono text-xs">
              <div className="rounded-xl border border-red-500/40 bg-red-950/30 px-3 py-2">
                <span className="text-slate-400">OPEN: </span>
                <strong className="text-red-300">
                  {incidents.filter((i) => i.status !== 'CLOSED').length}
                </strong>
              </div>
              <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/30 px-3 py-2">
                <span className="text-slate-400">ONLINE MESH: </span>
                <strong className="text-emerald-300">{responders.length}</strong>
              </div>
              <div className="rounded-xl border border-cyan-500/40 bg-cyan-950/30 px-3 py-2">
                <span className="text-slate-400">IOT NODES: </span>
                <strong className="text-cyan-300">{hardwareNodes.length}</strong>
              </div>
            </div>
          </div>

          {commandError && (
            <div className="mt-3 rounded-lg border border-red-500/40 bg-red-950/30 p-3 text-xs text-red-200">
              {commandError}
            </div>
          )}
        </section>

        {corridorIncident && (
          <section className="space-y-3">
            {openIncidents.length > 1 && (
              <label className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                Green corridor incident
                <select
                  value={corridorIncident.id}
                  onChange={(event) => setCorridorIncidentId(event.target.value)}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
                >
                  {openIncidents.map((incident) => (
                    <option key={incident.id} value={incident.id}>
                      {incident.trigger_type} · {incident.geohash} · {incident.id.slice(0, 8)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <GreenCorridorPanel
              key={corridorIncident.id}
              incident={corridorIncident}
              localOnly={demoEvaluatorAccess || demoFallbackActive}
            />
          </section>
        )}

        {/* Live Map & GeoHash Clusters */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <section className="rounded-2xl border border-slate-800 bg-[#0B1120] p-5 lg:col-span-8">
            <h2 className="mb-3 text-sm font-bold text-white">
              Live Emergency &amp; Responder GeoHash Tactical Map
            </h2>
            <LiveMapClient
              center={mapCenter}
              markers={mapMarkers}
              geohashCells={activeCells}
              heightClassName="h-[420px]"
            />
          </section>

          <section className="space-y-4 rounded-2xl border border-slate-800 bg-[#0B1120] p-5 lg:col-span-4">
            <div className="flex items-center gap-2 font-mono text-xs font-bold text-cyan-300">
              <Activity className="h-4 w-4" />
              GEOHASH CLUSTERS (PRECISION 6)
            </div>
            {geohashClusters.length === 0 ? (
              <p className="text-xs text-slate-400">No incident clusters recorded yet.</p>
            ) : (
              <div className="space-y-2">
                {geohashClusters.map((c) => (
                  <div
                    key={c.geohash}
                    className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/80 px-3 py-2 font-mono text-xs"
                  >
                    <span className="text-cyan-300">{c.geohash}</span>
                    <span>
                      <strong className="text-red-300">{c.active} active</strong> / {c.total} total
                    </span>
                  </div>
                ))}
              </div>
            )}

            <div className="border-t border-slate-800 pt-3">
              <div className="flex items-center gap-2 font-mono text-xs font-bold text-slate-300">
                <Clock className="h-4 w-4 text-amber-400" />
                LIVE TELEMETRY AUDIT TRAIL
              </div>
              <div className="mt-2 max-h-56 space-y-1.5 overflow-y-auto pr-1 font-mono text-[11px]">
                {auditEvents.length === 0 ? (
                  <p className="text-slate-500">Awaiting real telemetry events...</p>
                ) : (
                  auditEvents.map((ev, i) => (
                    <div
                      key={`${ev.ts}-${i}`}
                      className="rounded border border-slate-800/80 bg-[#05080F] p-2"
                    >
                      <div className="flex items-center justify-between text-[10px] text-slate-400">
                        <span className="text-cyan-300">{ev.tag}</span>
                        <span>{new Date(ev.ts).toLocaleTimeString()}</span>
                      </div>
                      <div className="mt-0.5 text-slate-200">{ev.detail}</div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </section>
        </div>

        {/* Incident Lifecycle & Payload Verification Table */}
        <section className="rounded-2xl border border-slate-800 bg-[#0B1120] p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="flex items-center gap-2 text-base font-bold text-white">
              <ShieldAlert className="h-4 w-4 text-red-400" />
              Incident Lifecycle &amp; E2EE Verification Ledger
            </h2>
            <div className="flex flex-wrap gap-1.5">
              {(['ALL', 'ACTIVE', 'DISPATCHED', 'EN_ROUTE', 'STABILIZED', 'CLOSED'] as const).map(
                (st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setStatusFilter(st)}
                    className={`rounded-lg border px-2.5 py-1 font-mono text-[11px] font-semibold ${
                      statusFilter === st
                        ? 'border-cyan-500 bg-cyan-500/20 text-cyan-200'
                        : 'border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {st}
                  </button>
                )
              )}
            </div>
          </div>

          <div className="mt-4 space-y-3">
            {filteredIncidents.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800 p-6 text-center text-xs text-slate-400">
                No incidents match the selected filter.
              </div>
            ) : (
              filteredIncidents.map((inc) => {
                const respDistM =
                  inc.responder_lat != null && inc.responder_lng != null
                    ? haversineMeters(inc.lat, inc.lng, inc.responder_lat, inc.responder_lng)
                    : null;
                const frameBase64 =
                  typeof inc.sms_frame_64b_b64 === 'string' ? inc.sms_frame_64b_b64 : '';
                const authTagHex = getAesGcmAuthTagHex(frameBase64);

                return (
                  <div
                    key={inc.id}
                    className="rounded-xl border border-slate-800 bg-slate-950/80 p-4"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`rounded border px-2 py-0.5 font-mono text-[10px] font-bold ${STATUS_BADGE[inc.status]}`}
                          >
                            {inc.status}
                          </span>
                          {isDemoIncident(inc) && (
                            <span className="rounded border border-amber-500/40 bg-amber-950/30 px-2 py-0.5 font-mono text-[10px] font-bold text-amber-200">
                              SIMULATED DEMO
                            </span>
                          )}
                          <span className="font-mono text-xs font-bold text-white">
                            {inc.victim_name}
                          </span>
                          <span className="font-mono text-[11px] text-red-300">
                            {inc.trigger_type}
                          </span>
                          <span className="font-mono text-[11px] text-slate-400">
                            {new Date(inc.created_at).toLocaleString()}
                          </span>
                        </div>

                        <div className="mt-2 flex flex-wrap gap-3 font-mono text-[11px] text-slate-300">
                          <span>
                            GPS: {inc.lat.toFixed(5)}, {inc.lng.toFixed(5)} ({inc.geohash})
                          </span>
                          <span>
                            Vitals: HR {inc.hr_bpm ?? '--'} · SpO2 {inc.spo2_pct ?? '--'}% · RMSSD{' '}
                            {inc.hrv_rmssd_ms ?? '--'}ms
                          </span>
                          {inc.responder_name && (
                            <span className="text-emerald-300">
                              Responder: {inc.responder_name}
                              {respDistM !== null
                                ? ` · ${formatDistance(respDistM)} (ETA ${formatEta(
                                    estimateEtaSeconds(respDistM, DRIVING_SPEED_MPS)
                                  )})`
                                : ''}
                            </span>
                          )}
                        </div>

                        <div className="mt-2 flex flex-wrap items-center gap-3 font-mono text-[11px]">
                          {isDemoIncident(inc) ? (
                            <span className="text-amber-300">SYNTHETIC DATA · AES-GCM SEALED</span>
                          ) : (
                            <span
                              className={`inline-flex items-center gap-1 ${
                                inc.ephemeral_key_revoked ? 'text-slate-400' : 'text-emerald-400'
                              }`}
                            >
                              {inc.ephemeral_key_revoked ? (
                                <Lock className="h-3 w-3" />
                              ) : (
                                <LockOpen className="h-3 w-3" />
                              )}
                              {inc.ephemeral_key_revoked
                                ? `Keys Revoked (${inc.ephemeral_key_revoked_at ? new Date(inc.ephemeral_key_revoked_at).toLocaleTimeString() : 'Closed'})`
                                : 'Ephemeral ECDH Active'}
                            </span>
                          )}
                          <span className="text-cyan-300">
                            {isDemoIncident(inc)
                              ? 'Demo frame'
                              : frameBase64.length === 88 && authTagHex
                                ? '64B Frame'
                                : 'Encrypted frame'}
                            :{' '}
                            {frameBase64
                              ? `${frameBase64.slice(0, 20)}... (${frameBase64.length} chars)`
                              : 'unavailable'}
                          </span>
                          <span className="inline-flex items-center gap-1 text-slate-400">
                            <CheckCircle2 className="h-3 w-3 text-emerald-400" />
                            Packet SHA-256: {inc.payload_sha256.slice(0, 16)}
                          </span>
                          {inc.hardware_node_id && deviceHashes[inc.hardware_node_id] && (
                            <span className="text-slate-400">
                              Device SHA-256: {deviceHashes[inc.hardware_node_id].slice(0, 16)}…
                            </span>
                          )}
                          {authTagHex && (
                            <span className="text-slate-400">
                              AES-256-GCM Tag: {authTagHex}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <FamilyTrackLinkButton incidentId={inc.id} compact />
                        {getNextStatusOptions(inc).map((nextSt) => (
                          <button
                            key={nextSt}
                            type="button"
                            onClick={() => handleLifecycleTransition(inc, nextSt)}
                            className={`rounded-lg border px-2.5 py-1 font-mono text-[11px] font-semibold ${
                              nextSt === 'CLOSED'
                                ? 'border-red-500/40 bg-red-500/15 text-red-200 hover:bg-red-500/25'
                                : 'border-cyan-500/40 bg-cyan-500/15 text-cyan-200 hover:bg-cyan-500/25'
                            }`}
                          >
                            → {nextSt}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
