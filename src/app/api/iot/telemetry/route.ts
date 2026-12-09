import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { NextRequest, NextResponse } from 'next/server';
import ngeohash from 'ngeohash';
import { enforceRateLimit, isJsonObject, readJsonBody } from '@/lib/api-security';
import { getSupabaseAdminClient, getSupabaseServerClient } from '@/lib/supabase/server';
import { evaluateCrashPhysics } from '@/lib/sensors/biometricFusion';
import type { HardwareNodeType, TriggerType } from '@/types/pulseguard';

export const dynamic = 'force-dynamic';

interface IotTelemetryPayload {
  device_uid: string;
  node_type?: HardwareNodeType;
  lat: number;
  lng: number;
  g_peak?: number;
  can_delta_v?: number;
  rollover_deg?: number;
  omega_deg_s?: number;
  dtc_code?: string;
  battery_pct?: number;
  hr_bpm?: number;
  spo2_pct?: number;
  manual_sos?: boolean;
  aed_status?: 'READY' | 'UNLOCKED' | 'IN_USE' | 'SERVICE_REQUIRED' | 'N/A';
}

const ALLOWED_TELEMETRY_FIELDS = new Set([
  'device_uid',
  'node_type',
  'lat',
  'lng',
  'g_peak',
  'can_delta_v',
  'rollover_deg',
  'omega_deg_s',
  'dtc_code',
  'battery_pct',
  'hr_bpm',
  'spo2_pct',
  'manual_sos',
  'aed_status',
]);
const NODE_TYPES = new Set<HardwareNodeType>(['OBD_II_LITE', 'OBD_II_PRO', 'PULSEBOX_AED']);
const AED_STATUSES = new Set<IotTelemetryPayload['aed_status']>([
  'READY',
  'UNLOCKED',
  'IN_USE',
  'SERVICE_REQUIRED',
  'N/A',
]);

function isOptionalNumberInRange(
  value: unknown,
  min: number,
  max: number,
  integer = false
): boolean {
  return (
    value === undefined ||
    (typeof value === 'number' &&
      Number.isFinite(value) &&
      value >= min &&
      value <= max &&
      (!integer || Number.isInteger(value)))
  );
}

function isIotTelemetryPayload(value: unknown): value is IotTelemetryPayload {
  if (!isJsonObject(value)) return false;
  return (
    typeof value.device_uid === 'string' &&
    value.device_uid.length >= 1 &&
    value.device_uid.length <= 128 &&
    /^[A-Za-z0-9._:-]+$/.test(value.device_uid) &&
    typeof value.lat === 'number' &&
    Number.isFinite(value.lat) &&
    value.lat >= -90 &&
    value.lat <= 90 &&
    typeof value.lng === 'number' &&
    Number.isFinite(value.lng) &&
    value.lng >= -180 &&
    value.lng <= 180 &&
    isOptionalNumberInRange(value.g_peak, 0, 100) &&
    isOptionalNumberInRange(value.can_delta_v, 0, 500) &&
    isOptionalNumberInRange(value.rollover_deg, 0, 360) &&
    isOptionalNumberInRange(value.omega_deg_s, 0, 10_000) &&
    isOptionalNumberInRange(value.battery_pct, 0, 100, true) &&
    isOptionalNumberInRange(value.hr_bpm, 0, 260, true) &&
    isOptionalNumberInRange(value.spo2_pct, 0, 100, true) &&
    (value.node_type === undefined ||
      (typeof value.node_type === 'string' && NODE_TYPES.has(value.node_type as HardwareNodeType))) &&
    (value.aed_status === undefined ||
      (typeof value.aed_status === 'string' &&
        AED_STATUSES.has(value.aed_status as IotTelemetryPayload['aed_status']))) &&
    (value.manual_sos === undefined || typeof value.manual_sos === 'boolean') &&
    (value.dtc_code === undefined ||
      (typeof value.dtc_code === 'string' && value.dtc_code.length <= 32)) &&
    Object.keys(value).every((key) => ALLOWED_TELEMETRY_FIELDS.has(key))
  );
}

