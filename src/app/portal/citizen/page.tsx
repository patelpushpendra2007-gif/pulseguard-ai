'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertOctagon,
  BatteryCharging,
  CheckCircle2,
  KeyRound,
  Lock,
  MapPin,
  MessageSquare,
  Navigation,
  ShieldCheck,
  UserCheck,
  XCircle,
} from 'lucide-react';
import AppNavbar from '@/components/AppNavbar';
import FamilyTrackLinkButton from '@/components/FamilyTrackLinkButton';
import EmergencyTriageCard from '@/components/EmergencyTriageCard';
import IncidentStatusStepper, {
  type IncidentTimelineData,
} from '@/components/IncidentStatusStepper';
import LiveMapClient from '@/components/LiveMapClient';
import type { MapMarkerPoint } from '@/components/LiveIncidentMap';
import EdgeAudioSentinelPanel from '@/components/citizen/EdgeAudioSentinelPanel';
import CprVoiceGuide from '@/components/citizen/CprVoiceGuide';
import DecoyCalculatorOverlay from '@/components/citizen/DecoyCalculatorOverlay';
import BiometricCrashPanel, {
  type LiveBiometricTelemetry,
} from '@/components/citizen/BiometricCrashPanel';
import BleRelayConsole from '@/components/citizen/BleRelayConsole';
import OfflineSmsFallback from '@/components/citizen/OfflineSmsFallback';
import MedicalQrCard, {
  type MedicalQrProfileValues,
} from '@/components/citizen/MedicalQrCard';
import { usePortalAccess } from '@/hooks/useSupabaseProfile';
import { useDrivingRoute } from '@/hooks/useDrivingRoute';
import { getSupabaseBrowserClient } from '@/lib/supabase/client';
import type { AlertDispatch, RadiusAlert, ResponderUnit } from '@/lib/dispatch';
import {
  sealEmergencyPacket,
  verifyAndUnpack64ByteFrame,
  type EphemeralEcdhSession,
} from '@/lib/crypto/e2ee';
import {
  encodeGeoHash,
  estimateEtaSeconds,
  formatDistance,
  formatEta,
  haversineMeters,
} from '@/lib/geohash';
import { enqueueOfflineSos } from '@/lib/offline/outbox';
import { getEvaluatorHardwareNodes } from '@/lib/demo/evaluatorData';
import {
  isDemoIncident,
  isResetDemoIncident,
  readDemoIncidents,
  subscribeDemoIncidents,
  updateLocalDemoIncident,
} from '@/lib/demo/simulation';
import type {
  BloodGroup,
  HardwareNode,
  Incident,
  PowerEngineState,
  TriggerType,
} from '@/types/pulseguard';

type IncidentTimelineInput = Pick<
  Incident,
  | 'status'
  | 'accepted_at'
  | 'responder_id'
  | 'en_route_at'
  | 'stabilized_at'
  | 'created_at'
  | 'ephemeral_key_revoked'
  | 'ephemeral_key_revoked_at'
  | 'closed_at'
>;

const DEMO_FALLBACK_COORDINATES = { lat: 32.6228, lng: 75.0124 };

function toIncidentTimeline(incident: IncidentTimelineInput): IncidentTimelineData {
  return {
    status: incident.status,
    accepted_at: incident.accepted_at,
    en_route_at: incident.en_route_at,
    stabilized_at: incident.stabilized_at,
    created_at: incident.created_at,
    ephemeral_key_revoked_at: incident.ephemeral_key_revoked_at,
    closed_at: incident.closed_at,
    responderAssigned: Boolean(incident.accepted_at || incident.responder_id),
    keyRevoked: Boolean(incident.ephemeral_key_revoked || incident.ephemeral_key_revoked_at),
  };
}

function getCurrent64ByteFrame(frame: unknown): string | null {
  if (typeof frame !== 'string' || frame.length !== 88) return null;
  try {
    return atob(frame).length === 64 ? frame : null;
  } catch {
    return null;
  }
}

