import { NextResponse } from 'next/server';
import { enforceRateLimit } from '@/lib/api-security';
import { DRIVING_SPEED_MPS, estimateEtaSeconds, haversineMeters } from '@/lib/geohash';
import { getSupabaseAdminClient } from '@/lib/supabase/server';
import type { IncidentStatus } from '@/types/pulseguard';

const TRACKING_TTL_MS = 24 * 60 * 60 * 1000;
// Live per-incident status: never let a browser or CDN cache it.
const NO_STORE = { 'Cache-Control': 'no-store' };

interface TrackingIncidentRow {
  id: string;
  status: IncidentStatus;
  created_at: string;
  lat: number;
  lng: number;
  responder_lat: number | null;
  responder_lng: number | null;
  triage_notes: Record<string, unknown> | null;
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value
  );
}

function getPublicHospitalLabel(value: unknown): string {
  if (typeof value !== 'string') return 'Awaiting confirmation';
  const label = value.replace(/[\r\n\t]/g, ' ').trim().slice(0, 100);
  if (!label || /@|\d{7,}/.test(label)) return 'Awaiting confirmation';
  return label;
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const rateLimitResponse = enforceRateLimit(request, 'public-track', 120);
  if (rateLimitResponse) return rateLimitResponse;

  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: 'Tracking session not found.' }, { status: 404 });

  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return NextResponse.json(
      { error: 'Public tracking is unavailable until the server database key is configured.' },
      { status: 503 }
    );
  }

  const { data, error } = await supabase
    .from('incidents')
    .select('id, status, created_at, lat, lng, responder_lat, responder_lng, triage_notes')
    .eq('id', id)
    .maybeSingle();

  if (error) {
    return NextResponse.json({ error: 'Could not load tracking status.' }, { status: 503 });
  }
  if (!data) return NextResponse.json({ error: 'Tracking session not found.' }, { status: 404 });

  const incident = data as TrackingIncidentRow;
  if (incident.status === 'CLOSED') {
    return NextResponse.json({ state: 'closed' as const }, { headers: NO_STORE });
  }

  const expiresAt = new Date(incident.created_at).getTime() + TRACKING_TTL_MS;
  if (!Number.isFinite(expiresAt) || Date.now() >= expiresAt) {
    return NextResponse.json({ state: 'expired' as const }, { headers: NO_STORE });
  }

  const notes = incident.triage_notes || {};
  const rawCorridor = notes.greenCorridor;
  const corridor =
    rawCorridor && typeof rawCorridor === 'object'
      ? (rawCorridor as Record<string, unknown>)
      : {};
  const responderDistance =
    incident.responder_lat !== null && incident.responder_lng !== null
      ? haversineMeters(incident.lat, incident.lng, incident.responder_lat, incident.responder_lng)
      : null;
  const dispatchedAt =
    typeof corridor.ambulanceDispatchedAt === 'string' ? corridor.ambulanceDispatchedAt : null;
  const dispatchedTime = dispatchedAt ? Date.parse(dispatchedAt) : Number.NaN;
  const etaSeconds =
    typeof corridor.ambulanceEtaSeconds === 'number' && Number.isFinite(dispatchedTime)
      ? Math.max(
          0,
          Math.min(3600, corridor.ambulanceEtaSeconds) -
            Math.floor((Date.now() - dispatchedTime) / 1000)
        )
      : responderDistance === null
        ? null
        : estimateEtaSeconds(responderDistance, DRIVING_SPEED_MPS);

  return NextResponse.json({
    state: 'active' as const,
    status: incident.status,
    responderEtaSeconds: etaSeconds,
    responderDistanceMeters:
      responderDistance === null ? null : Math.max(0, Math.round(responderDistance / 500) * 500),
    assignedHospital: getPublicHospitalLabel(corridor.assignedHospital),
    greenCorridor: {
      ambulanceDispatched: Boolean(dispatchedAt),
      trafficCleared: typeof corridor.trafficClearedAt === 'string',
      hospitalPreAlertPrepared: typeof corridor.hospitalPreAlertAt === 'string',
    },
    expiresAt: new Date(expiresAt).toISOString(),
  }, { headers: NO_STORE });
}
