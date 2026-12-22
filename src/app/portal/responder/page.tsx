'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  BrainCircuit,
  CheckCircle2,
  Download,
  HeartPulse,
  MapPin,
  Navigation,
  Power,
  ShieldCheck,
  Siren,
  Stethoscope,
  AlertTriangle,
  Volume2,
  VolumeX,
} from 'lucide-react';
import AppNavbar from '@/components/AppNavbar';
import DemoEvaluatorBadge from '@/components/DemoEvaluatorBadge';
import HospitalHandoverCard from '@/components/responder/HospitalHandoverCard';
import GoodSamaritanCertificate from '@/components/responder/GoodSamaritanCertificate';
import EmergencyTriageCard from '@/components/EmergencyTriageCard';
import IncidentStatusStepper from '@/components/IncidentStatusStepper';
import LiveMapClient from '@/components/LiveMapClient';
import type { MapMarkerPoint } from '@/components/LiveIncidentMap';
import { usePortalAccess } from '@/hooks/useSupabaseProfile';
import { useDrivingRoute } from '@/hooks/useDrivingRoute';
import { getSupabaseBrowserClient } from '@/lib/supabase/client';
import { setDemoEvaluatorEnabled } from '@/lib/demo/evaluatorMode';
import { isDemoResponderId } from '@/lib/demo/demoResponders';
import type { AlertDispatch, DispatchStatus, RadiusAlert, ResponderUnit } from '@/lib/dispatch';
import {
  isDemoIncident,
  mergeDemoIncidents,
  readDemoIncidents,
  subscribeDemoIncidents,
  updateLocalDemoIncident,
} from '@/lib/demo/simulation';
import { getEvaluatorHardwareNodes } from '@/lib/demo/evaluatorData';
import {
  DRIVING_SPEED_MPS,
  encodeGeoHash,
  estimateEtaSeconds,
  formatDistance,
  formatEta,
  haversineMeters,
} from '@/lib/geohash';
import type { HardwareNode, Incident, IncidentStatus, TriageGuidance } from '@/types/pulseguard';

const LOCATION_WRITE_INTERVAL_MS = 10_000;
const LOCATION_WRITE_MIN_MOVE_M = 25;
const OPEN_ASSIGNED_STATUSES: IncidentStatus[] = ['DISPATCHED', 'EN_ROUTE', 'STABILIZED'];
const INCIDENT_STATUS_RANK: Record<IncidentStatus, number> = {
  ACTIVE: 0,
  DISPATCHED: 1,
  EN_ROUTE: 2,
  STABILIZED: 3,
  CLOSED: 4,
};
const DISPATCH_STATUS_RANK: Record<DispatchStatus, number> = {
  notified: 0,
  accepted: 1,
  en_route: 2,
  resolved: 3,
};
// alerts.status starts as 'active' and then mirrors the accepting unit's dispatch status.
const ALERT_STATUS_RANK: Record<string, number> = {
  active: 0,
  notified: 0,
  accepted: 1,
  en_route: 2,
  resolved: 3,
};
const CLAIMABLE_ALERT_STATUSES = ['active', 'notified'];
const CLOSED_ALERT_STATUSES = new Set(['resolved', 'cancelled']);

function alertStatusesBefore(next: DispatchStatus): string[] {
  return Object.keys(ALERT_STATUS_RANK).filter(
    (status) => ALERT_STATUS_RANK[status] < DISPATCH_STATUS_RANK[next]
  );
}

function isLocalOnlyDemoIncident(id: string): boolean {
  return readDemoIncidents().some((incident) => incident.id === id && !incident.synced);
}

