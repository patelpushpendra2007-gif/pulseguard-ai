import { encodeGeoHash } from '@/lib/geohash';
import { sealEmergencyPacket } from '@/lib/crypto/e2ee';
import type {
  DpdpConsentLog,
  HardwareNode,
  Incident,
  Profile,
  TriageGuidance,
} from '@/types/pulseguard';

const DEMO_RESPONDER_ID = 'd3d30000-0000-4000-8000-000000000010';
const DEMO_OWNER_ID = 'd3d30000-0000-4000-8000-000000000011';
const EVALUATOR_INCIDENTS_KEY = 'pulseguard:demo-evaluator:incidents:v1';
const EVALUATOR_STARTED_AT_KEY = 'pulseguard:demo-evaluator:started-at:v1';
export const EVALUATOR_INCIDENTS_EVENT = 'pulseguard:demo-evaluator:incidents-changed';
const EVALUATOR_PREVIEW_STARTED_AT = Date.now();

type EvaluatorIncidentUpdate = Partial<
  Pick<
    Incident,
    | 'status'
    | 'accepted_at'
    | 'en_route_at'
    | 'stabilized_at'
    | 'closed_at'
    | 'ephemeral_key_revoked'
    | 'ephemeral_key_revoked_at'
  >
>;

function makeGuidance(createdAt: string): TriageGuidance {
  return {
    urgencyLevel: 'HIGH',
    suspectedCondition: 'Synthetic road-trauma demo scenario',
    immediateActions: ['Preview only; do not dispatch or act on this data.'],
    contraindications: [],
    cprOrShockProtocol: 'Demo data only; not clinical guidance.',
    handoverSummary108: 'Synthetic evaluator preview incident.',
    generatedAt: createdAt,
    model: 'DEMO_PREVIEW',
  };
}

function getEvaluatorPreviewStartedAt(): number {
  if (typeof window === 'undefined') return EVALUATOR_PREVIEW_STARTED_AT;
  try {
    const stored = Number(window.localStorage.getItem(EVALUATOR_STARTED_AT_KEY));
    if (Number.isFinite(stored) && stored > 0) return stored;
    const startedAt = Date.now();
    window.localStorage.setItem(EVALUATOR_STARTED_AT_KEY, String(startedAt));
    return startedAt;
  } catch {
    return EVALUATOR_PREVIEW_STARTED_AT;
  }
}

async function makeIncident(
  id: string,
  createdMinutesAgo: number,
  status: Incident['status'],
  triggerType: Incident['trigger_type'],
  lat: number,
  lng: number,
  assigned: boolean,
  hardwareNodeId: string | null,
  deviceUid: string
): Promise<Incident> {
  const createdAt = new Date(
    getEvaluatorPreviewStartedAt() - createdMinutesAgo * 60_000
  ).toISOString();
  const acceptedAt = assigned
    ? new Date(Date.parse(createdAt) + 3 * 60_000).toISOString()
    : null;
  const enRouteAt =
    assigned && status !== 'DISPATCHED'
      ? new Date(Date.parse(createdAt) + 5 * 60_000).toISOString()
      : null;
  const stabilizedAt =
    status === 'STABILIZED'
      ? new Date(Date.parse(createdAt) + 12 * 60_000).toISOString()
      : null;
  const closedAt = status === 'CLOSED' ? stabilizedAt : null;
  const { packet } = await sealEmergencyPacket(
    {
      lat,
      lng,
      timestampSec: Math.floor(Date.parse(createdAt) / 1000),
      medicalProfileSummary: 'SYNTHETIC-EVALUATOR|UNREPORTED|UNREPORTED',
      hrBpm: 112,
      spo2Pct: 97,
      hrvRmssdMs: 31,
      deviceUid,
      triggerType,
      offlineQueued: false,
    },
    {
      demoOnly: true,
      incidentId: id,
      createdAt,
      triggerType,
    }
  );
  return {
    id,
    victim_id: null,
    hardware_node_id: hardwareNodeId,
    victim_name: 'DEMO · Synthetic Emergency',
    victim_blood_group: null,
    victim_allergies: null,
    emergency_contact_email: null,
    emergency_contact_phone: null,
    trigger_type: triggerType,
    status,
    lat,
    lng,
    geohash: encodeGeoHash(lat, lng, 7),
    hr_bpm: 112,
    spo2_pct: 97,
    hrv_rmssd_ms: 31,
    linear_imu_g: 2.2,
    crash_g_peak: 2.8,
    can_delta_v_kmh: 28,
    rollover_deg: null,
    omega_deg_s: null,
    dtc_code: null,
    encrypted_payload_b64: packet.encryptedPayloadBase64,
    sms_frame_64b_b64: packet.smsFrame64BBase64,
    payload_sha256: packet.payloadSha256Hex,
    ephemeral_ecdh_pub_jwk: packet.ephemeralPublicKeyJwk,
    ephemeral_key_revoked: status === 'CLOSED',
    ephemeral_key_revoked_at: closedAt,
    offline_queued: false,
    email_notified: false,
    responder_id: assigned ? DEMO_RESPONDER_ID : null,
    responder_name: assigned ? 'DEMO · Responder Unit' : null,
    responder_tier: assigned ? 'TIER_B_BLS' : null,
    responder_credential_id: null,
    responder_lat: assigned ? lat + 0.008 : null,
    responder_lng: assigned ? lng + 0.005 : null,
    responder_updated_at: assigned ? acceptedAt : null,
    triage_notes: makeGuidance(createdAt),
    accepted_at: acceptedAt,
    en_route_at: enRouteAt,
    stabilized_at: stabilizedAt,
    closed_at: closedAt,
    created_at: createdAt,
    updated_at: createdAt,
  };
}

