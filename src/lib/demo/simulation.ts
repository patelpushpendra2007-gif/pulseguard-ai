import { encodeGeoHash } from '@/lib/geohash';
import { sealEmergencyPacket } from '@/lib/crypto/e2ee';
import type { Incident, Profile, TriageGuidance } from '@/types/pulseguard';

export const DEMO_SESSION_MARKER = 'pulseguard-phase3-demo';
export const DEMO_INCIDENTS_KEY = 'pulseguard:phase3:demo-incidents:v1';
export const DEMO_INCIDENTS_EVENT = 'pulseguard:phase3:demo-incidents-changed';

export type DemoIncidentNotes = TriageGuidance & {
  demoSession: string;
  demoExpiresAt: string;
  demoResetAt?: string;
};

export interface StoredDemoIncident extends Omit<Incident, 'triage_notes'> {
  triage_notes: DemoIncidentNotes;
  ownerId: string;
  synced: boolean;
}

function isIncident(value: unknown): value is StoredDemoIncident {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<StoredDemoIncident>;
  return (
    typeof record.id === 'string' &&
    typeof record.ownerId === 'string' &&
    typeof record.created_at === 'string' &&
    typeof record.lat === 'number' &&
    typeof record.lng === 'number' &&
    typeof record.geohash === 'string' &&
    ['ACTIVE', 'DISPATCHED', 'EN_ROUTE', 'STABILIZED', 'CLOSED'].includes(
      record.status as string
    ) &&
    record.triage_notes?.demoSession === DEMO_SESSION_MARKER
  );
}

export function readDemoIncidents(): StoredDemoIncident[] {
  if (typeof window === 'undefined') return [];
  try {
    const stored = window.localStorage.getItem(DEMO_INCIDENTS_KEY);
    if (!stored) return [];
    const parsed: unknown = JSON.parse(stored);
    return Array.isArray(parsed) ? parsed.filter(isIncident) : [];
  } catch {
    return [];
  }
}

export function writeDemoIncidents(incidents: StoredDemoIncident[]): void {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(DEMO_INCIDENTS_KEY, JSON.stringify(incidents));
  window.dispatchEvent(new Event(DEMO_INCIDENTS_EVENT));
}

export function updateLocalDemoIncident(
  id: string,
  updates: Partial<Omit<Incident, 'triage_notes'>>
): void {
  const incidents = readDemoIncidents();
  if (!incidents.some((incident) => incident.id === id)) return;
  writeDemoIncidents(
    incidents.map((incident) =>
      incident.id === id ? { ...incident, ...updates, updated_at: new Date().toISOString() } : incident
    )
  );
}

export function subscribeDemoIncidents(callback: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  window.addEventListener(DEMO_INCIDENTS_EVENT, callback);
  window.addEventListener('storage', callback);
  return () => {
    window.removeEventListener(DEMO_INCIDENTS_EVENT, callback);
    window.removeEventListener('storage', callback);
  };
}

export function isDemoIncident(incident: { triage_notes?: unknown | null }): boolean {
  const notes = incident.triage_notes;
  return (
    Boolean(notes && typeof notes === 'object') &&
    ((notes as Record<string, unknown>).demoSession === DEMO_SESSION_MARKER ||
      (notes as Record<string, unknown>).model === 'DEMO_PREVIEW')
  );
}

export function isResetDemoIncident(incident: { triage_notes?: unknown | null }): boolean {
  const notes =
    incident.triage_notes && typeof incident.triage_notes === 'object'
      ? (incident.triage_notes as Record<string, unknown>)
      : null;
  return notes?.demoSession === DEMO_SESSION_MARKER && typeof notes.demoResetAt === 'string';
}