function constantTimeSecretValid(provided: string, expected: string): boolean {
  if (provided.length > 4_096 || expected.length > 4_096) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function buildServer64ByteSmsFrame(params: {
  lat: number;
  lng: number;
  deviceUid: string;
  hrBpm: number;
  spo2Pct: number;
  triggerCode: number;
  medicalProfileSummary: string;
  secretKeySeed: string;
}): { smsFrame64BBase64: string; encryptedPayloadBase64: string; payloadSha256Hex: string } {
  const telemetry = Buffer.alloc(36);
  telemetry.writeFloatBE(params.lat, 0);
  telemetry.writeFloatBE(params.lng, 4);
  telemetry.writeUInt32BE(Math.floor(Date.now() / 1000) >>> 0, 8);
  const medicalHash8 = crypto
    .createHash('sha256')
    .update(params.medicalProfileSummary)
    .digest()
    .subarray(0, 8);
  medicalHash8.copy(telemetry, 12);
  telemetry.writeUInt8(Math.max(0, Math.min(255, Math.round(params.hrBpm))), 20);
  telemetry.writeUInt8(Math.max(0, Math.min(100, Math.round(params.spo2Pct))), 21);
  telemetry.writeUInt8(0, 22);
  telemetry.writeUInt8(params.triggerCode & 0x0f, 23);
  const deviceHash12 = crypto
    .createHash('sha256')
    .update(params.deviceUid)
    .digest()
    .subarray(0, 12);
  deviceHash12.copy(telemetry, 24);

  const key = crypto.createHash('sha256').update(params.secretKeySeed).digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from('PG-SMS64-V1'));
  const ct = Buffer.concat([cipher.update(telemetry), cipher.final()]);
  const tag = cipher.getAuthTag();
  const frame64 = Buffer.concat([iv, ct, tag]);
  const smsFrame64BBase64 = frame64.toString('base64');
  const payloadSha256Hex = crypto.createHash('sha256').update(frame64).digest('hex');

  return {
    smsFrame64BBase64,
    encryptedPayloadBase64: smsFrame64BBase64,
    payloadSha256Hex,
  };
}