function uniqueChannelSuffix(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export default function ResponderPortalPage() {
  const router = useRouter();
  const { loading, profile, session, refreshProfile, authorized, demoEvaluatorAccess } =
    usePortalAccess('responder', { redirectOnDenied: false });
  const profileId = profile?.id ?? null;

  const isOnline = Boolean(profile?.is_available);
  const [responderCoords, setResponderCoords] = useState<{
    lat: number;
    lng: number;
    geohash: string;
    accuracyM: number;
  } | null>(null);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [radiusOnly2Km, setRadiusOnly2Km] = useState(true);

  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [recentlyClosedIncident, setRecentlyClosedIncident] = useState<Incident | null>(null);
  const [pulseBoxes, setPulseBoxes] = useState<HardwareNode[]>([]);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [responderUnits, setResponderUnits] = useState<ResponderUnit[]>([]);
  const [selectedResponderId, setSelectedResponderId] = useState(
    process.env.NEXT_PUBLIC_RESPONDER_ID || ''
  );
  const [allNearbyUnits, setAllNearbyUnits] = useState(false);
  const [radiusDispatches, setRadiusDispatches] = useState<
    Array<{ dispatch: AlertDispatch; alert: RadiusAlert; responder: ResponderUnit }>
  >([]);
  const [realtimeConnected, setRealtimeConnected] = useState(false);

  // Gemini Clinical Triage State
  const [triageLoading, setTriageLoading] = useState(false);
  const [triageNotice, setTriageNotice] = useState<string | null>(null);
  const [triageGuidance, setTriageGuidance] = useState<TriageGuidance | null>(null);

  const knownIncidentIdsRef = useRef<Set<string>>(new Set());
  const knownRadiusDispatchIdsRef = useRef<Set<string>>(new Set());
  const hasLoadedRadiusSnapshotRef = useRef(false);
  const hasLoadedIncidentSnapshotRef = useRef(false);
  const alertAudioContextRef = useRef<AudioContext | null>(null);
  const [alertsMuted, setAlertsMuted] = useState(true);

  const getAlertAudioContext = useCallback((): AudioContext | null => {
    if (typeof window === 'undefined') return null;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    try {
      if (!alertAudioContextRef.current || alertAudioContextRef.current.state === 'closed') {
        alertAudioContextRef.current = new AudioCtx();
      }
      return alertAudioContextRef.current;
    } catch {
      return null;
    }
  }, []);

  const playAlertChime = useCallback(() => {
    if (alertsMuted) return;
    const context = getAlertAudioContext();
    if (!context) return;
    if (context.state === 'suspended') void context.resume().catch(() => undefined);

    [880, 1174.66, 1568].forEach((frequency, index) => {
      const startAt = context.currentTime + index * 0.2;
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(frequency, startAt);
      gain.gain.setValueAtTime(0.0001, startAt);
      gain.gain.exponentialRampToValueAtTime(0.14, startAt + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.18);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(startAt);
      oscillator.stop(startAt + 0.19);
    });
  }, [alertsMuted, getAlertAudioContext]);

  useEffect(
    () => () => {
      const context = alertAudioContextRef.current;
      if (context && context.state !== 'closed') void context.close();
    },
    []
  );

  const loadMeshData = useCallback(async () => {
    const supabase = getSupabaseBrowserClient();
    if (!profile) return;
    // Demo evaluator access (possibly on top of a real dispatcher/admin session) never
    // reads live incidents; it only shows simulated ones stored on this device.
    if (!supabase || demoEvaluatorAccess) {
      setIncidents(mergeDemoIncidents([], readDemoIncidents()));
      setPulseBoxes(
        demoEvaluatorAccess
          ? getEvaluatorHardwareNodes().filter((node) => node.node_type === 'PULSEBOX_AED')
          : []
      );
      return;
    }

    const [{ data: incData }, { data: pbData }, { data: closedData }] = await Promise.all([
      supabase
        .from('incidents')
        .select('*')
        .neq('status', 'CLOSED')
        .order('created_at', { ascending: false }),
      supabase
        .from('hardware_nodes')
        .select('*')
        .eq('node_type', 'PULSEBOX_AED')
        .eq('status', 'ONLINE'),
      supabase
        .from('incidents')
        .select('*')
        .eq('responder_id', profile.id)
        .eq('status', 'CLOSED')
        .order('closed_at', { ascending: false })
        .limit(1),
    ]);

    const rows = mergeDemoIncidents((incData as Incident[]) || [], readDemoIncidents());
    if (!hasLoadedIncidentSnapshotRef.current) {
      rows
        .filter((incident) => incident.status === 'ACTIVE')
        .forEach((incident) => knownIncidentIdsRef.current.add(incident.id));
      hasLoadedIncidentSnapshotRef.current = true;
    } else {
      for (const incident of rows) {
        if (incident.status === 'ACTIVE' && !knownIncidentIdsRef.current.has(incident.id)) {
          knownIncidentIdsRef.current.add(incident.id);
          playAlertChime();
        }
      }
    }
    setIncidents(rows);
    setRecentlyClosedIncident((closedData?.[0] as Incident | undefined) ?? null);
    setPulseBoxes((pbData as HardwareNode[]) || []);
  }, [profile, playAlertChime, demoEvaluatorAccess]);

  const loadRadiusDispatches = useCallback(async () => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      setRadiusDispatches([]);
      return;
    }

    const [{ data: unitData, error: unitError }, { data: dispatchData, error: dispatchError }] =
      await Promise.all([
        supabase
          .from('responders')
          .select('id, name, type, lat, lng, phone, is_available')
          .eq('is_available', true)
          .order('name'),
        supabase
          .from('alert_dispatches')
          .select('*')
          .in('status', ['notified', 'accepted', 'en_route'])
          .order('notified_at', { ascending: false }),
      ]);

    if (unitError || dispatchError) {
      setActionNotice(
        `Could not load live responder dispatches: ${(unitError || dispatchError)?.message}`
      );
      return;
    }

    // Demo alerts are dispatched only to demo units and real alerts only to real ones, so
    // offer just the units that can receive alerts in this mode.
    const units = ((unitData || []) as ResponderUnit[]).filter(
      (unit) => isDemoResponderId(unit.id) === demoEvaluatorAccess
    );
    const dispatches = (dispatchData || []) as AlertDispatch[];
    setResponderUnits(units);
    setSelectedResponderId((current) =>
      current && units.some((unit) => unit.id === current)
        ? current
        : units.some((unit) => unit.id === process.env.NEXT_PUBLIC_RESPONDER_ID)
          ? process.env.NEXT_PUBLIC_RESPONDER_ID || ''
          : units[0]?.id || ''
    );

    if (dispatches.length === 0) {
      setRadiusDispatches([]);
      knownRadiusDispatchIdsRef.current = new Set();
      hasLoadedRadiusSnapshotRef.current = true;
      return;
    }
    const alertIds = Array.from(new Set(dispatches.map((dispatch) => dispatch.alert_id)));
    const responderIds = Array.from(new Set(dispatches.map((dispatch) => dispatch.responder_id)));
    const [{ data: alertData, error: alertError }, { data: respondersData, error: respondersError }] =
      await Promise.all([
        supabase.from('alerts').select('*').in('id', alertIds),
        supabase
          .from('responders')
          .select('id, name, type, lat, lng, phone, is_available')
          .in('id', responderIds),
      ]);
    if (alertError || respondersError) {
      setActionNotice(
        `Could not load alert details: ${(alertError || respondersError)?.message}`
      );
      return;
    }

    const alertById = new Map(
      ((alertData || []) as RadiusAlert[]).map((alert) => [alert.id, alert])
    );
    const responderById = new Map(
      ((respondersData || []) as ResponderUnit[]).map((responder) => [responder.id, responder])
    );
    const rows = dispatches.flatMap((dispatch) => {
      const alert = alertById.get(dispatch.alert_id);
      const responder = responderById.get(dispatch.responder_id);
      if (!alert || !responder) return [];
      // A resolved/cancelled alert leaves every unit's queue, even where that unit's
      // own dispatch row was never updated.
      if (CLOSED_ALERT_STATUSES.has(alert.status)) return [];
      if (alert.citizen_id.startsWith('demo:') !== demoEvaluatorAccess) return [];
      return [{ dispatch, alert, responder }];
    });

    if (hasLoadedRadiusSnapshotRef.current) {
      for (const row of rows) {
        if (
          row.dispatch.status === 'notified' &&
          !knownRadiusDispatchIdsRef.current.has(row.dispatch.id)
        ) {
          playAlertChime();
          if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
            try {
              new Notification(`Emergency alert: ${row.alert.emergency_type}`, {
                body: `${row.alert.citizen_name} · ${row.dispatch.distance_km.toFixed(2)} km away`,
              });
            } catch {
              setActionNotice('Browser notifications are unavailable in this browser.');
            }
          }
        }
      }
    }
    knownRadiusDispatchIdsRef.current = new Set(rows.map((row) => row.dispatch.id));
    hasLoadedRadiusSnapshotRef.current = true;
    setRadiusDispatches(rows);
  }, [playAlertChime, demoEvaluatorAccess]);

  // Realtime and polling read the loaders through refs so they don't resubscribe every
  // time a loader's identity changes (profile refresh, mute toggle, ...).
  const loadMeshDataRef = useRef(loadMeshData);
  const loadRadiusDispatchesRef = useRef(loadRadiusDispatches);
  useEffect(() => {
    loadMeshDataRef.current = loadMeshData;
    loadRadiusDispatchesRef.current = loadRadiusDispatches;
  }, [loadMeshData, loadRadiusDispatches]);

  useEffect(() => subscribeDemoIncidents(() => void loadMeshData()), [loadMeshData]);

  useEffect(() => {
    const t = setTimeout(() => {
      void loadMeshData();
      void loadRadiusDispatches();
    }, 0);
    return () => clearTimeout(t);
  }, [loadMeshData, loadRadiusDispatches]);

  // Realtime <2s Code Blue alert subscription
  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase || !profileId) return;

    // removeChannel() is async: reusing a fixed name on re-run can hand back the
    // still-leaving channel, whose subscribe() is then a no-op.
    const channel = supabase
      .channel(`responder-mesh-${uniqueChannelSuffix()}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'incidents' },
        () => void loadMeshDataRef.current()
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'alerts' },
        () => void loadRadiusDispatchesRef.current()
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'alert_dispatches' },
        () => void loadRadiusDispatchesRef.current()
      )
      .subscribe((status) => setRealtimeConnected(status === 'SUBSCRIBED'));

    return () => {
      void supabase.removeChannel(channel);
      setRealtimeConnected(false);
    };
  }, [profileId]);

  useEffect(() => {
    if (!profileId) return;
    const pollId = window.setInterval(() => {
      void loadMeshDataRef.current();
      void loadRadiusDispatchesRef.current();
    }, 3000);
    return () => window.clearInterval(pollId);
  }, [profileId]);

  const activeAssignedIncident = useMemo(
    () =>
      incidents.find(
        (inc) =>
          inc.responder_id === profile?.id &&
          ['DISPATCHED', 'EN_ROUTE', 'STABILIZED'].includes(inc.status)
      ) ?? null,
    [incidents, profile]
  );

  const assignedResponderOrigin =
    responderCoords ??
    (activeAssignedIncident?.responder_lat != null &&
    activeAssignedIncident.responder_lng != null
      ? {
          lat: activeAssignedIncident.responder_lat,
          lng: activeAssignedIncident.responder_lng,
        }
      : null);
  const drivingRoute = useDrivingRoute(
    activeAssignedIncident ? assignedResponderOrigin : null,
    activeAssignedIncident
      ? { lat: activeAssignedIncident.lat, lng: activeAssignedIncident.lng }
      : null,
    Boolean(activeAssignedIncident && assignedResponderOrigin && activeAssignedIncident.accepted_at)
  );
  const assignedDistanceM =
    drivingRoute.route?.distanceMeters ??
    (activeAssignedIncident && assignedResponderOrigin
      ? haversineMeters(
          assignedResponderOrigin.lat,
          assignedResponderOrigin.lng,
          activeAssignedIncident.lat,
          activeAssignedIncident.lng
        )
      : null);
  const assignedEtaSeconds =
    drivingRoute.route?.durationSeconds ??
    (assignedDistanceM !== null
      ? estimateEtaSeconds(assignedDistanceM, DRIVING_SPEED_MPS)
      : null);

  const displayedTriageGuidance = triageGuidance ?? activeAssignedIncident?.triage_notes ?? null;
  const certificateIncident = activeAssignedIncident ?? recentlyClosedIncident;
  const credentialOnFile =
    profile?.responder_tier === 'TIER_A_NMC'
      ? Boolean(profile.nmc_registration_id)
      : profile?.responder_tier === 'TIER_B_BLS'
        ? Boolean(profile.bls_certification_id)
        : false;

  // Real GPS Watch streaming to Supabase profile & active assigned incident.
  // Keyed on the incident id (not the object, which is replaced on every poll) so the
  // watch isn't torn down and re-registered constantly; writes are throttled because each
  // one echoes back through realtime and triggers a reload.
  const activeAssignedIncidentId = activeAssignedIncident?.id ?? null;
  const lastLocationWriteRef = useRef<{ at: number; lat: number; lng: number } | null>(null);
  useEffect(() => {
    if (!isOnline || !profileId || typeof navigator === 'undefined' || !navigator.geolocation) {
      return;
    }
    // Write the first fix immediately for a newly assigned incident.
    lastLocationWriteRef.current = null;

    const watchId = navigator.geolocation.watchPosition(
      async (pos) => {
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        const geohash = encodeGeoHash(lat, lng, 7);
        setGpsError(null);
        setResponderCoords({
          lat,
          lng,
          geohash,
          accuracyM: Math.round(pos.coords.accuracy),
        });

        const supabase = getSupabaseBrowserClient();
        if (!supabase || demoEvaluatorAccess) return;

        const now = Date.now();
        const last = lastLocationWriteRef.current;
        if (
          last &&
          now - last.at < LOCATION_WRITE_INTERVAL_MS &&
          haversineMeters(last.lat, last.lng, lat, lng) < LOCATION_WRITE_MIN_MOVE_M
        ) {
          return;
        }
        lastLocationWriteRef.current = { at: now, lat, lng };

        const nowIso = new Date(now).toISOString();
        await supabase
          .from('profiles')
          .update({
            current_lat: lat,
            current_lng: lng,
            current_geohash: geohash,
            last_location_at: nowIso,
          })
          .eq('id', profileId);

        if (activeAssignedIncidentId) {
          await supabase
            .from('incidents')
            .update({
              responder_lat: lat,
              responder_lng: lng,
              responder_updated_at: nowIso,
            })
            .eq('id', activeAssignedIncidentId)
            .eq('responder_id', profileId);
        }
      },
      (err) => {
        setGpsError(err.message || 'Location access denied.');
      },
      { enableHighAccuracy: true, maximumAge: 3000, timeout: 15000 }
    );

    return () => {
      navigator.geolocation.clearWatch(watchId);
    };
  }, [isOnline, profileId, activeAssignedIncidentId, demoEvaluatorAccess]);

  const handleToggleAvailability = async () => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase || !profile) return;
    if (demoEvaluatorAccess) {
      setActionNotice('Demo preview: availability is not saved to a live responder profile.');
      return;
    }

    const next = !isOnline;
    const { error } = await supabase
      .from('profiles')
      .update({ is_available: next })
      .eq('id', profile.id);

    if (error) {
      setActionNotice(error.message);
      return;
    }
    await refreshProfile();
  };

  const handleAcceptDispatch = async (incident: Incident) => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase || !profile) return;
    if (activeAssignedIncident) {
      setActionNotice('Close your current assigned incident before accepting another dispatch.');
      return;
    }

    const nowIso = new Date().toISOString();
    const credentialId =
      profile.responder_tier === 'TIER_A_NMC'
        ? profile.nmc_registration_id
        : profile.responder_tier === 'TIER_B_BLS'
          ? profile.bls_certification_id
          : null;
    if (!profile.responder_tier || !credentialId) {
      setActionNotice('A responder tier and credential ID are required before accepting dispatches.');
      return;
    }

    const claim: Partial<Omit<Incident, 'triage_notes'>> = {
      status: 'DISPATCHED',
      responder_id: profile.id,
      responder_name: profile.full_name,
      responder_tier: profile.responder_tier,
      responder_credential_id: credentialId,
      responder_lat: responderCoords?.lat ?? profile.current_lat,
      responder_lng: responderCoords?.lng ?? profile.current_lng,
      responder_updated_at: nowIso,
      accepted_at: nowIso,
    };

    // Simulated incidents that only exist on this device are updated locally.
    if (!isLocalOnlyDemoIncident(incident.id)) {
      if (demoEvaluatorAccess) {
        setActionNotice('Demo preview can only accept simulated incidents.');
        return;
      }

      const { data: openRows, error: openError } = await supabase
        .from('incidents')
        .select('id')
        .eq('responder_id', profile.id)
        .in('status', OPEN_ASSIGNED_STATUSES)
        .limit(1);
      if (openError) {
        setActionNotice(`Unable to check your current assignment: ${openError.message}`);
        return;
      }
      if (openRows && openRows.length > 0) {
        setActionNotice('You already have an open assigned incident. Close it before accepting another.');
        await loadMeshData();
        return;
      }

      const { data: claimedRows, error } = await supabase
        .from('incidents')
        .update(claim)
        .eq('id', incident.id)
        .eq('status', 'ACTIVE')
        .is('responder_id', null)
        .select('id');

      if (error) {
        setActionNotice(`Unable to claim dispatch: ${error.message}`);
        return;
      }
      if (!claimedRows || claimedRows.length === 0) {
        setActionNotice(
          'This dispatch was already claimed by another responder. The queue has been refreshed.'
        );
        await loadMeshData();
        return;
      }
    }

    updateLocalDemoIncident(incident.id, claim);
    setActionNotice(
      'Dispatch accepted and assigned to your responder account.'
    );
    await loadMeshData();
  };

  const handleTransitionStatus = async (incident: Incident, nextStatus: IncidentStatus) => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    // Forward-only lifecycle.
    if (INCIDENT_STATUS_RANK[nextStatus] <= INCIDENT_STATUS_RANK[incident.status]) return;

    const nowIso = new Date().toISOString();
    const updates: Record<string, unknown> = { status: nextStatus };
    if (nextStatus === 'EN_ROUTE') updates.en_route_at = nowIso;
    if (nextStatus === 'STABILIZED') updates.stabilized_at = nowIso;
    if (nextStatus === 'CLOSED') {
      updates.closed_at = nowIso;
      updates.ephemeral_key_revoked = true;
      updates.ephemeral_key_revoked_at = nowIso;
    }

    if (!isLocalOnlyDemoIncident(incident.id)) {
      if (demoEvaluatorAccess) {
        setActionNotice('Demo preview can only update simulated incidents.');
        return;
      }
      const { data: changedRows, error } = await supabase
        .from('incidents')
        .update(updates)
        .eq('id', incident.id)
        .eq('status', incident.status)
        .select('id');
      if (error) {
        setActionNotice(error.message);
        return;
      }
      if (!changedRows || changedRows.length === 0) {
        setActionNotice('This incident changed on another device. The live status has been refreshed.');
        await loadMeshData();
        return;
      }
    }
    updateLocalDemoIncident(incident.id, {
      status: nextStatus,
      en_route_at:
        typeof updates.en_route_at === 'string' ? updates.en_route_at : incident.en_route_at,
      stabilized_at:
        typeof updates.stabilized_at === 'string'
          ? updates.stabilized_at
          : incident.stabilized_at,
      closed_at: typeof updates.closed_at === 'string' ? updates.closed_at : incident.closed_at,
      ephemeral_key_revoked: nextStatus === 'CLOSED' || incident.ephemeral_key_revoked,
      ephemeral_key_revoked_at:
        typeof updates.ephemeral_key_revoked_at === 'string'
          ? updates.ephemeral_key_revoked_at
          : incident.ephemeral_key_revoked_at,
    });
    if (nextStatus === 'CLOSED') {
      setTriageGuidance(null);
      setActionNotice('Incident closed and ephemeral E2EE keys revoked.');
    }
    await loadMeshData();
  };

  const handleRadiusDispatchStatus = async (
    item: { dispatch: AlertDispatch; alert: RadiusAlert },
    nextStatus: DispatchStatus
  ) => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      setActionNotice('Supabase is unavailable. Reconnect before updating this dispatch.');
      return;
    }

    if (demoEvaluatorAccess && !item.alert.citizen_id.startsWith('demo:')) {
      setActionNotice('Demo preview can only update demo alerts.');
      return;
    }
    if (DISPATCH_STATUS_RANK[nextStatus] <= DISPATCH_STATUS_RANK[item.dispatch.status]) return;

    // Claim the alert first so only one unit can accept it.
    if (nextStatus === 'accepted') {
      const { data: claimedAlert, error: claimError } = await supabase
        .from('alerts')
        .update({ status: 'accepted' })
        .eq('id', item.alert.id)
        .in('status', CLAIMABLE_ALERT_STATUSES)
        .select('id');
      if (claimError) {
        setActionNotice(`Could not accept this alert: ${claimError.message}`);
        return;
      }
      if (!claimedAlert || claimedAlert.length === 0) {
        setActionNotice('Another unit already accepted this alert. The queue has been refreshed.');
        await loadRadiusDispatches();
        return;
      }
    }
    const releaseAlertClaim = async () => {
      if (nextStatus !== 'accepted') return;
      await supabase
        .from('alerts')
        .update({
          status: CLAIMABLE_ALERT_STATUSES.includes(item.alert.status) ? item.alert.status : 'active',
        })
        .eq('id', item.alert.id)
        .eq('status', 'accepted');
    };

    const now = new Date().toISOString();
    const { data: updatedDispatch, error: dispatchError } = await supabase
      .from('alert_dispatches')
      .update({
        status: nextStatus,
        responded_at: nextStatus === 'accepted' ? now : item.dispatch.responded_at ?? now,
      })
      .eq('id', item.dispatch.id)
      .eq('status', item.dispatch.status)
      .select('*')
      .maybeSingle();
    if (dispatchError) {
      await releaseAlertClaim();
      setActionNotice(`Could not update responder dispatch: ${dispatchError.message}`);
      return;
    }
    if (!updatedDispatch) {
      await releaseAlertClaim();
      setActionNotice('This dispatch changed on another device. The live status has been refreshed.');
      await loadRadiusDispatches();
      return;
    }

    // Only move the alert forward (resolved is terminal); 'accepted' was set above.
    const { error: alertError } =
      nextStatus === 'accepted'
        ? { error: null }
        : await supabase
            .from('alerts')
            .update({ status: nextStatus })
            .eq('id', item.alert.id)
            .in('status', alertStatusesBefore(nextStatus));
    if (alertError) {
      setActionNotice(
        `Dispatch updated, but alert status could not be synchronized: ${alertError.message}`
      );
    } else {
      setActionNotice(`Dispatch status updated to ${nextStatus.replace('_', ' ')}.`);
    }
    await loadRadiusDispatches();
  };

  const handleRunGeminiTriage = async (incident: Incident) => {
    setTriageLoading(true);
    setTriageNotice(null);
    try {
      const res = await fetch('/api/triage/assist', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session?.access_token ?? ''}`,
        },
        body: JSON.stringify({ incidentId: incident.id }),
      });
      const json = (await res.json()) as {
        configured: boolean;
        guidance: TriageGuidance | null;
        message?: string;
        error?: string;
      };

      if (!json.configured || !json.guidance) {
        setTriageNotice(json.message || json.error || 'Gemini AI Triage disabled.');
        return;
      }

      setTriageGuidance(json.guidance);
      const supabase = getSupabaseBrowserClient();
      if (supabase && !demoEvaluatorAccess) {
        // triage_notes also carries other keys (greenCorridor, demo markers): re-read the
        // latest value and merge instead of replacing the whole column.
        const { data: latest, error: readError } = await supabase
          .from('incidents')
          .select('triage_notes')
          .eq('id', incident.id)
          .maybeSingle();
        if (readError) {
          setTriageNotice(`Guidance generated but not saved: ${readError.message}`);
          return;
        }
        const existingNotes =
          latest?.triage_notes && typeof latest.triage_notes === 'object'
            ? (latest.triage_notes as Record<string, unknown>)
            : {};
        const { error: writeError } = await supabase
          .from('incidents')
          .update({ triage_notes: { ...existingNotes, ...json.guidance } })
          .eq('id', incident.id);
        if (writeError) setTriageNotice(`Guidance generated but not saved: ${writeError.message}`);
      }
    } catch (err) {
      setTriageNotice(err instanceof Error ? err.message : 'Failed to request AI triage.');
    } finally {
      setTriageLoading(false);
    }
  };

  const handleDownloadIncidentReport = (incident: Incident) => {
    const payload = {
      reportType: 'incident_handover',
      incidentId: incident.id,
      triggerType: incident.trigger_type,
      incidentLocation: { lat: incident.lat, lng: incident.lng, geohash: incident.geohash },
      responder: {
        id: profile?.id,
        name: incident.responder_name,
        tier: incident.responder_tier,
        credentialId: incident.responder_credential_id,
      },
      timestamps: {
        incidentCreatedAt: incident.created_at,
        dispatchAcceptedAt: incident.accepted_at,
        enRouteAt: incident.en_route_at,
        stabilizedAt: incident.stabilized_at,
      },
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pulseguard-incident-${incident.id}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Filter active incoming alerts within 2km GeoHash radius when online GPS is available
  const activeAlerts = useMemo(() => {
    return incidents
      .filter((inc) => inc.status === 'ACTIVE')
      .map((inc) => {
        const distM = responderCoords
          ? haversineMeters(responderCoords.lat, responderCoords.lng, inc.lat, inc.lng)
          : null;
        return { incident: inc, distM };
      })
      .filter(({ distM }) => !radiusOnly2Km || distM === null || distM <= 2000)
      .sort((a, b) => (a.distM ?? 0) - (b.distM ?? 0));
  }, [incidents, responderCoords, radiusOnly2Km]);

  const visibleRadiusDispatches = useMemo(
    () =>
      radiusDispatches.filter(
        ({ dispatch, responder }) =>
          dispatch.distance_km <= 2 &&
          (allNearbyUnits || responder.id === selectedResponderId)
      ),
    [allNearbyUnits, radiusDispatches, selectedResponderId]
  );

  const mapRadiusDispatches = useMemo(() => {
    const byAlert = new Map<
      string,
      (typeof visibleRadiusDispatches)[number]
    >();
    for (const item of visibleRadiusDispatches) {
      const current = byAlert.get(item.alert.id);
      if (
        !current ||
        (item.responder.id === selectedResponderId &&
          current.responder.id !== selectedResponderId) ||
        (item.responder.id === current.responder.id &&
          item.dispatch.distance_km < current.dispatch.distance_km)
      ) {
        byAlert.set(item.alert.id, item);
      }
    }
    return Array.from(byAlert.values()).sort(
      (a, b) =>
        new Date(b.alert.created_at).getTime() - new Date(a.alert.created_at).getTime()
    );
  }, [selectedResponderId, visibleRadiusDispatches]);

  const activeRadiusAlertCount = mapRadiusDispatches.length;
  const activeEmergencyCount = activeAlerts.length + activeRadiusAlertCount;
  const emergencyTriageIncident = activeAssignedIncident ?? activeAlerts[0]?.incident ?? null;
  const stepperIncident =
    activeAssignedIncident ?? activeAlerts[0]?.incident ?? recentlyClosedIncident;

  // Nearest PulseBox AED relative to assigned incident or responder
  const nearestAed = useMemo(() => {
    const refCoords = activeAssignedIncident
      ? { lat: activeAssignedIncident.lat, lng: activeAssignedIncident.lng }
      : responderCoords;
    if (!refCoords || pulseBoxes.length === 0) return null;

    let best: { node: HardwareNode; distanceM: number } | null = null;
    for (const pb of pulseBoxes) {
      const d = haversineMeters(refCoords.lat, refCoords.lng, pb.lat, pb.lng);
      if (!best || d < best.distanceM) {
        best = { node: pb, distanceM: d };
      }
    }
    return best;
  }, [activeAssignedIncident, responderCoords, pulseBoxes]);

  const liveGpsPosition = useMemo(
    () =>
      isOnline && responderCoords
        ? { lat: responderCoords.lat, lng: responderCoords.lng }
        : null,
    [isOnline, responderCoords]
  );
  const selectedUnit = responderUnits.find((unit) => unit.id === selectedResponderId) ?? null;
  const selectedUnitPosition = useMemo(
    () =>
      selectedUnit &&
      Number.isFinite(selectedUnit.lat) &&
      Number.isFinite(selectedUnit.lng) &&
      selectedUnit.lat >= -90 &&
      selectedUnit.lat <= 90 &&
      selectedUnit.lng >= -180 &&
      selectedUnit.lng <= 180
        ? { lat: selectedUnit.lat, lng: selectedUnit.lng }
        : null,
    [selectedUnit]
  );
  const responderMapPosition = liveGpsPosition ?? selectedUnitPosition;
  const latestRadiusAlert = mapRadiusDispatches[0] ?? null;
  const mapMarkers: MapMarkerPoint[] = useMemo(() => {
    const list: MapMarkerPoint[] = [];
    if (responderMapPosition) {
      list.push({
        id: 'selected-responder',
        lat: responderMapPosition.lat,
        lng: responderMapPosition.lng,
        kind: liveGpsPosition ? 'self' : 'responder',
        title: liveGpsPosition
          ? `${profile?.full_name || selectedUnit?.name || 'Responder'} (You)`
          : selectedUnit?.name || 'Selected Responder Unit',
        subtitle: liveGpsPosition
          ? 'Live browser GPS'
          : `${selectedUnit?.type || 'Responder'} unit location`,
      });
    }
    for (const item of activeAlerts) {
      list.push({
        id: item.incident.id,
        lat: item.incident.lat,
        lng: item.incident.lng,
        kind: 'victim',
        title: `${item.incident.victim_name} (${item.incident.trigger_type})`,
        subtitle: item.distM !== null ? `${formatDistance(item.distM)} away` : 'Live SOS',
      });
    }
    for (const { dispatch, alert } of mapRadiusDispatches) {
      const distance =
        dispatch.distance_km < 1
          ? `${Math.round(dispatch.distance_km * 1000)} m away`
          : `${dispatch.distance_km.toFixed(2)} km away`;
      list.push({
        id: `radius-alert-${alert.id}`,
        lat: alert.lat,
        lng: alert.lng,
        kind: 'sos',
        title: `${alert.citizen_name} · ${alert.emergency_type}`,
        subtitle: `${distance} · ${dispatch.status.replace('_', ' ')}`,
        popupLink: {
          href: `https://www.google.com/maps?q=${alert.lat},${alert.lng}`,
          label: 'Open citizen location in Google Maps',
        },
      });
    }
    if (activeAssignedIncident) {
      list.push({
        id: activeAssignedIncident.id,
        lat: activeAssignedIncident.lat,
        lng: activeAssignedIncident.lng,
        kind: 'victim',
        title: `Assigned: ${activeAssignedIncident.victim_name}`,
        subtitle: `${activeAssignedIncident.status} · ${activeAssignedIncident.victim_blood_group || 'Blood Group Unknown'}`,
      });
    }
    for (const pb of pulseBoxes) {
      list.push({
        id: pb.id,
        lat: pb.lat,
        lng: pb.lng,
        kind: 'aed',
        title: pb.label,
        subtitle: `PulseBox AED (${pb.aed_status || 'N/A'})`,
      });
    }
    return list;
  }, [
    responderMapPosition,
    liveGpsPosition,
    selectedUnit,
    profile,
    activeAlerts,
    activeAssignedIncident,
    mapRadiusDispatches,
    pulseBoxes,
  ]);

  const mapCenter =
    liveGpsPosition ??
    selectedUnitPosition ??
    (latestRadiusAlert
      ? { lat: latestRadiusAlert.alert.lat, lng: latestRadiusAlert.alert.lng }
      : null) ??
    (activeAssignedIncident
      ? { lat: activeAssignedIncident.lat, lng: activeAssignedIncident.lng }
      : null) ??
    (activeAlerts[0]
      ? { lat: activeAlerts[0].incident.lat, lng: activeAlerts[0].incident.lng }
      : null) ??
    (pulseBoxes[0] ? { lat: pulseBoxes[0].lat, lng: pulseBoxes[0].lng } : null);

  const mapBoundsMarkers = useMemo(() => {
    const focusMarkers = mapMarkers.filter(
      (marker) => marker.kind === 'sos' || marker.id === 'selected-responder'
    );
    if (focusMarkers.length > 0) return focusMarkers;
    if (activeAssignedIncident) {
      return mapMarkers.filter((marker) => marker.id === activeAssignedIncident.id);
    }
    if (activeAlerts[0]) {
      return mapMarkers.filter((marker) => marker.id === activeAlerts[0].incident.id);
    }
    return [];
  }, [activeAlerts, activeAssignedIncident, mapMarkers]);

  // Memoized so the map doesn't redraw its overlays on every render.
  const dispatchConnector = useMemo(
    () =>
      responderMapPosition && latestRadiusAlert
        ? ([
            [responderMapPosition.lat, responderMapPosition.lng],
            [latestRadiusAlert.alert.lat, latestRadiusAlert.alert.lng],
          ] as Array<[number, number]>)
        : null,
    [responderMapPosition, latestRadiusAlert]
  );
  const radiusCircle = useMemo(
    () =>
      responderMapPosition
        ? { lat: responderMapPosition.lat, lng: responderMapPosition.lng, radiusMeters: 2000 }
        : null,
    [responderMapPosition]
  );

  if (!authorized) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#05080F] p-6 text-slate-200">
        <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-[#0B1120] p-6 text-center">
          <Stethoscope className="mx-auto h-8 w-8 text-emerald-300" />
          <h1 className="mt-3 text-lg font-bold text-white">Responder Mesh access</h1>
          <p className="mt-2 text-sm text-slate-400">
            {loading
              ? 'Loading your account...'
              : 'Sign in with a Responder profile, or use Demo Mode to test the live dispatch mesh.'}
          </p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <button
              type="button"
              onClick={() => {
                setDemoEvaluatorEnabled(true);
                router.replace('/portal/responder');
              }}
              className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-bold text-white hover:bg-emerald-500"
            >
              Open Responder Demo
            </button>
            <button
              type="button"
              onClick={() => router.push('/auth')}
              className="rounded-lg border border-slate-700 px-4 py-2 text-sm font-semibold text-slate-200 hover:border-cyan-500"
            >
              Sign in / Register
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#05080F] text-slate-100">
      <AppNavbar profile={profile} />

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
        {/* Responder Status & Tier Bar */}
        <section className="rounded-2xl border border-slate-800 bg-[#0B1120] p-5">
          <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
            <div>
              <div className="flex items-center gap-2 font-mono text-xs text-emerald-400">
                <Stethoscope className="h-4 w-4" />
                PORTAL B · NMC / NMR TIER A &amp; BLS TIER B RESPONDER MESH
              </div>
              <h1 className="mt-1 text-xl font-extrabold text-white sm:text-2xl">
                {profile?.full_name || 'Responder Dispatch Console'}
              </h1>
              {demoEvaluatorAccess && (
                <div className="mt-2 space-y-1">
                  <DemoEvaluatorBadge active />
                  <p className="text-[11px] text-amber-200/80">
                    Demo preview: only simulated incidents and demo alerts are shown. Live
                    incidents, alerts and dispatches are not shown or changed.
                  </p>
                </div>
              )}
              <div className="mt-1 flex flex-wrap items-center gap-3 font-mono text-xs text-slate-400">
                <span>
                  Tier:{' '}
                  <strong className="text-emerald-300">
                    {profile?.responder_tier || 'Unassigned'}
                  </strong>
                </span>
                {profile?.nmc_registration_id && (
                  <span>NMC ID: {profile.nmc_registration_id}</span>
                )}
                {profile?.abdm_hpr_id && <span>ABDM HPR: {profile.abdm_hpr_id}</span>}
                {profile?.bls_certification_id && (
                  <span>BLS Cert: {profile.bls_certification_id}</span>
                )}
                <span className="inline-flex items-center gap-1">
                  <MapPin className="h-3.5 w-3.5 text-cyan-400" />
                  {responderCoords
                    ? `${responderCoords.lat.toFixed(5)}, ${responderCoords.lng.toFixed(5)} · GeoHash ${responderCoords.geohash}`
                    : gpsError || (isOnline ? 'Streaming GPS...' : 'Toggle Online to stream GPS')}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <span
                className={`rounded-full border px-2.5 py-1 font-mono text-[10px] ${
                  realtimeConnected
                    ? 'border-emerald-500/40 bg-emerald-950/40 text-emerald-200'
                    : 'border-amber-500/40 bg-amber-950/40 text-amber-200'
                }`}
              >
                {realtimeConnected ? 'Realtime Connected' : 'Reconnecting'}
              </span>
              <label className="flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-slate-300">
                Responder unit
                <select
                  aria-label="Active responder unit"
                  value={selectedResponderId}
                  onChange={(event) => {
                    setSelectedResponderId(event.target.value);
                    setAllNearbyUnits(false);
                  }}
                  className="max-w-48 bg-transparent text-xs text-white outline-none"
                >
                  {responderUnits.length === 0 && <option value="">No available units</option>}
                  {responderUnits.map((unit) => (
                    <option key={unit.id} value={unit.id}>
                      {unit.name} · {unit.type}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                onClick={() => setRadiusOnly2Km((prev) => !prev)}
                className={`rounded-lg border px-3 py-2 font-mono text-xs font-semibold ${
                  radiusOnly2Km
                    ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200'
                    : 'border-slate-700 bg-slate-900 text-slate-300'
                }`}
              >
                {radiusOnly2Km ? 'Filter: ≤ 2 km GeoHash Radius' : 'Filter: All Active Alerts'}
              </button>

              <button
                type="button"
                aria-pressed={alertsMuted}
                onClick={() => {
                  if (alertsMuted) {
                    const context = getAlertAudioContext();
                    if (!context) {
                      setActionNotice('Web Audio is unavailable. Use the browser notification option instead.');
                    } else if (context.state === 'suspended') {
                      void context.resume().catch(() => {
                        setActionNotice('Allow audio playback in this browser to hear emergency alerts.');
                      });
                    }
                    if (
                      typeof Notification !== 'undefined' &&
                      Notification.permission === 'default'
                    ) {
                      void Notification.requestPermission().catch(() => {
                        setActionNotice('Browser notification permission could not be requested.');
                      });
                    }
                  }
                  setAlertsMuted((muted) => !muted);
                }}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 font-mono text-xs font-semibold ${
                  alertsMuted
                    ? 'border-slate-700 bg-slate-900 text-slate-300'
                    : 'border-amber-500/50 bg-amber-500/10 text-amber-200'
                }`}
              >
                {alertsMuted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
                {alertsMuted ? 'Enable Alert Sound' : 'Alert sound enabled'}
              </button>

              <button
                type="button"
                disabled={!profile}
                onClick={handleToggleAvailability}
                className={`inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold transition disabled:opacity-50 ${
                  isOnline
                    ? 'bg-emerald-600 text-white shadow-lg shadow-emerald-950/50 hover:bg-emerald-500'
                    : 'border border-slate-700 bg-slate-900 text-slate-200 hover:border-emerald-500/50'
                }`}
              >
                <Power className="h-4 w-4" />
                {isOnline ? 'ONLINE / AVAILABLE (GPS LIVE)' : 'GO ONLINE / AVAILABLE'}
              </button>
            </div>
          </div>

          {actionNotice && (
            <div className="mt-4 flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-950/30 p-3 text-xs text-emerald-200">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
              <span>{actionNotice}</span>
            </div>
          )}
        </section>

        <section className="space-y-3 rounded-2xl border-2 border-red-500/40 bg-red-950/10 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-mono text-xs font-bold text-red-300">
                URGENT 2 KM RADIUS DISPATCHES ({visibleRadiusDispatches.length})
              </h2>
              <p className="mt-1 text-[11px] text-slate-400">
                Incoming alerts are stored in Supabase and synchronized between devices.
              </p>
            </div>
            <button
              type="button"
              aria-pressed={allNearbyUnits}
              onClick={() => setAllNearbyUnits((value) => !value)}
              className={`rounded-lg border px-3 py-2 font-mono text-[10px] font-semibold ${
                allNearbyUnits
                  ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200'
                  : 'border-slate-700 bg-slate-900 text-slate-300'
              }`}
            >
              {allNearbyUnits ? 'Showing All Nearby Units' : 'Show All Nearby Units (2 km)'}
            </button>
          </div>

          {visibleRadiusDispatches.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-700 bg-slate-950/60 p-5 text-center text-xs text-slate-400">
              {radiusDispatches.length
                ? 'No alerts are assigned to this unit. Select another unit or show all nearby units.'
                : 'No active 2 km radius alerts right now.'}
            </div>
          ) : (
            visibleRadiusDispatches.map(({ dispatch, alert, responder }) => {
              const medical =
                alert.medical_profile && typeof alert.medical_profile === 'object'
                  ? alert.medical_profile
                  : {};
              const bloodGroup =
                typeof medical.blood_group === 'string' ? medical.blood_group : 'Not provided';
              const allergies =
                typeof medical.allergies === 'string' ? medical.allergies : 'Not provided';
              const emergencyContact =
                typeof medical.emergency_contact_name === 'string'
                  ? medical.emergency_contact_name
                  : 'Not provided';
              const emergencyPhone =
                typeof medical.emergency_contact_phone === 'string'
                  ? medical.emergency_contact_phone
                  : 'Not provided';
              const distance =
                dispatch.distance_km < 1
                  ? `${Math.round(dispatch.distance_km * 1000)} m away`
                  : `${dispatch.distance_km.toFixed(2)} km away`;
              return (
                <article
                  key={dispatch.id}
                  className="rounded-xl border border-red-500/50 bg-[#0B1120] p-4 shadow-lg shadow-red-950/20"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <span className="rounded bg-red-600 px-2 py-1 font-mono text-[10px] font-bold text-white">
                        URGENT · {alert.emergency_type}
                      </span>
                      <h3 className="mt-2 text-lg font-bold text-white">{alert.citizen_name}</h3>
                      <p className="mt-1 font-mono text-xs text-emerald-200">
                        {distance} · {responder.name}
                      </p>
                    </div>
                    <span className="rounded-full border border-amber-500/40 bg-amber-950/30 px-2.5 py-1 font-mono text-[10px] uppercase text-amber-200">
                      {dispatch.status.replace('_', ' ')}
                    </span>
                  </div>
                  <div className="mt-3 grid gap-2 text-xs text-slate-300 sm:grid-cols-2">
                    <span>
                      Blood group: <strong className="text-red-200">{bloodGroup}</strong>
                    </span>
                    <span>
                      Allergies: <strong className="text-amber-200">{allergies}</strong>
                    </span>
                    <span>
                      ICE contact:{' '}
                      <strong className="text-white">
                        {emergencyContact} · {emergencyPhone}
                      </strong>
                    </span>
                    <span>
                      Location: {alert.lat.toFixed(6)}, {alert.lng.toFixed(6)}
                    </span>
                  </div>
                  <a
                    href={`https://www.google.com/maps?q=${alert.lat},${alert.lng}`}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-3 inline-flex text-xs font-semibold text-cyan-300 underline"
                  >
                    Open citizen location in Google Maps
                  </a>
                  <div className="mt-4 flex flex-wrap gap-2">
                    {dispatch.status === 'notified' &&
                      !CLAIMABLE_ALERT_STATUSES.includes(alert.status) && (
                        <span className="rounded-lg border border-slate-700 px-3 py-2 text-xs text-slate-400">
                          Accepted by another unit
                        </span>
                      )}
                    {dispatch.status === 'notified' &&
                      CLAIMABLE_ALERT_STATUSES.includes(alert.status) && (
                      <button
                        type="button"
                        onClick={() =>
                          void handleRadiusDispatchStatus({ dispatch, alert }, 'accepted')
                        }
                        className="rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-500"
                      >
                        Accept Dispatch
                      </button>
                    )}
                    {dispatch.status === 'accepted' && (
                      <button
                        type="button"
                        onClick={() =>
                          void handleRadiusDispatchStatus({ dispatch, alert }, 'en_route')
                        }
                        className="rounded-lg bg-cyan-600 px-3 py-2 text-xs font-bold text-white hover:bg-cyan-500"
                      >
                        En Route
                      </button>
                    )}
                    {['accepted', 'en_route'].includes(dispatch.status) && (
                      <button
                        type="button"
                        onClick={() =>
                          void handleRadiusDispatchStatus({ dispatch, alert }, 'resolved')
                        }
                        className="rounded-lg border border-emerald-500/50 bg-emerald-950/40 px-3 py-2 text-xs font-bold text-emerald-200 hover:bg-emerald-900/50"
                      >
                        Mark Resolved
                      </button>
                    )}
                  </div>
                </article>
              );
            })
          )}
        </section>

        {stepperIncident && <IncidentStatusStepper incident={stepperIncident} />}

        {/* Active dispatch and clinical triage panel */}
        {activeAssignedIncident && (
          <section className="space-y-4 rounded-2xl border-2 border-emerald-500/60 bg-emerald-950/15 p-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <div className="font-mono text-xs font-bold text-emerald-300">
                  ASSIGNED DISPATCH · STATUS: {activeAssignedIncident.status}
                </div>
                <h2 className="mt-1 text-xl font-bold text-white">
                  {activeAssignedIncident.victim_name} · {activeAssignedIncident.trigger_type}
                </h2>
                <div className="mt-2 flex flex-wrap gap-3 font-mono text-xs text-slate-300">
                  <span>
                    Blood Group:{' '}
                    <strong className="text-red-300">
                      {activeAssignedIncident.victim_blood_group || 'Unknown'}
                    </strong>
                  </span>
                  <span>
                    Allergies:{' '}
                    <strong className="text-amber-300">
                      {activeAssignedIncident.victim_allergies || 'Not provided'}
                    </strong>
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <HeartPulse className="h-3.5 w-3.5 text-red-400" />
                    HR {activeAssignedIncident.hr_bpm ?? '--'} BPM · SpO2{' '}
                    {activeAssignedIncident.spo2_pct ?? '--'}% · RMSSD{' '}
                    {activeAssignedIncident.hrv_rmssd_ms ?? '--'} ms
                  </span>
                </div>
                {assignedDistanceM !== null && assignedEtaSeconds !== null && (
                  <div className="mt-2 inline-flex items-center gap-1.5 font-mono text-xs text-blue-200">
                    <Navigation className="h-3.5 w-3.5" />
                    {formatEta(assignedEtaSeconds)} • {formatDistance(assignedDistanceM)} away
                    {drivingRoute.route ? ' by road' : ' approx.'}
                  </div>
                )}
                {drivingRoute.loading && (
                  <p className="mt-1 text-[11px] text-slate-400">Refreshing driving route…</p>
                )}
                {drivingRoute.error && (
                  <p className="mt-1 text-[11px] text-amber-300">{drivingRoute.error}</p>
                )}
              </div>

              <div className="flex flex-wrap gap-2">
                {activeAssignedIncident.status === 'DISPATCHED' && (
                  <button
                    type="button"
                    onClick={() => handleTransitionStatus(activeAssignedIncident, 'EN_ROUTE')}
                    className="rounded-xl bg-cyan-600 px-4 py-2 text-xs font-bold text-white hover:bg-cyan-500"
                  >
                    Mark EN_ROUTE
                  </button>
                )}
                {['DISPATCHED', 'EN_ROUTE'].includes(activeAssignedIncident.status) && (
                  <button
                    type="button"
                    onClick={() => handleTransitionStatus(activeAssignedIncident, 'STABILIZED')}
                    className="rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-500"
                  >
                    Mark STABILIZED
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleTransitionStatus(activeAssignedIncident, 'CLOSED')}
                  className="rounded-xl border border-slate-600 bg-slate-900 px-4 py-2 text-xs font-bold text-slate-200 hover:border-red-500/50 hover:text-red-200"
                >
                  Close &amp; Revoke Keys
                </button>
              </div>
            </div>

            <HospitalHandoverCard
              incident={activeAssignedIncident}
              etaLabel={assignedEtaSeconds === null ? null : formatEta(assignedEtaSeconds)}
              severity={displayedTriageGuidance?.urgencyLevel ?? null}
            />

            {/* Incident handover record */}
            <div className="rounded-xl border border-emerald-500/30 bg-[#05080F] p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs font-bold text-white">Incident handover record</div>
                <button
                  type="button"
                  onClick={() => handleDownloadIncidentReport(activeAssignedIncident)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-emerald-400"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download Report
                </button>
              </div>
            </div>

            {/* Nearest PulseBox AED */}
            {nearestAed && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cyan-500/30 bg-cyan-950/20 p-3.5 text-xs">
                <div>
                  <span className="font-mono font-bold text-cyan-300">NEAREST PULSEBOX AED: </span>
                  <span className="font-semibold text-white">{nearestAed.node.label}</span>
                  <span className="ml-2 font-mono text-slate-300">
                    ({formatDistance(nearestAed.distanceM)} · Sprint{' '}
                    {formatEta(estimateEtaSeconds(nearestAed.distanceM))})
                  </span>
                </div>
                <span className="font-mono text-emerald-300">
                  AED Status: {nearestAed.node.aed_status || 'N/A'}
                </span>
              </div>
            )}

            {/* Optional Gemini Live Clinical Triage Protocol Panel */}
            <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-xs font-bold text-cyan-300">
                  <BrainCircuit className="h-4 w-4" />
                  Gemini Live Clinical Triage Protocol (Tailored to Victim Vitals &amp; Allergies)
                </div>
                <button
                  type="button"
                  disabled={triageLoading}
                  onClick={() => handleRunGeminiTriage(activeAssignedIncident)}
                  className="rounded-lg bg-cyan-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
                >
                  {triageLoading ? 'Synthesizing Protocol...' : 'Generate AHA Triage Protocol'}
                </button>
              </div>

              {triageNotice && (
                <div className="mt-3 flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-950/30 p-2.5 text-xs text-amber-200">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
                  <span>{triageNotice}</span>
                </div>
              )}

              {displayedTriageGuidance && (
                <div className="mt-3 space-y-3 border-t border-slate-800 pt-3 text-xs">
                  <p className="text-[11px] leading-relaxed text-slate-400">
                    Decision support only, not a diagnosis. Follow your training and local protocol;
                    contact 112/108 for emergency escalation.
                  </p>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="rounded bg-red-500/20 px-2 py-0.5 font-mono font-bold text-red-300">
                      URGENCY: {displayedTriageGuidance.urgencyLevel}
                    </span>
                    <span className="font-mono text-[11px] text-slate-400">
                      {displayedTriageGuidance.model} · {displayedTriageGuidance.generatedAt}
                    </span>
                  </div>
                  <p className="font-semibold text-white">
                    {displayedTriageGuidance.suspectedCondition}
                  </p>
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <div className="rounded-lg border border-slate-800 bg-[#05080F] p-3">
                      <div className="font-mono text-[10px] font-bold text-emerald-400">
                        IMMEDIATE ACTIONS
                      </div>
                      <ul className="mt-1.5 list-disc space-y-1 pl-4 text-slate-200">
                        {displayedTriageGuidance.immediateActions.map((act, i) => (
                          <li key={i}>{act}</li>
                        ))}
                      </ul>
                    </div>
                    <div className="rounded-lg border border-slate-800 bg-[#05080F] p-3">
                      <div className="font-mono text-[10px] font-bold text-amber-400">
                        ALLERGY &amp; SCOPE CONTRAINDICATIONS
                      </div>
                      <ul className="mt-1.5 list-disc space-y-1 pl-4 text-amber-100">
                        {displayedTriageGuidance.contraindications.map((c, i) => (
                          <li key={i}>{c}</li>
                        ))}
                      </ul>
                    </div>
                  </div>
                  <div className="rounded-lg border border-cyan-500/30 bg-cyan-950/20 p-3 text-cyan-100">
                    <strong>CPR / Shock Protocol:</strong> {displayedTriageGuidance.cprOrShockProtocol}
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-[#05080F] p-3 text-slate-300">
                    <strong>108 EMS SBAR Handover:</strong> {displayedTriageGuidance.handoverSummary108}
                  </div>
                </div>
              )}
            </div>
          </section>
        )}

        {certificateIncident && profile && (
          <GoodSamaritanCertificate
            key={certificateIncident.id}
            incident={certificateIncident}
            responderName={profile.full_name}
            responderTier={profile.responder_tier}
            credentialVerified={credentialOnFile}
          />
        )}

        {emergencyTriageIncident && (
          <EmergencyTriageCard
            incidentId={emergencyTriageIncident.id}
            accessToken={session?.access_token ?? null}
            incidentType={emergencyTriageIncident.trigger_type}
            heartRate={emergencyTriageIncident.hr_bpm}
            bloodGroup={emergencyTriageIncident.victim_blood_group}
            allergies={emergencyTriageIncident.victim_allergies}
          />
        )}

        {/* Incoming 2km GeoHash Code Blue Alerts + Live Map */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <section className="space-y-3 rounded-2xl border border-slate-800 bg-[#0B1120] p-5 lg:col-span-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 font-mono text-xs font-bold text-red-400">
                <Siren className="h-4 w-4" />
                LIVE REALTIME EMERGENCY QUEUE ({activeEmergencyCount})
              </div>
              <span className="font-mono text-[10px] text-slate-400">Supabase Realtime</span>
            </div>

            {activeAlerts.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/50 p-6 text-center text-xs text-slate-400">
                {activeRadiusAlertCount > 0
                  ? `${activeRadiusAlertCount} active radius alert${activeRadiusAlertCount === 1 ? '' : 's'} shown in the dispatch queue above.`
                  : `No unaccepted Code Blue emergencies currently active${
                      radiusOnly2Km && responderCoords ? ' within your 2 km GeoHash radius.' : '.'
                    }`}
              </div>
            ) : (
              activeAlerts.map(({ incident, distM }) => (
                <div
                  key={incident.id}
                  className="rounded-xl border border-red-500/40 bg-red-950/20 p-4"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="rounded bg-red-600 px-2 py-0.5 font-mono text-[10px] font-bold text-white">
                        {incident.trigger_type}
                      </span>
                      {isDemoIncident(incident) && (
                        <span className="ml-1 rounded border border-amber-500/40 bg-amber-950/30 px-2 py-0.5 font-mono text-[10px] font-bold text-amber-200">
                          SIMULATED DEMO
                        </span>
                      )}
                      <h3 className="mt-1.5 text-sm font-bold text-white">{incident.victim_name}</h3>
                    </div>
                    {distM !== null && (
                      <div className="text-right font-mono text-xs text-emerald-300">
                        <div>{formatDistance(distM)}</div>
                        <div className="text-[10px] text-slate-400">
                          ETA {formatEta(estimateEtaSeconds(distM, DRIVING_SPEED_MPS))}
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="mt-2 grid grid-cols-2 gap-1.5 font-mono text-[11px] text-slate-300">
                    <span>GeoHash: {incident.geohash}</span>
                    <span>Blood: {incident.victim_blood_group || 'Unknown'}</span>
                    <span>HR: {incident.hr_bpm ?? '--'} BPM</span>
                    <span>RMSSD: {incident.hrv_rmssd_ms ?? '--'} ms</span>
                  </div>

                  <button
                    type="button"
                    disabled={Boolean(activeAssignedIncident) || !profile}
                    onClick={() => handleAcceptDispatch(incident)}
                    className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    <ShieldCheck className="h-4 w-4" />
                    Accept Dispatch
                  </button>
                </div>
              ))
            )}
          </section>

          <section className="rounded-2xl border border-slate-800 bg-[#0B1120] p-5 lg:col-span-7">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-bold text-white">
                <Navigation className="h-4 w-4 text-cyan-400" />
                Live Responder Tactical Map &amp; PulseBox AEDs
              </div>
              <div className="flex items-center gap-3 font-mono text-[11px]">
                <span className="text-red-300">Active: {activeEmergencyCount}</span>
                <span className="text-slate-400">AED Nodes: {pulseBoxes.length}</span>
              </div>
            </div>
            <LiveMapClient
              center={mapCenter}
              markers={mapMarkers}
              boundsMarkers={mapBoundsMarkers}
              radiusCircle={radiusCircle}
              routeLine={dispatchConnector ?? drivingRoute.route?.coordinates ?? null}
              routeLineDashed={Boolean(dispatchConnector)}
              heightClassName="h-[440px]"
            />
          </section>
        </div>
      </main>
    </div>
  );
}
