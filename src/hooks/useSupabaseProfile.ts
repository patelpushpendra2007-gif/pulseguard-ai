'use client';

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Session } from '@supabase/supabase-js';
import { useRouter } from 'next/navigation';
import { getSupabaseBrowserClient, isSupabaseClientConfigured } from '@/lib/supabase/client';
import { PROFILE_COLUMNS } from '@/lib/supabase/profileColumns';
import {
  isDemoEvaluatorEnabled,
  subscribeDemoEvaluatorMode,
} from '@/lib/demo/evaluatorMode';
import type { Profile, UserRole } from '@/types/pulseguard';

export interface SupabaseProfileState {
  configured: boolean;
  loading: boolean;
  session: Session | null;
  profile: Profile | null;
  error: string | null;
  refreshProfile: () => Promise<void>;
}

export function useSupabaseProfile(): SupabaseProfileState {
  const [configured] = useState(() => isSupabaseClientConfigured());
  const [loading, setLoading] = useState(true);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Only the latest fetch may write state, so a slow response can't overwrite a newer one
  // (e.g. a SIGNED_OUT null).
  const fetchSeqRef = useRef(0);

  const fetchProfile = useCallback(async (activeSession: Session | null) => {
    const requestId = ++fetchSeqRef.current;
    const supabase = getSupabaseBrowserClient();
    if (!supabase || !activeSession?.user) {
      setProfile(null);
      setError(null);
      setLoading(false);
      return;
    }

    // safeword_hash is not selectable from the table; only its owner can read it, via RPC.
    const [{ data, error: queryErr }, { data: safewordHash, error: safewordErr }] = await Promise.all([
      supabase
        .from('profiles')
        .select(PROFILE_COLUMNS)
        .eq('id', activeSession.user.id)
        .maybeSingle(),
      supabase.rpc('get_my_safeword_hash'),
    ]);

    if (requestId !== fetchSeqRef.current) return;

    if (queryErr) {
      setError(queryErr.message);
      setProfile(null);
    } else if (data) {
      setError(null);
      if (safewordErr) console.warn('Could not load the saved safeword:', safewordErr.message);
      const next = {
        ...(data as unknown as Omit<Profile, 'safeword_hash'>),
        safeword_hash: typeof safewordHash === 'string' ? safewordHash : null,
      } as Profile;
      // Keep the same object when nothing changed; portals key effects on `profile`.
      setProfile((previous) =>
        previous && JSON.stringify(previous) === JSON.stringify(next) ? previous : next
      );
    } else {
      setProfile(null);
      setError('Your profile was not provisioned. Contact your PulseGuard administrator.');
    }
    setLoading(false);
  }, []);

  const refreshProfile = useCallback(async () => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    setLoading(true);
    const { data } = await supabase.auth.getSession();
    setSession(data.session);
    await fetchProfile(data.session);
  }, [fetchProfile]);

  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    let mounted = true;
    if (!configured || !supabase) {
      Promise.resolve().then(() => {
        if (mounted) setLoading(false);
      });
      return () => {
        mounted = false;
      };
    }

    supabase.auth.getSession().then(({ data }) => {
      if (!mounted) return;
      setSession(data.session);
      fetchProfile(data.session);
    });

    const { data: authSub } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (!mounted) return;
      setSession(nextSession);
      // Token refreshes (hourly) don't change the user, so the profile stays as is.
      if (event === 'TOKEN_REFRESHED') return;
      fetchProfile(nextSession);
    });

    return () => {
      mounted = false;
      authSub.subscription.unsubscribe();
    };
  }, [configured, fetchProfile]);

  return {
    configured,
    loading,
    session,
    profile,
    error,
    refreshProfile,
  };
}

const ROLE_DEFAULT_ROUTE: Record<UserRole, string> = {
  citizen: '/portal/citizen',
  responder: '/portal/responder',
  dispatcher: '/portal/command',
  admin: '/portal/governance',
};

const ALL_EVALUATOR_ROLES: readonly UserRole[] = [
  'citizen',
  'responder',
  'dispatcher',
  'admin',
];

