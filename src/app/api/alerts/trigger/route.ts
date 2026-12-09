import { NextRequest, NextResponse } from 'next/server';
import {
  enforceRateLimit,
  getBearerToken,
  isJsonObject,
  readJsonBody,
} from '@/lib/api-security';
import { isDemoResponderId } from '@/lib/demo/demoResponders';
import { haversineKm } from '@/lib/dispatch';
import { getSupabaseAdminClient, getSupabaseServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

function isCoordinate(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

function getMedicalProfile(value: unknown): Record<string, string | null> {
  if (!isJsonObject(value)) return {};
  const allowedFields = [
    'blood_group',
    'allergies',
    'medical_conditions',
    'emergency_contact_name',
    'emergency_contact_phone',
  ] as const;
  const medicalProfile: Record<string, string | null> = {};
  for (const field of allowedFields) {
    const item = value[field];
    if (item === undefined || item === null) {
      medicalProfile[field] = null;
    } else if (typeof item === 'string') {
      medicalProfile[field] = item.slice(0, 500);
    }
  }
  return medicalProfile;
}

function boundingBox(lat: number, lng: number, radiusKm: number) {
  const latDelta = radiusKm / 111.32;
  const lngDelta = radiusKm / (111.32 * Math.max(Math.cos((lat * Math.PI) / 180), 0.01));
  return {
    minLat: Math.max(-90, lat - latDelta),
    maxLat: Math.min(90, lat + latDelta),
    minLng: Math.max(-180, lng - lngDelta),
    maxLng: Math.min(180, lng + lngDelta),
  };
}

// Local hotspot broadcaster (npm run notify). Defaults to localhost in development;
// set IP_NOTIFY_URL to point elsewhere, or IP_NOTIFY_URL=off to disable.
function getHotspotNotifyUrl(): string | null {
  const configured = process.env.IP_NOTIFY_URL?.trim();
  if (configured) return configured.toLowerCase() === 'off' ? null : configured;
  return process.env.NODE_ENV === 'production' ? null : 'http://127.0.0.1:4000/trigger';
}

async function notifyHotspotBroadcaster(title: string, message: string): Promise<void> {
  const url = getHotspotNotifyUrl();
  if (!url) return;
  const token = process.env.IP_NOTIFY_TOKEN?.trim();
  try {
    // Never let the optional broadcaster delay the SOS response.
    await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { 'x-notify-token': token } : {}),
      },
      body: JSON.stringify({ title, message }),
      signal: AbortSignal.timeout(1_500),
    });
  } catch {
    // Broadcaster not running; the alert is already saved and dispatched.
  }
}

