import { NextRequest, NextResponse } from 'next/server';
import { enforceRateLimit, getBearerToken, isJsonObject, readJsonBody } from '@/lib/api-security';
import { getSupabaseAdminClient, getSupabaseServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

const DEMO_RESPONDERS = [
  { id: 'd3d30000-0000-4000-8000-000000000101', name: 'Demo City Hospital', type: 'hospital', distanceKm: 0.45, bearing: 0 },
  { id: 'd3d30000-0000-4000-8000-000000000102', name: 'Demo Police PCR Unit', type: 'police', distanceKm: 0.85, bearing: 90 },
  { id: 'd3d30000-0000-4000-8000-000000000103', name: 'Demo Ambulance 108', type: 'ambulance', distanceKm: 1.3, bearing: 180 },
  { id: 'd3d30000-0000-4000-8000-000000000104', name: 'Demo On-Call Doctor', type: 'doctor', distanceKm: 1.75, bearing: 270 },
] as const;

function isCoordinate(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

function isLocation(value: unknown): value is { lat: number; lng: number } {
  return (
    isJsonObject(value) &&
    isCoordinate(value.lat, -90, 90) &&
    isCoordinate(value.lng, -180, 180)
  );
}

function offsetCoordinates(lat: number, lng: number, distanceKm: number, bearing: number) {
  const bearingRadians = (bearing * Math.PI) / 180;
  const latitude = lat + (distanceKm * Math.cos(bearingRadians)) / 111.32;
  const longitudeScale = 111.32 * Math.max(Math.abs(Math.cos((lat * Math.PI) / 180)), 0.01);
  const longitude = lng + (distanceKm * Math.sin(bearingRadians)) / longitudeScale;
  return { lat: latitude, lng: longitude };
}

export async function POST(request: NextRequest) {
  const rateLimitResponse = enforceRateLimit(request, 'responders-seed-nearby', 4);
  if (rateLimitResponse) return rateLimitResponse;

  const parsed = await readJsonBody(request, 1_024);
  if (parsed.error) return parsed.error;
  const location = parsed.value;
  if (!isLocation(location)) {
    return NextResponse.json({ error: 'Provide valid latitude and longitude coordinates.' }, { status: 400 });
  }

  const accessToken = getBearerToken(request);
  const demoMode = request.cookies.get('pulseguard_demo_evaluator')?.value === '1';
  if (!demoMode && !accessToken) {
    return NextResponse.json(
      { error: 'Sign in or enable Demo Evaluator Mode to seed test responders.' },
      { status: 401 }
    );
  }
  if (accessToken) {
    const userClient = getSupabaseServerClient(accessToken);
    if (!userClient) {
      return NextResponse.json({ error: 'Supabase is not configured on the server.' }, { status: 503 });
    }
    const { data, error } = await userClient.auth.getUser(accessToken);
    if (error || !data.user) {
      return NextResponse.json({ error: 'Your sign-in session is invalid or expired.' }, { status: 401 });
    }
  }

  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return NextResponse.json(
      { error: 'Set SUPABASE_SERVICE_ROLE_KEY on the server to seed responder units.' },
      { status: 503 }
    );
  }

  const units = DEMO_RESPONDERS.map((unit) => {
    const coordinates = offsetCoordinates(
      location.lat,
      location.lng,
      unit.distanceKm,
      unit.bearing
    );
    return {
      id: unit.id,
      name: unit.name,
      type: unit.type,
      lat: coordinates.lat,
      lng: coordinates.lng,
      phone: null,
      is_available: true,
      updated_at: new Date().toISOString(),
    };
  });

  const { data, error } = await supabase
    .from('responders')
    .upsert(units, { onConflict: 'id' })
    .select('id, name, type, lat, lng, phone, is_available');
  if (error) {
    console.error('Unable to seed nearby demo responders:', error);
    return NextResponse.json({ error: 'Could not save nearby test responders.' }, { status: 500 });
  }

  return NextResponse.json({ responders: data, totalSeeded: data.length });
}