const EVALUATOR_RESPONDER_PROFILE_ID = 'd3d30000-0000-4000-8000-0000000000b1';
const EVALUATOR_DEFAULT_PROFILE_ID = 'd3d30000-0000-4000-8000-0000000000a1';

/** True for the synthetic profile that Demo Evaluator access substitutes for a real one. */
export function isEvaluatorProfileId(id: string): boolean {
  return id === EVALUATOR_RESPONDER_PROFILE_ID || id === EVALUATOR_DEFAULT_PROFILE_ID;
}

function buildEvaluatorProfile(role: UserRole): Profile {
  const nowIso = new Date().toISOString();
  return {
    id: role === 'responder' ? EVALUATOR_RESPONDER_PROFILE_ID : EVALUATOR_DEFAULT_PROFILE_ID,
    role,
    full_name: `Evaluator Demo (${role.toUpperCase()})`,
    blood_group: 'O+',
    allergies: 'None',
    medical_conditions: 'None',
    emergency_contact_name: 'CUJ / 112 Demo Contact',
    emergency_contact_email: null,
    emergency_contact_phone: '+911120000000',
    dpdp_consent_granted: true,
    dpdp_consent_at: nowIso,
    is_available: true,
    responder_tier: 'TIER_A_NMC',
    nmc_registration_id: 'DEMO-NMC-2026',
    bls_certification_id: 'DEMO-BLS-2026',
    specialty: 'Demo preview only',
    baseline_hr_bpm: null,
    baseline_rmssd_ms: null,
    current_lat: 32.6228,
    current_lng: 75.0124,
    current_geohash: 'tdr1v9r',
    last_location_at: nowIso,
    ecdh_public_key_jwk: null,
    created_at: nowIso,
    updated_at: nowIso,
  } as unknown as Profile;
}

export function usePortalAccess(
  allowedRole: UserRole | readonly UserRole[],
  options: { redirectOnDenied?: boolean } = {}
) {
  const router = useRouter();
  const state = useSupabaseProfile();
  const allowedRoles = Array.isArray(allowedRole) ? allowedRole : [allowedRole];
  const allowedRoleKey = allowedRoles.join(',');
  const demoEvaluatorMode = useSyncExternalStore(
    subscribeDemoEvaluatorMode,
    isDemoEvaluatorEnabled,
    () => false
  );
  const roleAuthorized = Boolean(state.profile && allowedRoles.includes(state.profile.role));
  const evaluatorCapablePortal = allowedRoles.some((role) =>
    ALL_EVALUATOR_ROLES.includes(role)
  );
  const redirectOnDenied = options.redirectOnDenied ?? true;
  const demoEvaluatorAccess = demoEvaluatorMode && evaluatorCapablePortal && !roleAuthorized;
  const authorized = roleAuthorized || demoEvaluatorAccess;
  const evaluatorRole = allowedRoles[0] ?? 'citizen';
  // Keep one evaluator profile object per role. Portals key their data loading,
  // polling and realtime subscriptions on `profile`, so a fresh object on every
  // render would tear those down and restart them in a loop.
  const evaluatorProfile = useMemo(
    () => (demoEvaluatorAccess ? buildEvaluatorProfile(evaluatorRole) : null),
    [demoEvaluatorAccess, evaluatorRole]
  );
  const effectiveProfile = evaluatorProfile ?? state.profile;

  useEffect(() => {
    if (!redirectOnDenied) return;
    if (state.loading) return;
    if (evaluatorCapablePortal && isDemoEvaluatorEnabled()) return;
    if (!state.profile) {
      router.replace('/auth');
    } else if (!allowedRoleKey.split(',').includes(state.profile.role)) {
      router.replace(ROLE_DEFAULT_ROUTE[state.profile.role]);
    }
  }, [
    allowedRoleKey,
    demoEvaluatorMode,
    evaluatorCapablePortal,
    redirectOnDenied,
    router,
    state.loading,
    state.profile,
  ]);

  return {
    ...state,
    profile: effectiveProfile,
    authorized,
    demoEvaluatorAccess,
    demoEvaluatorMode,
  };
}