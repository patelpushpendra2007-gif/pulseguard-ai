import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { normalizeSupabaseUrl } from '@/lib/supabase/url';

let browserClient: SupabaseClient | null = null;

// Only the project configured in the environment is used. A hardcoded fallback would
// silently send users' sign-ins and emergency data to someone else's Supabase project.
function configuredSupabaseUrl(): string | undefined {
  const value = process.env.NEXT_PUBLIC_SUPABASE_URL;
  return value ? normalizeSupabaseUrl(value) : undefined;
}

function isValidHttpUrl(value: string | undefined): value is string {
  if (!value) return false;
  try {
    const parsed = new URL(value);
    return (
      (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
      !/your-|placeholder|example/i.test(value)
    );
  } catch {
    return false;
  }
}

function isValidAnonKey(value: string | undefined): value is string {
  return Boolean(value && value.trim().length > 10 && !/your-|placeholder|example/i.test(value));
}

export function isSupabaseClientConfigured(): boolean {
  return (
    isValidHttpUrl(configuredSupabaseUrl()) &&
    isValidAnonKey(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
  );
}

export function getSupabaseBrowserClient(): SupabaseClient | null {
  if (typeof window === 'undefined') return null;
  if (browserClient) return browserClient;

  const configuredUrl = configuredSupabaseUrl();
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!isValidHttpUrl(configuredUrl) || !isValidAnonKey(anonKey)) {
    return null;
  }

  browserClient = createClient(configuredUrl, anonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
    realtime: {
      params: {
        eventsPerSecond: 10,
      },
    },
  });

  return browserClient;
}
