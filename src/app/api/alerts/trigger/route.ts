@'
import { NextRequest, NextResponse } from 'next/server';
import {
  enforceRateLimit,
  getBearerToken,
  isJsonObject,
  readJsonBody,
} from '@/lib/api-security';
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

export async function POST(request: NextRequest) {
  const rateLimitResponse = enforceRateLimit(request, 'alerts-trigger', 8);
  if (rateLimitResponse) return rateLimitResponse;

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
    citizenId = demoMode ? `demo:${crypto.randomUUID()}` : data.user.id;
  } else if (demoMode) {
    citizenId = `demo:${crypto.randomUUID()}`;
  } else {
    return NextResponse.json(
      { error: 'Sign in or enable Demo Evaluator Mode before sending an alert.' },
      { status: 401 }
    );
  }

  const supabase = getSupabaseAdminClient() ?? userClient;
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
    medical_profile: getMedicalProfile(parsed.value.medicalProfile),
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
        { error: alertError?.message || 'Supabase did not return the saved alert.' },
        { status: 500 }
      );
    }

    const { data: availableResponders, error: respondersError } = await supabase
      .from('responders')
      .select('id, name, type, lat, lng, phone, is_available')
      .eq('is_available', true);
    if (respondersError) {
      console.error('Unable to load available responders:', respondersError);
      return NextResponse.json(
        { error: `Alert ${alert.id} was created, but responders could not be loaded.` },
        { status: 500 }
      );
    }

    const matchedResponders = (availableResponders || [])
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
        return NextResponse.json(
          { error: `Alert ${alert.id} was created, but responder notifications could not be saved.` },
          { status: 500 }
        );
      }
      dispatches = createdDispatches || [];
    }

    // Trigger local hotspot IP notification service
    await fetch('http://127.0.0.1:4000/trigger', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'PULSEGUARD SOS: ' + alertPayload.emergency_type.toUpperCase(),
        message: alertPayload.citizen_name + ' - ' + matchedResponders.length + ' responders notified',
      }),
    }).catch(() => {});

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
'@ | Set-Content -Path "src\app\api\alerts\trigger\route.ts" -Encoding UTF8