export default function CitizenPortalPage() {
  const {
    loading,
    session,
    profile,
    refreshProfile,
    authorized,
    demoEvaluatorAccess,
    demoEvaluatorMode,
  } = usePortalAccess('citizen');

  const [powerState, setPowerState] = useState<PowerEngineState>('IDLE_SLEEP');
  const [demoMode, setDemoMode] = useState(false);
  const [demoSpikeTriggered, setDemoSpikeTriggered] = useState(false);
  const [demoHeartRate, setDemoHeartRate] = useState<number | null>(null);
  const [demoHeartRates, setDemoHeartRates] = useState<number[]>([]);
  const [gpsCoords, setGpsCoords] = useState<{
    lat: number;
    lng: number;
    accuracyM: number;
    geohash: string;
    updatedAt: string;
  } | null>(null);
  const [gpsError, setGpsError] = useState<string | null>(null);

  const [liveTelemetry, setLiveTelemetry] = useState<LiveBiometricTelemetry>({
    hrBpm: null,
    spo2Pct: null,
    hrvRmssdMs: null,
    linearImuG: null,
    gPeak: null,
    canDeltaVKmh: null,
    rolloverDeg: null,
    omegaDegSec: null,
    dtcCode: null,
  });

  // Medical Onboarding State (edits overlaid cleanly over loaded Supabase profile)
  const [profileEdits, setProfileEdits] = useState<{
    fullName?: string;
    bloodGroup?: BloodGroup | '';
    allergies?: string;
    medicalConditions?: string;
    emName?: string;
    emEmail?: string;
    emPhone?: string;
    dpdpConsent?: boolean;
  }>({});
  const fullName = profileEdits.fullName ?? profile?.full_name ?? '';
  const bloodGroup = profileEdits.bloodGroup ?? profile?.blood_group ?? '';
  const allergies = profileEdits.allergies ?? profile?.allergies ?? '';
  const medicalConditions =
    profileEdits.medicalConditions ?? profile?.medical_conditions ?? '';
  const emName = profileEdits.emName ?? profile?.emergency_contact_name ?? '';
  const emEmail = profileEdits.emEmail ?? profile?.emergency_contact_email ?? '';
  const emPhone = profileEdits.emPhone ?? profile?.emergency_contact_phone ?? '';
  const dpdpConsent = profileEdits.dpdpConsent ?? Boolean(profile?.dpdp_consent_granted);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileNotice, setProfileNotice] = useState<string | null>(null);
  const [medicalIdOpen, setMedicalIdOpen] = useState(false);

  // Active Incidents & PulseBox AEDs
  const [activeIncident, setActiveIncident] = useState<Incident | null>(null);
  const [recentlyClosedIncident, setRecentlyClosedIncident] =
    useState<IncidentTimelineData | null>(null);
  const [pulseBoxes, setPulseBoxes] = useState<HardwareNode[]>([]);
  const [latest64BFrame, setLatest64BFrame] = useState<string | null>(null);
  const [latestPayloadHash, setLatestPayloadHash] = useState<string | null>(null);
  const [verifiedUnpackPreview, setVerifiedUnpackPreview] = useState<string | null>(null);

  // Ephemeral session CryptoKey held strictly in volatile memory until incident closure
  const ephemeralSessionRef = useRef<EphemeralEcdhSession | null>(null);
  const countdownAudioContextRef = useRef<AudioContext | null>(null);

  // 5-Second Cancelable Haptic Countdown State
  const [countdown, setCountdown] = useState<{
    secondsLeft: number;
    triggerType: TriggerType;
    reason: string;
  } | null>(null);
  const [dispatching, setDispatching] = useState(false);
  const [dispatchNotice, setDispatchNotice] = useState<string | null>(null);
  const [radiusAlert, setRadiusAlert] = useState<RadiusAlert | null>(null);
  const [alertResponders, setAlertResponders] = useState<
    Array<ResponderUnit & { distance_km: number }>
  >([]);
  const [radiusDispatches, setRadiusDispatches] = useState<AlertDispatch[]>([]);
  const [alertRealtimeConnected, setAlertRealtimeConnected] = useState(false);
  const [seedNotice, setSeedNotice] = useState<string | null>(null);

  const seedNearbyResponders = useCallback(async () => {
    setSeedNotice(null);
    const lat = gpsCoords?.lat ?? DEMO_FALLBACK_COORDINATES.lat;
    const lng = gpsCoords?.lng ?? DEMO_FALLBACK_COORDINATES.lng;
    try {
      const response = await fetch('/api/responders/seed-nearby', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(session?.access_token
            ? { Authorization: `Bearer ${session.access_token}` }
            : {}),
        },
        body: JSON.stringify({ lat, lng }),
      });
      const result = (await response.json()) as {
        totalSeeded?: number;
        error?: string;
      };
      if (!response.ok) throw new Error(result.error || 'Could not seed nearby responder units.');
      setSeedNotice(
        `${result.totalSeeded ?? 0} test responder units are available near ${lat.toFixed(5)}, ${lng.toFixed(5)}.`
      );
    } catch (error) {
      setSeedNotice(error instanceof Error ? error.message : 'Could not seed nearby responders.');
    }
  }, [gpsCoords, session]);

  const playCountdownBeep = useCallback(() => {
    if (typeof window === 'undefined') return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const context =
        countdownAudioContextRef.current ??
        (countdownAudioContextRef.current = new AudioCtx());
      if (context.state === 'suspended') void context.resume().catch(() => undefined);
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const startAt = context.currentTime;
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(880, startAt);
      gain.gain.setValueAtTime(0.0001, startAt);
      gain.gain.exponentialRampToValueAtTime(0.16, startAt + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.16);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(startAt);
      oscillator.stop(startAt + 0.17);
    } catch {
      setDispatchNotice('Audio alerts are unavailable in this browser.');
    }
  }, []);

  useEffect(
    () => () => {
      const context = countdownAudioContextRef.current;
      if (context && context.state !== 'closed') void context.close();
    },
    []
  );

  // Real Geolocation Watch scaled by the 3-State Low-Power Software Engine
  useEffect(() => {
    if (!authorized || typeof navigator === 'undefined' || !navigator.geolocation) {
      return;
    }

    const highAccuracy = powerState !== 'IDLE_SLEEP';
    const maxAgeMs = powerState === 'CODE_BLUE_ACTIVE' ? 0 : powerState === 'ARMED_VIGILANT' ? 5000 : 30000;

    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        setGpsError(null);
        setGpsCoords({
          lat,
          lng,
          accuracyM: Math.round(pos.coords.accuracy),
          geohash: encodeGeoHash(lat, lng, 7),
          updatedAt: new Date().toLocaleTimeString(),
        });
      },
      (err) => {
        setGpsError(err.message || 'Location access denied.');
      },
      {
        enableHighAccuracy: highAccuracy,
        maximumAge: maxAgeMs,
        timeout: 15000,
      }
    );

    return () => {
      navigator.geolocation.clearWatch(watchId);
    };
  }, [authorized, powerState]);

  // Load user's active incident + PulseBox AEDs + subscribe to Supabase Realtime
  const loadOperationalState = useCallback(async () => {
    const supabase = getSupabaseBrowserClient();
    if (!profile) return;
    const storedDemos = readDemoIncidents();
    const locallyResetIds = new Set(
      storedDemos.filter(isResetDemoIncident).map((incident) => incident.id)
    );
    const localDemo = storedDemos.find(
      (incident) =>
        incident.ownerId === profile.id &&
        incident.status !== 'CLOSED' &&
        !isResetDemoIncident(incident)
    );
    if (!supabase) {
      setActiveIncident(localDemo ?? null);
      if (localDemo) {
        setPowerState('CODE_BLUE_ACTIVE');
        setLatest64BFrame(getCurrent64ByteFrame(localDemo.sms_frame_64b_b64));
        setLatestPayloadHash(localDemo.payload_sha256);
      } else {
        setPowerState((current) =>
          current === 'CODE_BLUE_ACTIVE' ? 'ARMED_VIGILANT' : current
        );
        setLatest64BFrame(null);
        setLatestPayloadHash(null);
      }
      return;
    }

    const [
      { data: incRows, error: incError },
      { data: closedRows, error: closedError },
      { data: aedRows, error: aedError },
    ] = await Promise.all([
      supabase
        .from('incidents')
        .select('*')
        .eq('victim_id', profile.id)
        .neq('status', 'CLOSED')
        .order('created_at', { ascending: false })
        .limit(1),
      supabase
        .from('incidents')
        .select(
          'status, accepted_at, responder_id, en_route_at, stabilized_at, created_at, ephemeral_key_revoked, ephemeral_key_revoked_at, closed_at'
        )
        .eq('victim_id', profile.id)
        .eq('status', 'CLOSED')
        .order('closed_at', { ascending: false })
        .limit(1),
      supabase
        .from('hardware_nodes')
        .select('*')
        .eq('node_type', 'PULSEBOX_AED')
        .eq('status', 'ONLINE'),
    ]);

    // A failed poll (offline, timeout) says nothing about the incident: keep what is shown
    // rather than clearing the active incident, its SMS failover frame and the CPR guide.
    if (incError || closedError || aedError || !navigator.onLine) return;

    const persistedCurrent = incRows?.[0] as Incident | undefined;
    const currentInc =
      (persistedCurrent && !locallyResetIds.has(persistedCurrent.id)
        ? persistedCurrent
        : undefined) ??
      localDemo ??
      null;
    setActiveIncident(currentInc);
    const closedIncident = closedRows?.[0] as IncidentTimelineInput | undefined;
    setRecentlyClosedIncident(
      currentInc || !closedIncident ? null : toIncidentTimeline(closedIncident)
    );
    if (currentInc) {
      setPowerState('CODE_BLUE_ACTIVE');
      setLatest64BFrame(getCurrent64ByteFrame(currentInc.sms_frame_64b_b64));
      setLatestPayloadHash(currentInc.payload_sha256);
    } else {
      if (powerState === 'CODE_BLUE_ACTIVE') setPowerState('ARMED_VIGILANT');
      setLatest64BFrame(null);
      setLatestPayloadHash(null);
      setVerifiedUnpackPreview(null);
    }
    // Same synthetic AED the responder and command demos show.
    setPulseBoxes(
      demoEvaluatorAccess
        ? getEvaluatorHardwareNodes().filter((node) => node.node_type === 'PULSEBOX_AED')
        : (aedRows as HardwareNode[]) || []
    );
  }, [demoEvaluatorAccess, powerState, profile]);

  useEffect(() => subscribeDemoIncidents(() => void loadOperationalState()), [loadOperationalState]);

  useEffect(() => {
    const t = setTimeout(() => {
      void loadOperationalState();
    }, 0);
    return () => clearTimeout(t);
  }, [loadOperationalState]);

  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase || !profile) return;

    const channel = supabase
      .channel(`citizen-incidents-${profile.id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'incidents',
          filter: `victim_id=eq.${profile.id}`,
        },
        (payload) => {
          const next = payload.new as Incident | undefined;
          if (!next) return;
          if (next.status === 'CLOSED') {
            setActiveIncident(null);
            setRecentlyClosedIncident(toIncidentTimeline(next));
            ephemeralSessionRef.current = null;
            setLatest64BFrame(null);
            setLatestPayloadHash(null);
            setVerifiedUnpackPreview(null);
            setPowerState('ARMED_VIGILANT');
            setDispatchNotice(
              'Incident closed — session keys revoked and sensitive incident details cleared from this view.'
            );
          } else {
            setActiveIncident(next);
            setRecentlyClosedIncident(null);
            setPowerState('CODE_BLUE_ACTIVE');
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [profile]);

  const activeRadiusAlertId = radiusAlert?.id;

  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase || !activeRadiusAlertId) return;

    const refreshRadiusAlert = async () => {
      const [{ data: alertData, error: alertError }, { data: dispatchData, error: dispatchError }] =
        await Promise.all([
          supabase.from('alerts').select('*').eq('id', activeRadiusAlertId).maybeSingle(),
          supabase.from('alert_dispatches').select('*').eq('alert_id', activeRadiusAlertId),
        ]);
      if (alertError || dispatchError) {
        setDispatchNotice(
          `Could not refresh live responder status: ${(alertError || dispatchError)?.message}`
        );
        return;
      }
      if (alertData) setRadiusAlert(alertData as RadiusAlert);
      setRadiusDispatches((dispatchData || []) as AlertDispatch[]);
    };

    const channel = supabase
      .channel(`citizen-radius-alert-${activeRadiusAlertId}`)
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'alerts', filter: `id=eq.${activeRadiusAlertId}` },
        (payload) => setRadiusAlert(payload.new as RadiusAlert)
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'alert_dispatches',
          filter: `alert_id=eq.${activeRadiusAlertId}`,
        },
        (payload) => {
          const next = payload.new as AlertDispatch;
          if (!next.id) return;
          setRadiusDispatches((current) => [
            ...current.filter((dispatch) => dispatch.id !== next.id),
            next,
          ]);
        }
      )
      .subscribe((status) => setAlertRealtimeConnected(status === 'SUBSCRIBED'));
    void refreshRadiusAlert();
    const pollId = window.setInterval(() => void refreshRadiusAlert(), 3000);

    return () => {
      window.clearInterval(pollId);
      setAlertRealtimeConnected(false);
      void supabase.removeChannel(channel);
    };
  }, [activeRadiusAlertId]);

  useEffect(() => {
    if (!profile) return;
    const pollId = window.setInterval(() => {
      void loadOperationalState();
    }, 3000);
    return () => window.clearInterval(pollId);
  }, [loadOperationalState, profile]);

  // Execute real Code Blue SOS Dispatch
  const executeCodeBlueDispatch = useCallback(
    async (triggerType: TriggerType, reason: string) => {
      if (dispatching) return;
      if (!profile) {
        setDispatchNotice('Sign in first to dispatch SOS to Supabase Realtime responders.');
        return;
      }

      setDispatching(true);
      setDispatchNotice(null);

      try {
        const dispatchTelemetry = demoMode
          ? { ...liveTelemetry, hrBpm: demoHeartRate ?? 74 }
          : liveTelemetry;
        let coords = gpsCoords;
        if (!coords && navigator.geolocation) {
          coords = await new Promise((resolve) => {
            navigator.geolocation.getCurrentPosition(
              (pos) =>
                resolve({
                  lat: pos.coords.latitude,
                  lng: pos.coords.longitude,
                  accuracyM: Math.round(pos.coords.accuracy),
                  geohash: encodeGeoHash(pos.coords.latitude, pos.coords.longitude, 7),
                  updatedAt: new Date().toLocaleTimeString(),
                }),
              () => resolve(null),
              { enableHighAccuracy: true, timeout: 8000 }
            );
          });
        }

        if (!coords) {
          // Never send a made-up location for a real emergency: responders would be
          // routed to the wrong place. The fixed fallback is only for demo runs.
          if (!demoMode && !demoEvaluatorMode) {
            setDispatchNotice(
              'Your location is unavailable, so responders cannot be routed to you. Call 112 now, or turn on location access and press SOS again. The SMS failover below still works.'
            );
            return;
          }
          coords = {
            ...DEMO_FALLBACK_COORDINATES,
            accuracyM: 0,
            geohash: encodeGeoHash(
              DEMO_FALLBACK_COORDINATES.lat,
              DEMO_FALLBACK_COORDINATES.lng,
              7
            ),
            updatedAt: 'Demo fallback',
          };
        }

        let radiusDispatchSummary = '';
        let radiusDispatchError: string | null = null;
        try {
          const response = await fetch('/api/alerts/trigger', {
            method: 'POST',
            // A stalled network must not leave the SOS button spinning forever.
            signal: AbortSignal.timeout(15_000),
            headers: {
              'Content-Type': 'application/json',
              ...(session?.access_token
                ? { Authorization: `Bearer ${session.access_token}` }
                : {}),
            },
            body: JSON.stringify({
              lat: coords.lat,
              lng: coords.lng,
              emergencyType: triggerType,
              citizenName: profile.full_name,
              radiusKm: 2,
              medicalProfile: {
                blood_group: profile.blood_group,
                allergies: profile.allergies,
                medical_conditions: profile.medical_conditions,
                emergency_contact_name: profile.emergency_contact_name,
                emergency_contact_phone: profile.emergency_contact_phone,
              },
            }),
          });
          const result = (await response.json()) as {
            alert?: RadiusAlert;
            matchedResponders?: Array<ResponderUnit & { distance_km: number }>;
            totalNotified?: number;
            radiusKm?: number;
            dispatches?: AlertDispatch[];
            error?: string;
            warning?: string;
          };
          if (!response.ok || !result.alert) {
            throw new Error(result.error || 'The 2 km responder dispatch could not be completed.');
          }
          setRadiusAlert(result.alert);
          setAlertResponders(result.matchedResponders || []);
          setRadiusDispatches(result.dispatches || []);
          try {
            window.localStorage.setItem('pulseguard:last-radius-alert', result.alert.id);
          } catch {
            setDispatchNotice('Alert created; this browser could not save its local alert reference.');
          }
          radiusDispatchSummary = `Alert ${result.alert.id} dispatched to ${
            result.totalNotified ?? 0
          } responder(s) within ${result.radiusKm ?? 2} km.${
            result.warning ? ` ${result.warning}` : ''
          }`;
        } catch (error) {
          radiusDispatchError =
            error instanceof DOMException && error.name === 'TimeoutError'
              ? 'The alert service did not respond in time. Call 112 if help is urgent.'
              : error instanceof Error
                ? error.message
                : 'The 2 km responder dispatch failed.';
        }

        if (!session && demoEvaluatorMode) {
          setPowerState('CODE_BLUE_ACTIVE');
          setDispatchNotice(
            radiusDispatchError
              ? `Demo alert failed: ${radiusDispatchError}`
              : `${radiusDispatchSummary} Location ${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)}.`
          );
          return;
        }
        if (radiusDispatchError && !navigator.onLine) {
          setDispatchNotice(`2 km alert service unavailable offline: ${radiusDispatchError}`);
        }

        const medicalSummary = `${profile.id}|${profile.blood_group || 'UNREPORTED'}|${profile.allergies || 'UNREPORTED'}`;
        const { packet, session: ecdhSession } = await sealEmergencyPacket(
          {
            lat: coords.lat,
            lng: coords.lng,
            medicalProfileSummary: medicalSummary,
            hrBpm: dispatchTelemetry.hrBpm ?? 0,
            spo2Pct: dispatchTelemetry.spo2Pct ?? 0,
            hrvRmssdMs: dispatchTelemetry.hrvRmssdMs ?? 0,
            deviceUid: crypto.randomUUID(),
            triggerType,
            offlineQueued: !navigator.onLine,
          },
          {
            victimName: profile.full_name,
            bloodGroup: profile.blood_group,
            allergies: profile.allergies,
            medicalConditions: profile.medical_conditions,
            reason,
            telemetry: dispatchTelemetry,
          }
        );

        ephemeralSessionRef.current = ecdhSession;
        setLatest64BFrame(packet.smsFrame64BBase64);
        setLatestPayloadHash(packet.payloadSha256Hex);

        // Verify local AES-256-GCM decryption round-trip immediately
        const verified = await verifyAndUnpack64ByteFrame(
          packet.smsFrame64BBase64,
          ecdhSession.aesKey
        );
        setVerifiedUnpackPreview(
          `Verified 64B GCM Tag -> (${verified.lat}, ${verified.lng}) · HR ${
            verified.hrBpm > 0 ? `${verified.hrBpm} BPM` : 'not measured'
          } · RMSSD ${
            verified.hrvRmssdMs > 0 ? `${verified.hrvRmssdMs} ms` : 'not measured'
          }`
        );

        // Idempotency key: a queued retry of this SOS can never create a second incident.
        const clientRef = `sos-${crypto.randomUUID()}`;
        const incidentRow = {
          client_ref: clientRef,
          victim_id: profile.id,
          victim_name: profile.full_name,
          victim_blood_group: profile.blood_group,
          victim_allergies: profile.allergies,
          emergency_contact_email: profile.emergency_contact_email,
          emergency_contact_phone: profile.emergency_contact_phone,
          trigger_type: triggerType,
          status: 'ACTIVE',
          lat: coords.lat,
          lng: coords.lng,
          geohash: coords.geohash,
          hr_bpm: dispatchTelemetry.hrBpm,
          spo2_pct: dispatchTelemetry.spo2Pct,
          hrv_rmssd_ms: dispatchTelemetry.hrvRmssdMs,
          linear_imu_g: dispatchTelemetry.linearImuG,
          crash_g_peak:
            dispatchTelemetry.gPeak !== null && dispatchTelemetry.gPeak > 1.5
              ? dispatchTelemetry.gPeak
              : null,
          can_delta_v_kmh:
            dispatchTelemetry.canDeltaVKmh !== null && dispatchTelemetry.canDeltaVKmh > 0
              ? dispatchTelemetry.canDeltaVKmh
              : null,
          rollover_deg:
            dispatchTelemetry.rolloverDeg !== null && dispatchTelemetry.rolloverDeg > 0
              ? dispatchTelemetry.rolloverDeg
              : null,
          omega_deg_s:
            dispatchTelemetry.omegaDegSec !== null && dispatchTelemetry.omegaDegSec > 0
              ? dispatchTelemetry.omegaDegSec
              : null,
          dtc_code: dispatchTelemetry.dtcCode,
          encrypted_payload_b64: packet.encryptedPayloadBase64,
          sms_frame_64b_b64: packet.smsFrame64BBase64,
          payload_sha256: packet.payloadSha256Hex,
          ephemeral_ecdh_pub_jwk: packet.ephemeralPublicKeyJwk,
          ephemeral_key_revoked: false,
          offline_queued: !navigator.onLine,
          email_notified: false,
        };

        const notifyPayload = {};

        const supabase = getSupabaseBrowserClient();
        if (!navigator.onLine || !supabase) {
          await enqueueOfflineSos({
            localId: clientRef,
            createdAt: new Date().toISOString(),
            synced: false,
            supabaseUrl: `${window.location.origin}/supabase-proxy`,
            supabaseAnonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '',
            accessToken: session?.access_token || '',
            incidentRow,
            notifyPayload,
            smsFrame64BBase64: packet.smsFrame64BBase64,
          });
          setPowerState('CODE_BLUE_ACTIVE');
          setDispatchNotice(
            'OFFLINE FAILOVER: 64-byte encrypted SOS frame queued in IndexedDB for Background Sync. Tap the native SMS Failover button below immediately.'
          );
          setDispatching(false);
          return;
        }

        const { data: created, error: insErr } = await supabase
          .from('incidents')
          .insert(incidentRow)
          .select('*')
          .single();

        if (insErr) {
          await enqueueOfflineSos({
            localId: clientRef,
            createdAt: new Date().toISOString(),
            synced: false,
            supabaseUrl: `${window.location.origin}/supabase-proxy`,
            supabaseAnonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '',
            accessToken: session?.access_token || '',
            incidentRow,
            notifyPayload,
            smsFrame64BBase64: packet.smsFrame64BBase64,
          });
          setDispatchNotice(`Network/DB fallback queued offline: ${insErr.message}`);
          setDispatching(false);
          return;
        }

        setActiveIncident(created as Incident);
        setRecentlyClosedIncident(null);
        setPowerState('CODE_BLUE_ACTIVE');

        // Send Resend emergency family alert
        const mailRes = await fetch('/api/dispatch/notify', {
          method: 'POST',
          signal: AbortSignal.timeout(15_000),
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${session?.access_token ?? ''}`,
          },
          body: JSON.stringify({ incidentId: created.id }),
        }).catch(() => null);

        if (mailRes && mailRes.ok) {
          // /api/dispatch/notify records email_notified itself.
          const mailJson = (await mailRes.json()) as { sent?: boolean; message?: string };
          setDispatchNotice(
            mailJson.sent
              ? `${radiusDispatchSummary} Code Blue (${triggerType}) + Resend email alert sent to ${profile.emergency_contact_email}.${radiusDispatchError ? ` 2 km dispatch failed: ${radiusDispatchError}` : ''}`
              : `${radiusDispatchSummary} Code Blue (${triggerType}). ${mailJson.message || ''}${radiusDispatchError ? ` 2 km dispatch failed: ${radiusDispatchError}` : ''}`
          );
        } else {
          setDispatchNotice(
            `${radiusDispatchSummary || `Code Blue dispatched (${triggerType}) to GeoHash ${coords.geohash}.`}${
              radiusDispatchError ? ` 2 km dispatch failed: ${radiusDispatchError}` : ''
            }`
          );
        }
      } catch (error) {
        setDispatchNotice(
          error instanceof Error ? `SOS dispatch failed: ${error.message}` : 'SOS dispatch failed unexpectedly.'
        );
      } finally {
        setDispatching(false);
      }
    },
    [
      demoEvaluatorMode,
      demoHeartRate,
      demoMode,
      dispatching,
      gpsCoords,
      liveTelemetry,
      profile,
      session,
    ]
  );

  // The dispatch callback changes whenever telemetry/GPS change (~60 Hz with sensors on).
  // Timers read it through a ref so they are not cleared and restarted on every sample.
  const executeCodeBlueDispatchRef = useRef(executeCodeBlueDispatch);
  useEffect(() => {
    executeCodeBlueDispatchRef.current = executeCodeBlueDispatch;
  }, [executeCodeBlueDispatch]);

  // Real 5-Second Cancelable Haptic Countdown for autonomous triggers
  const launchHapticCountdown = useCallback(
    (triggerType: TriggerType, reason: string) => {
      if (countdown || activeIncident || dispatching) return;
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate([300, 150, 300, 150, 500, 150, 500]);
      }
      playCountdownBeep();
      setCountdown({ secondsLeft: 5, triggerType, reason });
    },
    [countdown, activeIncident, dispatching, playCountdownBeep]
  );

  // Stable entry points for sensors/effects, so they don't restart when the guard state changes.
  const launchHapticCountdownRef = useRef(launchHapticCountdown);
  useEffect(() => {
    launchHapticCountdownRef.current = launchHapticCountdown;
  }, [launchHapticCountdown]);
  const triggerHapticCountdown = useCallback(
    (triggerType: TriggerType, reason: string) =>
      launchHapticCountdownRef.current(triggerType, reason),
    []
  );
  const handleSafeWordTriggered = useCallback(
    (reason: string) => launchHapticCountdownRef.current('SAFEWORD_VOICE', reason),
    []
  );

  useEffect(() => {
    if (!demoMode || demoSpikeTriggered) return;
    let sampleIndex = 0;
    const intervalId = window.setInterval(() => {
      sampleIndex += 1;
      const bpm = sampleIndex < 5 ? 74 : 152;
      setDemoHeartRate(bpm);
      setDemoHeartRates((previous) => [...previous.slice(-35), bpm]);

      if (sampleIndex === 5) {
        setDemoSpikeTriggered(true);
        triggerHapticCountdown(
          'PPG_BIOMETRIC_DISTRESS',
          'Demo wearable spike detected: heart rate reached 152 BPM.'
        );
      }
    }, 450);

    return () => window.clearInterval(intervalId);
  }, [demoMode, demoSpikeTriggered, triggerHapticCountdown]);

  useEffect(() => {
    if (!countdown) return;
    const { secondsLeft, triggerType, reason } = countdown;

    const timer = setTimeout(() => {
      if (secondsLeft <= 1) {
        setCountdown(null);
        void executeCodeBlueDispatchRef.current(triggerType, reason);
        return;
      }
      playCountdownBeep();
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(180);
      }
      setCountdown((prev) =>
        prev ? { ...prev, secondsLeft: prev.secondsLeft - 1 } : null
      );
    }, 1000);

    return () => clearTimeout(timer);
  }, [countdown, playCountdownBeep]);

  const handleCloseActiveIncident = async () => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase || !activeIncident) return;

    const nowIso = new Date().toISOString();
    const { error } = await supabase
      .from('incidents')
      .update({
        status: 'CLOSED',
        closed_at: nowIso,
        ephemeral_key_revoked: true,
        ephemeral_key_revoked_at: nowIso,
      })
      .eq('id', activeIncident.id);
    if (error) {
      setDispatchNotice(error.message);
      return;
    }
    updateLocalDemoIncident(activeIncident.id, {
      status: 'CLOSED',
      closed_at: nowIso,
      ephemeral_key_revoked: true,
      ephemeral_key_revoked_at: nowIso,
    });

    // Zero out in-memory session key handle
    ephemeralSessionRef.current = null;
    setRecentlyClosedIncident(
      toIncidentTimeline({
        ...activeIncident,
        status: 'CLOSED',
        closed_at: nowIso,
        ephemeral_key_revoked: true,
        ephemeral_key_revoked_at: nowIso,
      })
    );
    setActiveIncident(null);
    setLatest64BFrame(null);
    setLatestPayloadHash(null);
    setVerifiedUnpackPreview(null);
    setPowerState('ARMED_VIGILANT');
    setDispatchNotice(
      'Incident closed — session keys revoked and sensitive incident details cleared from this view.'
    );
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    const supabase = getSupabaseBrowserClient();
    if (!supabase || !profile) return;

    setSavingProfile(true);
    setProfileNotice(null);
    try {
      const nowIso = new Date().toISOString();
      const { error } = await supabase
        .from('profiles')
        .update({
          full_name: fullName.trim(),
          blood_group: bloodGroup || null,
          allergies: allergies.trim() || null,
          medical_conditions: medicalConditions.trim() || null,
          emergency_contact_name: emName.trim(),
          emergency_contact_email: emEmail.trim(),
          emergency_contact_phone: emPhone.trim(),
          dpdp_consent_granted: dpdpConsent,
          dpdp_consent_at: dpdpConsent ? nowIso : null,
        })
        .eq('id', profile.id);

      if (error) throw new Error(error.message);

      if (dpdpConsent !== profile.dpdp_consent_granted) {
        const action = dpdpConsent ? 'GRANTED' : 'REVOKED';
        const { error: consentLogError } = await supabase.from('dpdp_consent_logs').insert([
          {
            user_id: profile.id,
            consent_scope: 'MEDICAL_PROFILE_DISPATCH',
            action,
            purpose_description:
              'Explicit consent to share encrypted blood group, allergies, and live GPS upon Code Blue SOS.',
          },
          {
            user_id: profile.id,
            consent_scope: 'VOICE_RAM_SAFEWORD',
            action,
            purpose_description:
              'On-device volatile RAM audio processing (0 bytes stored/transmitted) for SafeWord detection.',
          },
          {
            user_id: profile.id,
            consent_scope: 'BIOMETRIC_PPG_PROCESSING',
            action,
            purpose_description:
              'On-device biometric signal processing for user-configured distress detection.',
          },
          {
            user_id: profile.id,
            consent_scope: 'EMERGENCY_LOCATION_SHARING',
            action,
            purpose_description: 'Sharing current GPS location with authorized emergency responders after SOS.',
          },
        ]);
        if (consentLogError) throw new Error(consentLogError.message);
      }

      await refreshProfile();
      setProfileNotice('Medical profile and consent settings saved to Supabase PostgreSQL.');
    } catch (err) {
      setProfileNotice(err instanceof Error ? err.message : 'Failed to save profile.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleSaveMedicalId = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const supabase = getSupabaseBrowserClient();
    if (!supabase || !profile) {
      setProfileNotice('Sign in to save your Medical ID and emergency contact.');
      return;
    }

    setSavingProfile(true);
    setProfileNotice(null);
    try {
      const { error } = await supabase
        .from('profiles')
        .update({
          blood_group: bloodGroup || null,
          allergies: allergies.trim() || null,
          medical_conditions: medicalConditions.trim() || null,
          emergency_contact_email: emEmail.trim() || null,
          emergency_contact_phone: emPhone.trim() || null,
        })
        .eq('id', profile.id);

      if (error) throw new Error(error.message);

      await refreshProfile();
      setMedicalIdOpen(false);
      setProfileNotice('Medical ID and emergency contact saved to your profile.');
    } catch (err) {
      setProfileNotice(err instanceof Error ? err.message : 'Failed to save Medical ID.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleSaveQrMedicalProfile = async (values: MedicalQrProfileValues) => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase || !profile) {
      throw new Error('Sign in to sync this medical profile to your PulseGuard account.');
    }

    const { error } = await supabase
      .from('profiles')
      .update({
        blood_group: values.bloodGroup || null,
        allergies: values.allergies.trim() || null,
        medical_conditions: values.chronicConditions.trim() || null,
        emergency_contact_phone: values.icePhone.trim() || null,
      })
      .eq('id', profile.id);

    if (error) throw new Error(error.message);

    setProfileEdits((current) => ({
      ...current,
      bloodGroup: values.bloodGroup,
      allergies: values.allergies,
      medicalConditions: values.chronicConditions,
      emPhone: values.icePhone,
    }));
    await refreshProfile();
  };

  const handleSaveSafewordHash = async (hashHex: string, wordCount: number) => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase || !profile) return;
    const { error } = await supabase
      .from('profiles')
      .update({ safeword_hash: hashHex, safeword_word_count: wordCount })
      .eq('id', profile.id);
    if (error) {
      setProfileNotice(error.message);
      return;
    }
    await refreshProfile();
  };

  const handleCalibrateBaseline = async (hrBpm: number, rmssdMs: number) => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase || !profile) return;
    const { error } = await supabase
      .from('profiles')
      .update({
        baseline_hr_bpm: Math.max(40, Math.min(150, hrBpm)),
        baseline_rmssd_ms: Math.max(10, Math.min(200, rmssdMs)),
      })
      .eq('id', profile.id);
    if (error) {
      setProfileNotice(error.message);
      return;
    }
    await refreshProfile();
  };

  // Compute live map markers & responder ETA from real coordinates
  const mapMarkers: MapMarkerPoint[] = useMemo(() => {
    const list: MapMarkerPoint[] = [];
    if (activeIncident) {
      list.push({
        id: 'victim-self',
        lat: activeIncident.lat,
        lng: activeIncident.lng,
        kind: 'victim',
        title: 'Code Blue Victim Location',
      });
    }

    if (
      gpsCoords &&
      (!activeIncident ||
        haversineMeters(
          activeIncident.lat,
          activeIncident.lng,
          gpsCoords.lat,
          gpsCoords.lng
        ) > 25)
    ) {
      list.push({
        id: 'user-live-location',
        lat: gpsCoords.lat,
        lng: gpsCoords.lng,
        kind: 'self',
        title: 'Your Live GPS Position',
        subtitle: `Accuracy ±${gpsCoords.accuracyM}m`,
      });
    }

    if (
      activeIncident?.responder_lat !== null &&
      activeIncident?.responder_lat !== undefined &&
      activeIncident?.responder_lng !== null &&
      activeIncident?.responder_lng !== undefined
    ) {
      list.push({
        id: 'assigned-responder',
        lat: activeIncident.responder_lat,
        lng: activeIncident.responder_lng,
        kind: 'responder',
        title: activeIncident.responder_name || 'Assigned Responder',
        subtitle: activeIncident.responder_tier || 'Verified Responder',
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
  }, [activeIncident, gpsCoords, pulseBoxes]);

  const mapBoundsMarkers = useMemo(
    () => mapMarkers.filter((marker) => marker.kind !== 'aed' && marker.kind !== 'obd'),
    [mapMarkers]
  );

  const responderDistanceM =
    activeIncident?.responder_lat != null && activeIncident?.responder_lng != null
      ? haversineMeters(
          activeIncident.lat,
          activeIncident.lng,
          activeIncident.responder_lat,
          activeIncident.responder_lng
        )
      : null;

  const responderRouteOrigin =
    activeIncident?.responder_id &&
    ['DISPATCHED', 'EN_ROUTE', 'STABILIZED'].includes(activeIncident.status) &&
    activeIncident.responder_lat != null &&
    activeIncident.responder_lng != null
        ? { lat: activeIncident.responder_lat, lng: activeIncident.responder_lng }
        : null;
  const drivingRoute = useDrivingRoute(
    responderRouteOrigin,
    activeIncident ? { lat: activeIncident.lat, lng: activeIncident.lng } : null,
    responderRouteOrigin !== null
  );
  const displayedDistanceM = drivingRoute.route?.distanceMeters ?? responderDistanceM;
  const displayedEtaSeconds =
    drivingRoute.route?.durationSeconds ??
    (displayedDistanceM !== null ? estimateEtaSeconds(displayedDistanceM) : null);

  const mapCenter = activeIncident
    ? { lat: activeIncident.lat, lng: activeIncident.lng }
    : gpsCoords
      ? { lat: gpsCoords.lat, lng: gpsCoords.lng }
      : pulseBoxes[0]
        ? { lat: pulseBoxes[0].lat, lng: pulseBoxes[0].lng }
        : null;

  const timelineIncident = activeIncident ?? recentlyClosedIncident;
  const smsCoordinates = gpsCoords
    ? { lat: gpsCoords.lat, lng: gpsCoords.lng }
    : activeIncident
      ? { lat: activeIncident.lat, lng: activeIncident.lng }
        : null;
  const smsMapUrl = smsCoordinates
    ? `https://maps.google.com/?q=${smsCoordinates.lat.toFixed(6)},${smsCoordinates.lng.toFixed(6)}`
    : null;
  const smsBody = [
    'PULSEGUARD SOS: I need emergency assistance.',
    smsCoordinates
      ? `Latest GPS: ${smsCoordinates.lat.toFixed(6)}, ${smsCoordinates.lng.toFixed(6)}.`
      : 'GPS coordinates are unavailable.',
    smsMapUrl ? `Map: ${smsMapUrl}` : null,
  ]
    .filter(Boolean)
    .join(' ');
  const offlineSmsUri = `sms:112?body=${encodeURIComponent(smsBody)}`;
  const demoChartPoints = demoHeartRates
    .map((bpm, index) => {
      const x = demoHeartRates.length > 1 ? (index / (demoHeartRates.length - 1)) * 320 : 160;
      const y = Math.max(12, Math.min(92, 92 - ((bpm - 60) / 110) * 74));
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  const toggleDemoSpike = () => {
    if (demoMode) {
      setDemoMode(false);
      setDemoSpikeTriggered(false);
      setDemoHeartRate(null);
      setDemoHeartRates([]);
      return;
    }
    setDemoHeartRates(new Array(20).fill(74));
    setDemoHeartRate(74);
    setDemoSpikeTriggered(false);
    setDemoMode(true);
  };

  if (!authorized) {
    return (
      <div className="min-h-screen bg-[#05080F] p-8 text-center text-sm text-slate-300">
        {loading ? 'Loading your account...' : 'Redirecting to your assigned portal...'}
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#05080F] text-slate-100">
      <AppNavbar profile={profile} userLocation={gpsCoords} />

      {/* 5-Second Cancelable SOS Countdown */}
      {countdown && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="sos-countdown-title"
        >
          <div className="w-full max-w-md rounded-2xl border-2 border-red-500 bg-[#0B1120] p-6 text-center shadow-2xl shadow-red-900/50">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-red-500/20 text-red-400">
              <AlertOctagon className="h-8 w-8 animate-pulse" />
            </div>
            <h2 id="sos-countdown-title" className="mt-3 text-xl font-extrabold text-white">
              SOS dispatch in {countdown.secondsLeft}s
            </h2>
            <p className="mt-1 font-mono text-xs text-red-300">{countdown.triggerType}</p>
            <p className="mt-2 text-xs text-slate-300">{countdown.reason}</p>
            <p className="mt-3 text-xs text-slate-400">
              A beep and vibration repeat each second. Cancel now if this is a false alarm.
            </p>
            <div className="mt-5">
              <button
                type="button"
                onClick={() => {
                  setCountdown(null);
                  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
                    navigator.vibrate(0);
                  }
                  if (demoMode) toggleDemoSpike();
                }}
                className="w-full rounded-xl border border-slate-600 bg-slate-800 py-3 text-sm font-bold text-white hover:bg-slate-700"
              >
                CANCEL (FALSE ALARM)
              </button>
            </div>
          </div>
        </div>
      )}

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 pb-24 sm:px-6 lg:pb-6">
        {/* Top Header: 3-State Low-Power Engine + One-Tap Manual Code Blue SOS */}
        <section className="rounded-2xl border border-slate-800 bg-[#0B1120] p-5">
          <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
            <div>
              <div className="flex items-center gap-2 font-mono text-xs text-cyan-400">
                <BatteryCharging className="h-4 w-4" />
                PORTAL A · 3-STATE LOW-POWER EDGE SENTINEL
              </div>
              <h1 className="mt-1 text-xl font-extrabold text-white sm:text-2xl">
                Citizen &amp; Women Safety Command Console
              </h1>
              <div className="mt-1.5 flex flex-wrap items-center gap-3 font-mono text-xs text-slate-400">
                <span className="inline-flex items-center gap-1">
                  <MapPin className="h-3.5 w-3.5 text-emerald-400" />
                  {gpsCoords
                    ? `${gpsCoords.lat.toFixed(5)}, ${gpsCoords.lng.toFixed(5)} · GeoHash ${gpsCoords.geohash} (±${gpsCoords.accuracyM}m)`
                    : gpsError || 'Acquiring live GPS fix...'}
                </span>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  role="switch"
                  aria-checked={demoMode}
                  disabled={Boolean(countdown) || dispatching || Boolean(activeIncident && !demoMode)}
                  onClick={toggleDemoSpike}
                  className="inline-flex items-center gap-2 rounded-full border border-slate-700 bg-slate-950/70 px-3 py-1.5 text-[11px] font-medium text-slate-300 transition hover:border-cyan-700 hover:text-cyan-100 disabled:opacity-50"
                >
                  <Activity className={`h-3.5 w-3.5 ${demoMode ? 'text-rose-400' : 'text-slate-500'}`} />
                  Demo: Simulate Wearable Spike
                  <span className={demoMode ? 'text-rose-300' : 'text-slate-500'}>
                    {demoMode ? 'ON' : 'OFF'}
                  </span>
                </button>
                {demoMode && (
                  <div className="w-full max-w-lg rounded-xl border border-rose-900/60 bg-rose-950/15 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[10px] font-bold text-rose-300">
                        LIVE DEMO HEART RATE
                      </span>
                      <span className="font-mono text-xs font-bold text-white">
                        {demoHeartRate ?? 74} BPM
                      </span>
                    </div>
                    <svg
                      viewBox="0 0 320 100"
                      role="img"
                      aria-label={`Simulated heart rate waveform at ${demoHeartRate ?? 74} beats per minute`}
                      className="mt-2 h-20 w-full"
                      preserveAspectRatio="none"
                    >
                      <path d="M0 92H320M0 55H320M0 18H320" stroke="#334155" strokeWidth="1" />
                      <polyline
                        points={demoChartPoints}
                        fill="none"
                        stroke="#FB7185"
                        strokeWidth="3"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                    <p className="text-[10px] text-slate-400">
                      74 BPM baseline → 152 BPM spike triggers the SOS countdown.
                    </p>
                  </div>
                )}
                {demoEvaluatorMode && (
                  <div className="flex flex-col gap-1">
                    <button
                      type="button"
                      disabled={dispatching}
                      onClick={() => void seedNearbyResponders()}
                      className="rounded-lg border border-emerald-500/40 bg-emerald-950/30 px-3 py-2 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-900/40 disabled:opacity-50"
                    >
                      Seed Test Units Within 2 km Here
                    </button>
                    {seedNotice && <span role="status" className="text-[10px] text-slate-300">{seedNotice}</span>}
                  </div>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {(['IDLE_SLEEP', 'ARMED_VIGILANT', 'CODE_BLUE_ACTIVE'] as PowerEngineState[]).map(
                (stateKey) => {
                  const active = powerState === stateKey;
                  const disabled = stateKey === 'CODE_BLUE_ACTIVE' && !activeIncident;
                  return (
                    <button
                      key={stateKey}
                      type="button"
                      disabled={disabled}
                      onClick={() => setPowerState(stateKey)}
                      className={`rounded-lg border px-3 py-2 font-mono text-[11px] font-bold transition ${
                        active
                          ? stateKey === 'CODE_BLUE_ACTIVE'
                            ? 'border-red-500 bg-red-600 text-white'
                            : stateKey === 'ARMED_VIGILANT'
                              ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                              : 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                          : 'border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200 disabled:opacity-40'
                      }`}
                    >
                      {stateKey === 'IDLE_SLEEP'
                        ? 'STATE 1 · IDLE VAD'
                        : stateKey === 'ARMED_VIGILANT'
                          ? 'STATE 2 · ARMED FUSION'
                          : 'STATE 3 · CODE BLUE'}
                    </button>
                  );
                }
              )}

              <button
                type="button"
                disabled={dispatching || Boolean(countdown)}
                onClick={() =>
                  launchHapticCountdown('MANUAL_SOS', 'One-tap manual Code Blue SOS trigger')
                }
                className="hidden items-center gap-2 rounded-xl bg-red-600 px-5 py-2.5 text-sm font-extrabold text-white shadow-lg shadow-red-900/40 transition hover:bg-red-500 disabled:opacity-50 lg:inline-flex"
              >
                <AlertOctagon className="h-4 w-4" />
                {dispatching ? 'SEALING E2EE...' : 'ONE-TAP CODE BLUE SOS'}
              </button>
              <a
                href={offlineSmsUri}
                className="hidden items-center gap-2 rounded-xl border border-amber-600/70 bg-amber-950/40 px-4 py-2.5 text-xs font-bold text-amber-100 hover:bg-amber-900/60 lg:inline-flex"
                aria-label="Open an emergency SMS addressed to 112"
              >
                <MessageSquare className="h-4 w-4" />
                Offline SMS SOS · 112
              </a>
              <DecoyCalculatorOverlay />
            </div>
          </div>

          {dispatchNotice && (
            <div className="mt-4 rounded-xl border border-cyan-500/40 bg-cyan-950/30 p-3 text-xs text-cyan-100">
              {dispatchNotice}
            </div>
          )}

          {radiusAlert && (
            <div className="mt-3 rounded-xl border border-red-500/40 bg-red-950/20 p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold text-white">2 km Responder Dispatch</h2>
                  <p className="mt-1 break-all font-mono text-[10px] text-slate-400">
                    Alert ID: {radiusAlert.id}
                  </p>
                </div>
                <span className="rounded-full border border-emerald-500/30 bg-emerald-950/40 px-2 py-1 font-mono text-[10px] text-emerald-200">
                  {alertRealtimeConnected ? 'Realtime Connected' : 'Realtime Reconnecting'}
                </span>
              </div>
              <p className="mt-2 font-mono text-xs text-slate-200">
                {radiusAlert.lat.toFixed(6)}, {radiusAlert.lng.toFixed(6)} · {radiusAlert.emergency_type} ·{' '}
                Status: <strong className="uppercase text-amber-200">{radiusAlert.status}</strong>
              </p>
              <p className="mt-1 text-[11px] text-slate-400">
                {alertResponders.length} responder unit(s) notified within {radiusAlert.radius_km} km.
              </p>
              {alertResponders.length > 0 ? (
                <ul className="mt-2 space-y-1">
                  {alertResponders.map((responder) => {
                    const dispatch = radiusDispatches.find(
                      (item) => item.responder_id === responder.id
                    );
                    return (
                      <li
                        key={responder.id}
                        className="flex flex-wrap justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs"
                      >
                        <span className="text-white">{responder.name} · {responder.type}</span>
                        <span className="font-mono text-emerald-200">
                          {responder.distance_km.toFixed(2)} km · {(dispatch?.status || 'notified').replace('_', ' ')}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="mt-2 text-xs text-amber-200">
                  No available responders were found within 2 km. Seed nearby test units in Demo Mode.
                </p>
              )}
              <a
                href={`https://www.google.com/maps?q=${radiusAlert.lat},${radiusAlert.lng}`}
                target="_blank"
                rel="noreferrer"
                className="mt-3 inline-flex text-xs font-semibold text-cyan-300 underline"
              >
                Open alert coordinates in Google Maps
              </a>
            </div>
          )}

          {verifiedUnpackPreview && (
            <div className="mt-2 flex items-center gap-2 font-mono text-[11px] text-emerald-300">
              <KeyRound className="h-3.5 w-3.5" />
              {verifiedUnpackPreview}
            </div>
          )}
        </section>

        {timelineIncident && <IncidentStatusStepper incident={timelineIncident} />}

        <OfflineSmsFallback
          latitude={activeIncident?.lat ?? gpsCoords?.lat ?? null}
          longitude={activeIncident?.lng ?? gpsCoords?.lng ?? null}
          geohash={activeIncident?.geohash ?? gpsCoords?.geohash ?? null}
          emergencyType={activeIncident?.trigger_type ?? 'MANUAL_SOS'}
          bloodGroup={bloodGroup || null}
          allergies={allergies || null}
          medicalConditions={medicalConditions || null}
        />

        <div
          className="fixed inset-x-3 z-40 flex gap-2 rounded-2xl border border-slate-700 bg-[#0B1120]/95 p-2 shadow-2xl backdrop-blur lg:hidden"
          style={{ bottom: 'calc(env(safe-area-inset-bottom, 0px) + 0.75rem)' }}
        >
          <button
            type="button"
            disabled={dispatching || Boolean(countdown)}
            onClick={() =>
              launchHapticCountdown('MANUAL_SOS', 'One-tap manual Code Blue SOS trigger')
            }
            className="inline-flex min-h-12 flex-1 items-center justify-center gap-2 rounded-xl bg-red-600 px-3 text-xs font-extrabold text-white shadow-lg shadow-red-950/40 disabled:opacity-60"
          >
            <AlertOctagon className="h-4 w-4" />
            {dispatching ? 'SENDING SOS…' : 'ONE-TAP SOS'}
          </button>
          <a
            href={offlineSmsUri}
            className="inline-flex min-h-12 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-amber-600/70 bg-amber-950/50 px-3 text-xs font-bold text-amber-100"
            aria-label="Open an emergency SMS addressed to 112 with latest coordinates"
          >
            <MessageSquare className="h-4 w-4" />
            SMS 112
          </a>
        </div>

        {profile && (
          <section className="flex flex-col justify-between gap-3 rounded-2xl border border-cyan-900/70 bg-cyan-950/20 p-4 sm:flex-row sm:items-center">
            <div>
              <h2 className="text-sm font-bold text-white">Medical ID &amp; Emergency Contact</h2>
              <p className="mt-1 text-xs text-slate-300">
                Blood group: {profile.blood_group || 'Not set'} · Emergency contact:{' '}
                {profile.emergency_contact_email || profile.emergency_contact_phone || 'Not set'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setMedicalIdOpen(true)}
              className="shrink-0 rounded-lg border border-cyan-700 bg-cyan-950/70 px-3 py-2 text-xs font-bold text-cyan-100 hover:bg-cyan-900"
            >
              Edit Medical ID
            </button>
          </section>
        )}

        {profile && (
          <MedicalQrCard
            // Saved values only: unsaved edits in the forms below must not overwrite the card.
            bloodGroup={profile.blood_group ?? ''}
            allergies={profile.allergies ?? ''}
            chronicConditions={profile.medical_conditions ?? ''}
            icePhone={profile.emergency_contact_phone ?? ''}
            onSave={handleSaveQrMedicalProfile}
          />
        )}

        {medicalIdOpen && profile && (
          <div
            className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/70 p-4"
            role="presentation"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) setMedicalIdOpen(false);
            }}
          >
            <section
              role="dialog"
              aria-modal="true"
              aria-labelledby="medical-id-title"
              className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-slate-700 bg-[#0B1120] p-5 shadow-2xl"
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 id="medical-id-title" className="text-lg font-bold text-white">
                    Medical ID &amp; Emergency Contact
                  </h2>
                  <p className="mt-1 text-xs text-slate-400">
                    Saved to your private PulseGuard profile and used for SOS dispatch.
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="Close Medical ID"
                  onClick={() => setMedicalIdOpen(false)}
                  className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                >
                  <XCircle className="h-5 w-5" />
                </button>
              </div>

              <form onSubmit={handleSaveMedicalId} className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="medical-id-blood-group" className="block text-xs text-slate-300">
                    Blood group
                  </label>
                  <select
                    id="medical-id-blood-group"
                    value={bloodGroup}
                    onChange={(event) =>
                      setProfileEdits((prev) => ({
                        ...prev,
                        bloodGroup: event.target.value as BloodGroup | '',
                      }))
                    }
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-cyan-500 focus:outline-none"
                  >
                    <option value="">Not provided</option>
                    {(['O+', 'O-', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-'] as BloodGroup[]).map(
                      (group) => (
                        <option key={group} value={group}>
                          {group}
                        </option>
                      )
                    )}
                  </select>
                </div>
                <div>
                  <label htmlFor="medical-id-allergies" className="block text-xs text-slate-300">
                    Allergies
                  </label>
                  <input
                    id="medical-id-allergies"
                    value={allergies}
                    onChange={(event) =>
                      setProfileEdits((prev) => ({ ...prev, allergies: event.target.value }))
                    }
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-cyan-500 focus:outline-none"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="medical-id-conditions" className="block text-xs text-slate-300">
                    Medical conditions
                  </label>
                  <input
                    id="medical-id-conditions"
                    value={medicalConditions}
                    onChange={(event) =>
                      setProfileEdits((prev) => ({
                        ...prev,
                        medicalConditions: event.target.value,
                      }))
                    }
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-cyan-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="medical-id-email" className="block text-xs text-slate-300">
                    Emergency contact email
                  </label>
                  <input
                    id="medical-id-email"
                    type="email"
                    value={emEmail}
                    onChange={(event) =>
                      setProfileEdits((prev) => ({ ...prev, emEmail: event.target.value }))
                    }
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-cyan-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="medical-id-phone" className="block text-xs text-slate-300">
                    Emergency contact phone
                  </label>
                  <input
                    id="medical-id-phone"
                    type="tel"
                    value={emPhone}
                    onChange={(event) =>
                      setProfileEdits((prev) => ({ ...prev, emPhone: event.target.value }))
                    }
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-cyan-500 focus:outline-none"
                  />
                </div>
                <div className="flex justify-end gap-2 sm:col-span-2">
                  <button
                    type="button"
                    onClick={() => setMedicalIdOpen(false)}
                    className="rounded-lg border border-slate-700 px-3 py-2 text-xs text-slate-300 hover:bg-slate-800"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingProfile}
                    className="rounded-lg bg-cyan-600 px-4 py-2 text-xs font-bold text-white hover:bg-cyan-500 disabled:opacity-50"
                  >
                    {savingProfile ? 'Saving...' : 'Save Medical ID'}
                  </button>
                </div>
              </form>
            </section>
          </div>
        )}

        {/* Active Incident & Incoming Responder Live Tracking */}
        {activeIncident && (
          <section className="rounded-2xl border-2 border-red-500/70 bg-red-950/20 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 font-mono text-xs font-bold text-red-300">
                  <span className="h-2.5 w-2.5 animate-ping rounded-full bg-red-500" />
                  ACTIVE CODE BLUE · STATUS: {activeIncident.status}
                </div>
                {isDemoIncident(activeIncident) && (
                  <p className="mt-1 inline-flex rounded border border-amber-500/40 bg-amber-950/30 px-2 py-0.5 font-mono text-[10px] font-bold text-amber-200">
                    SIMULATED DEMO · NO EMERGENCY ALERT WAS SENT
                  </p>
                )}
                <h2 className="mt-1 text-lg font-bold text-white">
                  {activeIncident.responder_name
                    ? `Responder Assigned: ${activeIncident.responder_name} (${activeIncident.responder_tier})`
                    : 'Broadcasting within 2 km GeoHash Radius for NMC/BLS Responders...'}
                </h2>
                {displayedDistanceM !== null && displayedEtaSeconds !== null && (
                  <div className="mt-1 flex items-center gap-3 font-mono text-xs text-emerald-300">
                    <span className="inline-flex items-center gap-1">
                      <Navigation className="h-3.5 w-3.5" />
                      {formatEta(displayedEtaSeconds)} • {formatDistance(displayedDistanceM)} away
                      {drivingRoute.route ? ' by road' : ' approx.'}
                    </span>
                  </div>
                )}
                {drivingRoute.loading && (
                  <p className="mt-1 text-[11px] text-slate-400">Refreshing driving route…</p>
                )}
                {drivingRoute.error && (
                  <p className="mt-1 text-[11px] text-amber-300">{drivingRoute.error}</p>
                )}
              </div>

              <button
                type="button"
                onClick={handleCloseActiveIncident}
                className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/50 bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-500"
              >
                <XCircle className="h-4 w-4" />
                Mark Safe / Close &amp; Revoke Keys
              </button>
              <FamilyTrackLinkButton incidentId={activeIncident.id} />
            </div>
          </section>
        )}

        <CprVoiceGuide
          key={activeIncident?.id ?? 'standby'}
          isSosActive={Boolean(activeIncident)}
        />

        {activeIncident && (
          <EmergencyTriageCard
            incidentId={activeIncident.id}
            accessToken={session?.access_token ?? null}
            incidentType={activeIncident.trigger_type}
            heartRate={activeIncident.hr_bpm}
            bloodGroup={activeIncident.victim_blood_group}
            allergies={activeIncident.victim_allergies}
          />
        )}

        {/* Live Tactical OpenStreetMap + Leaflet Map */}
        <section className="rounded-2xl border border-slate-800 bg-[#0B1120] p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-white">
                Live GPS GeoHash Map &amp; Incoming Responder Tracking
              </h2>
              <p className="text-xs text-slate-400">
                Displays real browser coordinates, precision-7 GeoHash bounds, nearest PulseBox AEDs,
                and live responder GPS updates.
              </p>
            </div>
            <div className="flex items-center gap-3 font-mono text-[11px] text-slate-400">
              <span>PulseBox AEDs Online: {pulseBoxes.length}</span>
              <span className="inline-flex items-center gap-1 text-emerald-400">
                <Lock className="h-3 w-3" /> ECDH P-256 Active
              </span>
            </div>
          </div>

          <LiveMapClient
            center={mapCenter}
            markers={mapMarkers}
            boundsMarkers={mapBoundsMarkers}
            geohashCells={
              activeIncident?.geohash
                ? [activeIncident.geohash]
                : gpsCoords?.geohash
                  ? [gpsCoords.geohash]
                  : []
            }
            radiusCircle={
              gpsCoords ? { lat: gpsCoords.lat, lng: gpsCoords.lng, radiusMeters: 2000 } : null
            }
            routeLine={drivingRoute.route?.coordinates ?? null}
          />
        </section>

        {/* Tier 1 & Tier 2 Edge Audio + Biometric/Crash Sensor Fusion */}
        <EdgeAudioSentinelPanel
          powerState={powerState}
          savedSafewordHash={profile?.safeword_hash ?? null}
          savedSafewordWordCount={profile?.safeword_word_count ?? 2}
          onSaveSafewordHash={handleSaveSafewordHash}
          onSafeWordTriggered={handleSafeWordTriggered}
        />

        <BiometricCrashPanel
          powerState={powerState}
          baselineHrBpm={profile?.baseline_hr_bpm ?? null}
          baselineRmssdMs={profile?.baseline_rmssd_ms ?? null}
          onCalibrateBaseline={handleCalibrateBaseline}
          onTelemetryChange={setLiveTelemetry}
          onAutonomousTrigger={triggerHapticCountdown}
        />

        {/* Tier 3 Offline 64-Byte SMS Failover & BLE Mesh Console */}
        <BleRelayConsole
          emergencyPhone={profile?.emergency_contact_phone ?? null}
          latest64BFrame={latest64BFrame}
          latestPayloadSha256={latestPayloadHash}
        />

        {/* Medical Profile & DPDP Act 2023 Explicit Consent Form */}
        {profile && (
          <section className="rounded-2xl border border-slate-800 bg-[#0B1120] p-5">
            <div className="flex items-center gap-2 font-mono text-xs text-cyan-400">
              <UserCheck className="h-4 w-4" />
              MEDICAL PROFILE ONBOARDING &amp; DPDP ACT 2023 CONSENT
            </div>
            <h2 className="mt-1 text-base font-bold text-white">
              Emergency Clinical Record &amp; Family Alert Targets
            </h2>

            <form onSubmit={handleSaveProfile} className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <label className="block text-xs text-slate-300">Full Name</label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setProfileEdits((p) => ({ ...p, fullName: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-cyan-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs text-slate-300">Blood Group</label>
                <select
                  value={bloodGroup}
                  onChange={(e) =>
                    setProfileEdits((p) => ({ ...p, bloodGroup: e.target.value as BloodGroup }))
                  }
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-cyan-500 focus:outline-none"
                >
                  <option value="">Not provided</option>
                  {(['O+', 'O-', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-'] as BloodGroup[]).map((bg) => (
                    <option key={bg} value={bg}>
                      {bg}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs text-slate-300">Known Drug / Clinical Allergies</label>
                <input
                  type="text"
                  value={allergies}
                  onChange={(e) => setProfileEdits((p) => ({ ...p, allergies: e.target.value }))}
                  placeholder="List known allergies or leave blank"
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-cyan-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs text-slate-300">Chronic Conditions</label>
                <input
                  type="text"
                  value={medicalConditions}
                  onChange={(e) =>
                    setProfileEdits((p) => ({ ...p, medicalConditions: e.target.value }))
                  }
                  placeholder="List conditions or leave blank"
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-cyan-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs text-slate-300">Emergency Contact Name</label>
                <input
                  type="text"
                  value={emName}
                  onChange={(e) => setProfileEdits((p) => ({ ...p, emName: e.target.value }))}
                  placeholder="Next of kin name"
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-cyan-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs text-slate-300">Emergency Family Email (Resend)</label>
                <input
                  type="email"
                  value={emEmail}
                  onChange={(e) => setProfileEdits((p) => ({ ...p, emEmail: e.target.value }))}
                  placeholder="family@example.com"
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-cyan-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs text-slate-300">Emergency Phone (64B SMS URI)</label>
                <input
                  type="tel"
                  value={emPhone}
                  onChange={(e) => setProfileEdits((p) => ({ ...p, emPhone: e.target.value }))}
                  placeholder="+9198XXXXXXXX"
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-cyan-500 focus:outline-none"
                />
              </div>

              <div className="sm:col-span-2 flex items-center gap-3 rounded-xl border border-slate-800 bg-slate-950/70 p-3">
                <input
                  id="dpdp-consent-check"
                  type="checkbox"
                  checked={dpdpConsent}
                  onChange={(e) =>
                    setProfileEdits((p) => ({ ...p, dpdpConsent: e.target.checked }))
                  }
                  className="h-4 w-4 accent-cyan-500"
                />
                <label htmlFor="dpdp-consent-check" className="text-xs text-slate-300">
                  I grant explicit consent under the <strong>DPDP Act 2023</strong> for on-device
                  biometric fusion, volatile RAM audio SafeWord gating, and E2EE emergency medical
                  dispatch to enrolled NMC/BLS responders &amp; 112.
                </label>
              </div>

              <div className="sm:col-span-2 lg:col-span-3 flex flex-wrap items-center justify-between gap-3">
                {profileNotice ? (
                  <span className="inline-flex items-center gap-1.5 text-xs text-emerald-300">
                    <CheckCircle2 className="h-4 w-4" />
                    {profileNotice}
                  </span>
                ) : (
                  <span className="font-mono text-[11px] text-slate-500">
                    Baseline:{' '}
                    {profile.baseline_hr_bpm == null
                      ? 'Not calibrated'
                      : `${profile.baseline_hr_bpm} BPM`}
                    {' · RMSSD '}
                    {profile.baseline_rmssd_ms == null
                      ? 'Not calibrated'
                      : `${profile.baseline_rmssd_ms} ms`}
                  </span>
                )}
                <button
                  type="submit"
                  disabled={savingProfile}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-600 px-4 py-2 text-xs font-bold text-white hover:bg-cyan-500 disabled:opacity-50"
                >
                  <ShieldCheck className="h-4 w-4" />
                  {savingProfile ? 'Saving...' : 'Save Medical Profile & Consent'}
                </button>
              </div>
            </form>
          </section>
        )}
      </main>
    </div>
  );
}
