import { NextRequest, NextResponse } from 'next/server';
import { enforceRateLimit } from '@/lib/api-security';
import { getSupabaseAdminClient, getSupabaseServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

const DB_TIMEOUT_MS = 6_000;

// Reports whether the database really answers (the config check only sees that keys are set).
// vercel.json also calls this daily: Supabase pauses free projects that see no activity for
// about a week, which takes sign-in and SOS dispatch down.
export async function GET(request: NextRequest) {
  const rateLimitResponse = enforceRateLimit(request, 'health-db', 60);
  if (rateLimitResponse) return rateLimitResponse;

  const headers = { 'Cache-Control': 'no-store' };
  const supabase = getSupabaseAdminClient() ?? getSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json({ databaseReachable: false }, { status: 503, headers });
  }

  const { error } = await supabase
    .from('responders')
    .select('id')
    .limit(1)
    .retry(false)
    .abortSignal(AbortSignal.timeout(DB_TIMEOUT_MS));
  if (error) {
    console.error('Database health check failed:', error.message);
    return NextResponse.json({ databaseReachable: false }, { status: 503, headers });
  }
  return NextResponse.json({ databaseReachable: true }, { headers });
}