let evaluatorIncidentsPromise: Promise<Incident[]> | null = null;

export function getEvaluatorIncidents(): Promise<Incident[]> {
  if (!evaluatorIncidentsPromise) {
    evaluatorIncidentsPromise = Promise.all([
    makeIncident(
      'd3d30000-0000-4000-8000-000000000001',
      18,
      'EN_ROUTE',
      'AUTOMOTIVE_CRASH_OBD',
      32.6228,
      75.0123,
      true,
      'd3d30000-0000-4000-8000-000000000021',
      'DEMO-OBD-001'
    ),
    makeIncident(
      'd3d30000-0000-4000-8000-000000000002',
      42,
      'STABILIZED',
      'MANUAL_SOS',
      32.6150,
      75.0210,
      true,
      null,
      'DEMO-MOBILE-002'
    ),
    ]);
  }
  return evaluatorIncidentsPromise;
}

export async function readEvaluatorIncidents(): Promise<Incident[]> {
  const incidents = await getEvaluatorIncidents();
  if (typeof window === 'undefined') return incidents;

  try {
    const stored = window.localStorage.getItem(EVALUATOR_INCIDENTS_KEY);
    if (!stored) return incidents;
    const parsed: unknown = JSON.parse(stored);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return incidents;
    const overrides = parsed as Record<string, EvaluatorIncidentUpdate>;
    return incidents.map((incident) => {
      const override = overrides[incident.id];
      if (!override || !isIncidentStatus(override.status)) return incident;
      return {
        ...incident,
        status: override.status,
        accepted_at: isOptionalTimestamp(override.accepted_at)
          ? override.accepted_at
          : incident.accepted_at,
        en_route_at: isOptionalTimestamp(override.en_route_at)
          ? override.en_route_at
          : incident.en_route_at,
        stabilized_at: isOptionalTimestamp(override.stabilized_at)
          ? override.stabilized_at
          : incident.stabilized_at,
        closed_at: isOptionalTimestamp(override.closed_at) ? override.closed_at : incident.closed_at,
        ephemeral_key_revoked:
          typeof override.ephemeral_key_revoked === 'boolean'
            ? override.ephemeral_key_revoked
            : incident.ephemeral_key_revoked,
        ephemeral_key_revoked_at: isOptionalTimestamp(override.ephemeral_key_revoked_at)
          ? override.ephemeral_key_revoked_at
          : incident.ephemeral_key_revoked_at,
      };
    });
  } catch {
    return incidents;
  }
}

export async function updateEvaluatorIncident(
  id: string,
  updates: EvaluatorIncidentUpdate
): Promise<void> {
  if (typeof window === 'undefined') return;
  const currentIncidents = await readEvaluatorIncidents();
  const incident = currentIncidents.find((item) => item.id === id);
  if (!incident) return;

  const overrides: Record<string, EvaluatorIncidentUpdate> = Object.fromEntries(
    currentIncidents.map((item) => [
      item.id,
      {
        status: item.status,
        accepted_at: item.accepted_at,
        en_route_at: item.en_route_at,
        stabilized_at: item.stabilized_at,
        closed_at: item.closed_at,
        ephemeral_key_revoked: item.ephemeral_key_revoked,
        ephemeral_key_revoked_at: item.ephemeral_key_revoked_at,
      },
    ])
  );
  overrides[id] = { ...overrides[id], ...updates };
  window.localStorage.setItem(EVALUATOR_INCIDENTS_KEY, JSON.stringify(overrides));
  window.dispatchEvent(new Event(EVALUATOR_INCIDENTS_EVENT));
}