export async function POST(request: NextRequest) {
  // Coarse per-IP guard first; the per-caller limit is applied once we know who is calling,
  // so many users behind one network address (or one proxy) never block each other's SOS.
  const ipRateLimitResponse = enforceRateLimit(request, 'alerts-trigger-ip', 60);
  if (ipRateLimitResponse) return ipRateLimitResponse;

  const parsed = await readJsonBody(request, 8_192);
  if (parsed.error) return parsed.error;
  if (
    !isJsonObject(parsed.value) ||
    !isCoordinate(parsed.value.lat, -90, 90) ||
    !isCoordinate(parsed.value.lng, -180, 180) ||
    typeof parsed.value.emergencyType !== 'string' ||
    !parsed.value.emergencyType.trim() ||
    typeof parsed.value.citizenName !== 'string' ||
    !parsed.value.citizenName.trim() ||
    (parsed.value.radiusKm !== undefined &&
      (!isCoordinate(parsed.value.radiusKm, 0.01, 50))) ||
    (parsed.value.medicalProfile !== undefined &&
      parsed.value.medicalProfile !== null &&
      !isJsonObject(parsed.value.medicalProfile))
  ) {
    return NextResponse.json(
      { error: 'Provide valid coordinates, emergencyType, citizenName, and an optional radiusKm up to 50.' },
      { status: 400 }
    );
  }

  const accessToken = getBearerToken(request);
  const demoMode = request.cookies.get('pulseguard_demo_evaluator')?.value === '1';
  const userClient = accessToken ? getSupabaseServerClient(accessToken) : null;
  let citizenId: string;

  if (accessToken) {
    if (!userClient) {
      return NextResponse.json({ error: 'Supabase is not configured on the server.' }, { status: 503 });
    }
    const { data, error } = await userClient.auth.getUser(accessToken);
    if (error || !data.user) {
      return NextResponse.json({ error: 'Your sign-in session is invalid or expired.' }, { status: 401 });
    }
    // A signed-in user's SOS is always real, even if a Demo Evaluator cookie is still set:
    // it must be linked to their account and reach real responders.
    citizenId = data.user.id;
    const userRateLimitResponse = enforceRateLimit(request, 'alerts-trigger', 8, 60_000, citizenId);
    if (userRateLimitResponse) return userRateLimitResponse;
  } else if (demoMode) {
    const demoRateLimitResponse = enforceRateLimit(request, 'alerts-trigger-demo', 8);
    if (demoRateLimitResponse) return demoRateLimitResponse;
    citizenId = `demo:${crypto.randomUUID()}`;
  } else {
    return NextResponse.json(
      { error: 'Sign in or enable Demo Evaluator Mode before sending an alert.' },
      { status: 401 }
    );
  }

  // Signed-in citizens write through their own session so Row-Level Security applies.
  // The service-role client is only used for anonymous Demo Evaluator alerts.
  const isDemoAlert = citizenId.startsWith('demo:');
  const supabase = isDemoAlert ? (getSupabaseAdminClient() ?? userClient) : userClient;
  if (!supabase) {
    return NextResponse.json(
      { error: 'Supabase is not configured. Set the public URL and anon key; demo dispatch also requires the service role key.' },
      { status: 503 }
    );
  }

  const radiusKm =
    parsed.value.radiusKm === undefined ? 2 : (parsed.value.radiusKm as number);
  const alertPayload = {
    citizen_id: citizenId,
    citizen_name: parsed.value.citizenName.trim().slice(0, 120),
    emergency_type: parsed.value.emergencyType.trim().slice(0, 80),
    lat: parsed.value.lat,
    lng: parsed.value.lng,
    radius_km: radiusKm,
    status: 'active',
    // Demo alerts are readable by anyone using the demo; never store medical details there.
    medical_profile: isDemoAlert ? {} : getMedicalProfile(parsed.value.medicalProfile),
  };

  try {
    const { data: alert, error: alertError } = await supabase
      .from('alerts')
      .insert(alertPayload)
      .select('*')
      .single();
    if (alertError || !alert) {
      console.error('Unable to create emergency alert:', alertError);
      return NextResponse.json(
        { error: 'The alert could not be saved. Please retry or call 112.' },
        { status: 500 }
      );
    }

    // Pre-filter with a bounding box so the query stays small as the responder table grows;
    // the exact great-circle distance is applied below.
    const box = boundingBox(alert.lat, alert.lng, radiusKm);
    const { data: availableResponders, error: respondersError } = await supabase
      .from('responders')
      .select('id, name, type, lat, lng, phone, is_available')
      .eq('is_available', true)
      .gte('lat', box.minLat)
      .lte('lat', box.maxLat)
      .gte('lng', box.minLng)
      .lte('lng', box.maxLng)
      .limit(500);
    // The alert is already saved. Report a dispatch problem as a warning with the alert,
    // so the client does not retry and create a duplicate alert.
    if (respondersError) {
      console.error('Unable to load available responders:', respondersError);
      return NextResponse.json({
        alert,
        matchedResponders: [],
        totalNotified: 0,
        radiusKm,
        dispatches: [],
        warning: 'Responders could not be loaded. Call 112 if help is urgent.',
      });
    }

    const matchedResponders = (availableResponders || [])
      // Demo alerts reach only demo units; real alerts never reach demo units.
      .filter((responder) => isDemoResponderId(responder.id) === isDemoAlert)
      .map((responder) => ({
        ...responder,
        distance_km: haversineKm(
          { lat: alert.lat, lng: alert.lng },
          { lat: responder.lat, lng: responder.lng }
        ),
      }))
      .filter((responder) => responder.distance_km <= radiusKm)
      .sort((left, right) => left.distance_km - right.distance_km);

    let dispatches: unknown[] = [];
    if (matchedResponders.length > 0) {
      const { data: createdDispatches, error: dispatchError } = await supabase
        .from('alert_dispatches')
        .insert(
          matchedResponders.map((responder) => ({
            alert_id: alert.id,
            responder_id: responder.id,
            distance_km: responder.distance_km,
            status: 'notified',
          }))
        )
        .select('*');
      if (dispatchError) {
        console.error('Unable to create alert dispatches:', dispatchError);
        return NextResponse.json({
          alert,
          matchedResponders,
          totalNotified: 0,
          radiusKm,
          dispatches: [],
          warning: 'Nearby responders could not be notified. Call 112 if help is urgent.',
        });
      }
      dispatches = createdDispatches || [];
    }

    await notifyHotspotBroadcaster(
      `PULSEGUARD SOS: ${alertPayload.emergency_type.toUpperCase()}`,
      `${alertPayload.citizen_name} - ${matchedResponders.length} responders notified`
    );

    return NextResponse.json({
      alert,
      matchedResponders,
      totalNotified: matchedResponders.length,
      radiusKm,
      dispatches,
    });
  } catch (error) {
    console.error('Emergency alert dispatch failed:', error);
    return NextResponse.json(
      { error: 'The emergency alert could not be completed. Please retry or use the emergency call/SMS option.' },
      { status: 500 }
    );
  }
}