export function mergeDemoIncidents(
  persisted: Incident[],
  local: StoredDemoIncident[]
): Incident[] {
  const resetIds = new Set([
    ...persisted.filter((incident) => isResetDemoIncident(incident)).map((incident) => incident.id),
    ...local.filter((incident) => isResetDemoIncident(incident)).map((incident) => incident.id),
  ]);
  const merged = new Map(
    persisted
      .filter((incident) => !isResetDemoIncident(incident) && !resetIds.has(incident.id))
      .map((incident) => [incident.id, incident])
  );
  local.forEach((incident) => {
    if (isResetDemoIncident(incident) || resetIds.has(incident.id)) return;
    if (!incident.synced || !merged.has(incident.id)) merged.set(incident.id, incident);
  });
  return Array.from(merged.values()).sort(
    (left, right) => new Date(right.created_at).getTime() - new Date(left.created_at).getTime()
  );
}

export async function createSimulatedRoadTrauma(
  profile: Profile,
  userLocation: { lat: number; lng: number }
): Promise<StoredDemoIncident> {
  const createdAt = new Date().toISOString();
  const lat = userLocation.lat + 0.008;
  const lng = userLocation.lng + 0.006;
  const id = crypto.randomUUID();
  const deviceUid = `demo-${crypto.randomUUID()}`;
  const { packet } = await sealEmergencyPacket(
    {
      lat,
      lng,
      timestampSec: Math.floor(Date.parse(createdAt) / 1000),
      medicalProfileSummary: `${profile.id}|${profile.blood_group || 'UNREPORTED'}|${profile.allergies || 'UNREPORTED'}`,
      hrBpm: 118,
      spo2Pct: 96,
      hrvRmssdMs: 28,
      deviceUid,
      triggerType: 'AUTOMOTIVE_CRASH_OBD',
      offlineQueued: false,
    },
    {
      demoOnly: true,
      incidentId: id,
      createdAt,
      triggerType: 'AUTOMOTIVE_CRASH_OBD',
      crashGPeak: 3.1,
      canDeltaVKmh: 34,
    }
  );
  const demoExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

  return {
    id,
    ownerId: profile.id,
    synced: false,
    victim_id: profile.id,
    hardware_node_id: null,
    victim_name: 'DEMO · Simulated Road Trauma',
    victim_blood_group: null,
    victim_allergies: null,
    emergency_contact_email: null,
    emergency_contact_phone: null,
    trigger_type: 'AUTOMOTIVE_CRASH_OBD',
    status: 'ACTIVE',
    lat,
    lng,
    geohash: encodeGeoHash(lat, lng, 7),
    hr_bpm: 118,
    spo2_pct: 96,
    hrv_rmssd_ms: 28,
    linear_imu_g: 2.4,
    crash_g_peak: 3.1,
    can_delta_v_kmh: 34,
    rollover_deg: null,
    omega_deg_s: null,
    dtc_code: null,
    encrypted_payload_b64: packet.encryptedPayloadBase64,
    sms_frame_64b_b64: packet.smsFrame64BBase64,
    payload_sha256: packet.payloadSha256Hex,
    ephemeral_ecdh_pub_jwk: packet.ephemeralPublicKeyJwk,
    ephemeral_key_revoked: false,
    ephemeral_key_revoked_at: null,
    offline_queued: false,
    email_notified: false,
    responder_id: null,
    responder_name: null,
    responder_tier: null,
    responder_credential_id: null,
    responder_lat: null,
    responder_lng: null,
    responder_updated_at: null,
    triage_notes: {
      urgencyLevel: 'HIGH',
      suspectedCondition: 'Simulated road-traffic trauma',
      immediateActions: ['Demo-only incident; do not dispatch real-world services.'],
      contraindications: [],
      cprOrShockProtocol: 'Simulation only; not clinical guidance.',
      handoverSummary108: 'Simulated road-trauma incident for PulseGuard demo.',
      generatedAt: createdAt,
      model: 'DEMO',
      demoSession: DEMO_SESSION_MARKER,
      demoExpiresAt,
    },
    accepted_at: null,
    en_route_at: null,
    stabilized_at: null,
    closed_at: null,
    created_at: createdAt,
    updated_at: createdAt,
  };
}