export async function POST(req: NextRequest) {
  const rateLimitResponse = enforceRateLimit(req, 'iot-telemetry', 120);
  if (rateLimitResponse) return rateLimitResponse;

  const expectedSecret = process.env.IOT_WEBHOOK_SECRET;
  if (!expectedSecret || expectedSecret.trim().length < 8) {
    return NextResponse.json(
      { error: 'IOT_WEBHOOK_SECRET is not configured on the server.' },
      { status: 503 }
    );
  }

  const headerSecret =
    req.headers.get('x-iot-secret') ||
    req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ||
    '';

  if (!headerSecret || !constantTimeSecretValid(headerSecret, expectedSecret)) {
    return NextResponse.json({ error: 'Unauthorized hardware telemetry signature.' }, { status: 401 });
  }

  const parsedBody = await readJsonBody(req, 16_384);
  if (parsedBody.error) return parsedBody.error;
  if (!isIotTelemetryPayload(parsedBody.value)) {
    return NextResponse.json(
      { error: 'Telemetry fields or values are invalid.' },
      { status: 400 }
    );
  }
  const body = parsedBody.value;

  const userJwt = req.headers.get('x-supabase-auth') || undefined;
  if (userJwt && userJwt.length > 4_096) {
    return NextResponse.json({ error: 'Invalid authentication token.' }, { status: 401 });
  }
  let supabase: SupabaseClient | null;
  if (userJwt) {
    const userClient = getSupabaseServerClient(userJwt);
    if (!userClient) {
      return NextResponse.json({ error: 'Supabase is not configured on the server.' }, { status: 503 });
    }
    const { data: userData, error: authError } = await userClient.auth.getUser(userJwt);
    if (authError || !userData.user) {
      return NextResponse.json({ error: 'Invalid or expired authentication session.' }, { status: 401 });
    }
    const { data: profile, error: profileError } = await userClient
      .from('profiles')
      .select('role')
      .eq('id', userData.user.id)
      .maybeSingle();
    if (profileError || profile?.role !== 'admin') {
      return NextResponse.json({ error: 'Administrator access is required.' }, { status: 403 });
    }
    supabase = userClient;
  } else {
    supabase = getSupabaseAdminClient();
  }
  if (!supabase) {
    return NextResponse.json(
      { error: 'Supabase URL/key not configured on server.' },
      { status: 503 }
    );
  }

  const geohash = ngeohash.encode(body.lat, body.lng, 7);
  const nowIso = new Date().toISOString();

  const gPeak = Number(body.g_peak ?? 0);
  const canDeltaV = Number(body.can_delta_v ?? 0);
  const rolloverDeg = Number(body.rollover_deg ?? 0);
  const omegaDegS = Number(body.omega_deg_s ?? 0);

  const crashEval = evaluateCrashPhysics({
    gPeak,
    canDeltaVKmh: canDeltaV,
    tiltDeg: rolloverDeg,
    omegaDegSec: omegaDegS,
  });

  const isHardwareSos = Boolean(body.manual_sos) || crashEval.crashTriggered;
  const nodeStatus = isHardwareSos ? 'ALERT' : 'ONLINE';

  const { data: existingNode, error: lookupError } = await supabase
    .from('hardware_nodes')
    .select('id, owner_id, label, node_type')
    .eq('device_uid', body.device_uid)
    .maybeSingle();

  if (lookupError) {
    return NextResponse.json(
      { error: 'Hardware node lookup failed.' },
      { status: 500 }
    );
  }

  if (!existingNode) {
    return NextResponse.json(
      {
        error: `Device UID "${body.device_uid}" is not registered in hardware_nodes. Register the node first in Portal D.`,
      },
      { status: 404 }
    );
  }

  const { error: updateErr } = await supabase
    .from('hardware_nodes')
    .update({
      lat: body.lat,
      lng: body.lng,
      geohash,
      status: nodeStatus,
      aed_status: body.aed_status ?? undefined,
      battery_pct: body.battery_pct ?? undefined,
      last_ping_at: nowIso,
      last_telemetry: {
        g_peak: body.g_peak ?? null,
        can_delta_v: body.can_delta_v ?? null,
        rollover_deg: body.rollover_deg ?? null,
        omega_deg_s: body.omega_deg_s ?? null,
        dtc_code: body.dtc_code ?? null,
        manual_sos: Boolean(body.manual_sos),
        received_at: nowIso,
      },
    })
    .eq('id', existingNode.id);

  if (updateErr) {
    return NextResponse.json({ error: 'Hardware telemetry update failed.' }, { status: 500 });
  }

  let createdIncidentId: string | null = null;
  if (isHardwareSos) {
    const triggerType: TriggerType = body.manual_sos
      ? 'PULSEBOX_HARDWARE_SOS'
      : crashEval.triggerType ?? 'AUTOMOTIVE_CRASH_OBD';

    const { data: ownerProfile } = await supabase
      .from('profiles')
      .select('full_name, blood_group, allergies, emergency_contact_email, emergency_contact_phone')
      .eq('id', existingNode.owner_id)
      .maybeSingle();

    const triggerCode = triggerType === 'PULSEBOX_HARDWARE_SOS' ? 6 : 4;
    const cryptoPacket = buildServer64ByteSmsFrame({
      lat: body.lat,
      lng: body.lng,
      deviceUid: body.device_uid,
      hrBpm: body.hr_bpm ?? 0,
      spo2Pct: body.spo2_pct ?? 0,
      triggerCode,
      medicalProfileSummary: `${existingNode.owner_id}|${ownerProfile?.blood_group ?? 'UNREPORTED'}|${ownerProfile?.allergies ?? 'UNREPORTED'}`,
      secretKeySeed: `${expectedSecret}:${body.device_uid}:${nowIso}`,
    });

    const { data: incidentRow, error: incErr } = await supabase
      .from('incidents')
      .insert({
        victim_id: existingNode.owner_id,
        hardware_node_id: existingNode.id,
        victim_name: ownerProfile?.full_name || existingNode.label,
        victim_blood_group: ownerProfile?.blood_group ?? null,
        victim_allergies: ownerProfile?.allergies ?? null,
        emergency_contact_email: ownerProfile?.emergency_contact_email ?? null,
        emergency_contact_phone: ownerProfile?.emergency_contact_phone ?? null,
        trigger_type: triggerType,
        status: 'ACTIVE',
        lat: body.lat,
        lng: body.lng,
        geohash,
        hr_bpm: body.hr_bpm ?? null,
        spo2_pct: body.spo2_pct ?? null,
        crash_g_peak: body.g_peak == null ? null : crashEval.gPeak,
        can_delta_v_kmh: body.can_delta_v == null ? null : crashEval.canDeltaVKmh,
        rollover_deg: body.rollover_deg == null ? null : crashEval.tiltDeg,
        omega_deg_s: body.omega_deg_s == null ? null : crashEval.omegaDegSec,
        dtc_code: body.dtc_code ?? null,
        encrypted_payload_b64: cryptoPacket.encryptedPayloadBase64,
        sms_frame_64b_b64: cryptoPacket.smsFrame64BBase64,
        payload_sha256: cryptoPacket.payloadSha256Hex,
        offline_queued: false,
        // The packet key seed includes nowIso; store it so the key can be re-derived.
        created_at: nowIso,
      })
      .select('id')
      .single();

    if (incErr) {
      return NextResponse.json({ error: 'Emergency incident creation failed.' }, { status: 500 });
    }
    createdIncidentId = incidentRow.id;
  }

  return NextResponse.json({
    ok: true,
    device_uid: body.device_uid,
    geohash,
    node_status: nodeStatus,
    sos_triggered: isHardwareSos,
    incident_id: createdIncidentId,
    crash_assessment: crashEval,
  });
}
