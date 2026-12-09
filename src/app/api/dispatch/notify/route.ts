import { NextRequest, NextResponse } from 'next/server';
import { Resend } from 'resend';
import {
  enforceRateLimit,
  getBearerToken,
  isJsonObject,
  isUuid,
  readJsonBody,
} from '@/lib/api-security';
import { getSupabaseAdminClient, getSupabaseServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

// Emergency emails a single account may trigger per hour.
const HOURLY_EMAIL_QUOTA = 3;

function plainHeaderText(raw: string, maxLength: number): string {
  return raw.replace(/[\r\n\t]+/g, ' ').trim().slice(0, maxLength);
}

interface DispatchNotifyBody {
  incidentId?: unknown;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export async function POST(req: NextRequest) {
  const rateLimitResponse = enforceRateLimit(req, 'dispatch-notify-ip', 30);
  if (rateLimitResponse) return rateLimitResponse;

  const accessToken = getBearerToken(req);
  if (!accessToken) {
    return NextResponse.json({ error: 'Authentication is required.' }, { status: 401 });
  }

  const supabase = getSupabaseServerClient(accessToken);
  if (!supabase) {
    return NextResponse.json({ error: 'Supabase is not configured on the server.' }, { status: 503 });
  }

  const { data: userData, error: authError } = await supabase.auth.getUser(accessToken);
  if (authError || !userData.user) {
    return NextResponse.json({ error: 'Invalid or expired authentication session.' }, { status: 401 });
  }
  const userRateLimitResponse = enforceRateLimit(req, 'dispatch-notify', 6, 60_000, userData.user.id);
  if (userRateLimitResponse) return userRateLimitResponse;

  const parsedBody = await readJsonBody(req, 1_024);
  if (parsedBody.error) return parsedBody.error;
  if (
    !isJsonObject(parsedBody.value) ||
    !isUuid(parsedBody.value.incidentId) ||
    Object.keys(parsedBody.value).some((key) => key !== 'incidentId')
  ) {
    return NextResponse.json({ error: 'A valid incidentId is required.' }, { status: 400 });
  }
  const body = parsedBody.value as DispatchNotifyBody;

  const { data: incident, error: incidentError } = await supabase
    .from('incidents')
    .select(
      'id, victim_id, victim_name, emergency_contact_email, trigger_type, lat, lng, geohash, hr_bpm, spo2_pct, hrv_rmssd_ms, payload_sha256, sms_frame_64b_b64'
    )
    .eq('id', body.incidentId)
    .eq('victim_id', userData.user.id)
    .maybeSingle();

  if (incidentError) {
    console.error('Failed to load dispatch incident:', incidentError);
    return NextResponse.json({ error: 'Could not load the dispatch incident.' }, { status: 500 });
  }
  if (!incident) {
    return NextResponse.json({ error: 'Incident not found for the authenticated user.' }, { status: 404 });
  }

  // The recipient comes from the caller's own saved profile, not from the incident row the
  // caller wrote, and each incident is emailed at most once.
  const { data: ownProfile, error: profileError } = await supabase
    .from('profiles')
    .select('emergency_contact_email')
    .eq('id', userData.user.id)
    .maybeSingle();
  if (profileError) {
    console.error('Failed to load the emergency contact:', profileError);
    return NextResponse.json({ error: 'Could not load your emergency contact.' }, { status: 500 });
  }
  const emergencyEmail = ownProfile?.emergency_contact_email?.trim();
  if (!emergencyEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emergencyEmail)) {
    return NextResponse.json({
      configured: true,
      sent: false,
      message: 'No valid emergency contact email is saved in your profile.',
    });
  }

  const apiKey = process.env.RESEND_API_KEY;
  const fromEmail = process.env.RESEND_FROM_EMAIL?.trim();
  const admin = getSupabaseAdminClient();
  if (!apiKey || apiKey.trim().length < 5 || !fromEmail || !admin) {
    return NextResponse.json(
      {
        configured: false,
        sent: false,
        message: 'Configure RESEND_API_KEY, RESEND_FROM_EMAIL and SUPABASE_SERVICE_ROLE_KEY to send alerts.',
      },
      { status: 503 }
    );
  }

  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const { count: recentEmails, error: quotaError } = await admin
    .from('incidents')
    .select('id', { count: 'exact', head: true })
    .eq('victim_id', userData.user.id)
    .eq('email_notified', true)
    .gte('created_at', oneHourAgo);
  if (quotaError) {
    console.error('Failed to check the emergency email quota:', quotaError);
    return NextResponse.json({ error: 'Could not send the emergency email.' }, { status: 500 });
  }
  if ((recentEmails ?? 0) >= HOURLY_EMAIL_QUOTA) {
    return NextResponse.json({
      configured: true,
      sent: false,
      message: 'Your emergency contact was already emailed several times this hour.',
    });
  }

  // Claim the send atomically so concurrent or repeated calls email only once.
  const { data: claimed, error: claimError } = await admin
    .from('incidents')
    .update({ email_notified: true })
    .eq('id', incident.id)
    .eq('victim_id', userData.user.id)
    .eq('email_notified', false)
    .select('id')
    .maybeSingle();
  if (claimError) {
    console.error('Failed to claim the emergency email send:', claimError);
    return NextResponse.json({ error: 'Could not send the emergency email.' }, { status: 500 });
  }
  if (!claimed) {
    return NextResponse.json({
      configured: true,
      sent: false,
      message: 'The emergency contact was already emailed for this incident.',
    });
  }
  const releaseClaim = async () => {
    await admin.from('incidents').update({ email_notified: false }).eq('id', incident.id);
  };

  const subjectName = plainHeaderText(incident.victim_name, 80);
  const victimName = escapeHtml(incident.victim_name.slice(0, 120));
  const triggerType = escapeHtml(incident.trigger_type);
  const incidentId = escapeHtml(incident.id);
  const geohash = escapeHtml(incident.geohash);
  const payloadHash = escapeHtml(incident.payload_sha256);
  const smsFrame = escapeHtml(incident.sms_frame_64b_b64);
  const mapsUrl = `https://www.google.com/maps?q=${incident.lat.toFixed(6)},${incident.lng.toFixed(6)}`;
  const hrStr = incident.hr_bpm != null ? `${incident.hr_bpm} BPM` : 'Not measured';
  const spo2Str = incident.spo2_pct != null ? `${incident.spo2_pct}%` : 'Not measured';
  const hrvStr = incident.hrv_rmssd_ms != null ? `${incident.hrv_rmssd_ms} ms` : 'Not measured';

  try {
    const resend = new Resend(apiKey);
    const { data, error } = await resend.emails.send({
      from: fromEmail,
      to: [emergencyEmail],
      subject: `CODE BLUE EMERGENCY ALERT: ${subjectName} (${incident.trigger_type})`,
      text: [
        'PULSEGUARD AI — CODE BLUE EMERGENCY DISPATCH',
        `Protected Person: ${incident.victim_name}`,
        `Incident ID: ${incident.id}`,
        `Trigger Mechanism: ${incident.trigger_type}`,
        `Live GPS Coordinates: ${incident.lat.toFixed(6)}, ${incident.lng.toFixed(6)} (GeoHash: ${incident.geohash})`,
        `Live Location: ${mapsUrl}`,
        `Vitals: HR ${hrStr} | SpO2 ${spo2Str} | HRV RMSSD ${hrvStr}`,
        `E2EE Payload SHA-256: ${incident.payload_sha256}`,
        `Encrypted Binary Frame (Base64): ${incident.sms_frame_64b_b64}`,
      ].join('\n'),
      html: `
        <div style="background:#05080F;color:#F8FAFC;font-family:Inter,system-ui,sans-serif;padding:24px;border-radius:12px;border:1px solid #EF4444;">
          <h1 style="margin:14px 0 6px;font-size:22px;color:#FFFFFF;">Emergency Alert for ${victimName}</h1>
          <p style="margin:0 0 18px;color:#CBD5E1;font-size:14px;">
            Trigger: <strong style="color:#FCA5A5;">${triggerType}</strong> · Incident ID: <code>${incidentId}</code>
          </p>
          <div style="background:#0F172A;border:1px solid #1E293B;border-radius:10px;padding:16px;margin-bottom:16px;">
            <p style="margin:0 0 6px;font-size:15px;"><strong>GPS:</strong> ${incident.lat.toFixed(6)}, ${incident.lng.toFixed(6)} (GeoHash <code>${geohash}</code>)</p>
            <p style="margin:0 0 12px;font-size:15px;"><strong>Vitals:</strong> HR ${hrStr} · SpO2 ${spo2Str} · HRV RMSSD ${hrvStr}</p>
            <a href="${mapsUrl}">Open live location</a>
          </div>
          <div style="font-family:monospace;font-size:12px;word-break:break-all;">
            <div>E2EE Verification SHA-256: ${payloadHash}</div>
            <div>64-Byte AES-256-GCM Frame: ${smsFrame}</div>
          </div>
        </div>
      `,
    });

    if (error) {
      await releaseClaim();
      return NextResponse.json({ configured: true, sent: false, error: error.message }, { status: 502 });
    }

    return NextResponse.json({ configured: true, sent: true, emailId: data?.id ?? null });
  } catch (err) {
    await releaseClaim();
    return NextResponse.json(
      { configured: true, sent: false, error: err instanceof Error ? err.message : 'Email dispatch failed.' },
      { status: 500 }
    );
  }
}