export function subscribeEvaluatorIncidents(callback: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  window.addEventListener(EVALUATOR_INCIDENTS_EVENT, callback);
  window.addEventListener('storage', callback);
  return () => {
    window.removeEventListener(EVALUATOR_INCIDENTS_EVENT, callback);
    window.removeEventListener('storage', callback);
  };
}

function isIncidentStatus(value: unknown): value is Incident['status'] {
  return ['ACTIVE', 'DISPATCHED', 'EN_ROUTE', 'STABILIZED', 'CLOSED'].includes(
    value as string
  );
}

function isOptionalTimestamp(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && Number.isFinite(Date.parse(value)));
}

export function getEvaluatorResponder(): Profile {
  return {
    id: DEMO_RESPONDER_ID,
    email: 'demo-responder@example.invalid',
    full_name: 'DEMO · Responder Unit',
    role: 'responder',
    phone: null,
    blood_group: null,
    allergies: null,
    medical_conditions: null,
    emergency_contact_name: null,
    emergency_contact_email: null,
    emergency_contact_phone: null,
    safeword_hash: null,
    safeword_word_count: null,
    baseline_hr_bpm: null,
    baseline_rmssd_ms: null,
    responder_tier: 'TIER_B_BLS',
    nmc_registration_id: null,
    abdm_hpr_id: null,
    bls_certification_id: null,
    specialty: 'Demo preview only',
    is_available: true,
    current_lat: 32.6245,
    current_lng: 75.0140,
    current_geohash: encodeGeoHash(32.6245, 75.0140, 7),
    last_location_at: new Date().toISOString(),
    ecdh_public_key_jwk: null,
    dpdp_consent_granted: false,
    dpdp_consent_at: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
}

export function getEvaluatorHardwareNodes(): HardwareNode[] {
  const now = new Date().toISOString();
  return [
    {
      id: 'd3d30000-0000-4000-8000-000000000020',
      owner_id: DEMO_OWNER_ID,
      device_uid: 'DEMO-AED-001',
      node_type: 'PULSEBOX_AED',
      label: 'DEMO · Central Corridor AED',
      firmware_version: 'demo-only',
      lat: 32.6228,
      lng: 75.0124,
      geohash: encodeGeoHash(32.6228, 75.0124, 7),
      status: 'ONLINE',
      aed_status: 'READY',
      battery_pct: 92,
      last_telemetry: { demo: true },
      last_ping_at: now,
      created_at: now,
      updated_at: now,
    },
    {
      id: 'd3d30000-0000-4000-8000-000000000021',
      owner_id: DEMO_OWNER_ID,
      device_uid: 'DEMO-OBD-001',
      node_type: 'OBD_II_PRO',
      label: 'DEMO · Crash Sensor',
      firmware_version: 'demo-only',
      lat: 32.6150,
      lng: 75.0210,
      geohash: encodeGeoHash(32.6150, 75.0210, 7),
      status: 'ALERT',
      aed_status: null,
      battery_pct: null,
      last_telemetry: { demo: true, crash_g_peak: 2.8 },
      last_ping_at: now,
      created_at: now,
      updated_at: now,
    },
  ];
}

export function getEvaluatorConsentLogs(): DpdpConsentLog[] {
  const now = new Date().toISOString();
  return [
    {
      id: 'd3d30000-0000-4000-8000-000000000030',
      user_id: DEMO_OWNER_ID,
      consent_scope: 'EMERGENCY_LOCATION_SHARING',
      action: 'GRANTED',
      purpose_description: 'Synthetic evaluator preview event; no person or account is associated.',
      legal_basis: 'Demo preview only',
      metadata: { demo: true },
      created_at: now,
    },
    {
      id: 'd3d30000-0000-4000-8000-000000000031',
      user_id: DEMO_OWNER_ID,
      consent_scope: 'HARDWARE_TELEMETRY_INGEST',
      action: 'REVOKED',
      purpose_description: 'Synthetic evaluator preview event; no person or account is associated.',
      legal_basis: 'Demo preview only',
      metadata: { demo: true },
      created_at: new Date(Date.now() - 15 * 60_000).toISOString(),
    },
  ];
}
