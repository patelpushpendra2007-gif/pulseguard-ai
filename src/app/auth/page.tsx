'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ShieldCheck, Lock, UserPlus, LogIn, AlertCircle, CheckCircle2 } from 'lucide-react';
import AppNavbar from '@/components/AppNavbar';
import DemoEvaluatorToggle from '@/components/DemoEvaluatorToggle';
import { useSupabaseProfile } from '@/hooks/useSupabaseProfile';
import { getSupabaseBrowserClient } from '@/lib/supabase/client';
import { setDemoEvaluatorEnabled } from '@/lib/demo/evaluatorMode';
import type { ResponderTier, UserRole } from '@/types/pulseguard';

const ROLE_DEFAULT_ROUTE: Record<UserRole, string> = {
  citizen: '/portal/citizen',
  responder: '/portal/responder',
  dispatcher: '/portal/command',
  admin: '/portal/governance',
};

export default function AuthPage() {
  const router = useRouter();
  const { configured, profile, error: profileError, refreshProfile } = useSupabaseProfile();

  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [role, setRole] = useState<UserRole>('citizen');
  const [responderTier, setResponderTier] = useState<ResponderTier>('TIER_A_NMC');
  const [nmcId, setNmcId] = useState('');
  const [abdmHprId, setAbdmHprId] = useState('');
  const [blsCertId, setBlsCertId] = useState('');
  const [specialty, setSpecialty] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const isEvaluatorRole = role === 'dispatcher' || role === 'admin';
  const responderRoleWarning =
    profile && role === 'responder' && profile.role !== 'responder'
      ? profile.responder_application_status === 'pending'
        ? 'Your responder application is pending administrator verification. You can use the Citizen portal now, or enable Demo Evaluator Mode to preview the responder mesh.'
        : profile.responder_application_status === 'rejected'
          ? 'Your responder application was not approved. Contact your PulseGuard administrator.'
          : 'This account does not have a Responder profile. Apply with Responder selected, or enable Demo Evaluator Mode to enter the responder mesh.'
      : null;

  useEffect(() => {
    if (profile) {
      if (
        role === 'responder' &&
        profile.role !== 'responder' &&
        (mode === 'signin' || mode === 'signup')
      ) {
        return;
      }
      router.replace(ROLE_DEFAULT_ROUTE[profile.role]);
    }
  }, [mode, profile, role, router]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);

    if (mode === 'signup' && isEvaluatorRole) {
      setDemoEvaluatorEnabled(true);
      router.push(ROLE_DEFAULT_ROUTE[role]);
      return;
    }

    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      setErrorMsg(
        'Supabase environment variables (NEXT_PUBLIC_SUPABASE_URL & NEXT_PUBLIC_SUPABASE_ANON_KEY) are not configured.'
      );
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'signin') {
        const { data, error } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
        });
        if (error) throw error;
        if (!data.user) throw new Error('Supabase authentication did not return a user.');
        const { data: savedProfile, error: profileLookupError } = await supabase
          .from('profiles')
          .select('id, role')
          .eq('id', data.user.id)
          .maybeSingle();
        if (profileLookupError) {
          throw new Error(`Signed in, but your profile could not be loaded: ${profileLookupError.message}`);
        }
        if (!savedProfile) {
          throw new Error(
            'Signed in, but your Supabase profile row is missing. Run the PulseGuard schema and Task 1 migration, then try again.'
          );
        }
        if (role === 'responder' && savedProfile.role !== 'responder') {
          setErrorMsg(
            'This account is not yet a verified Responder. If you applied, an administrator still has to approve your credentials. You can use the Citizen portal or the one-click Responder Demo meanwhile.'
          );
          await refreshProfile();
          return;
        }
        await refreshProfile();
        router.replace(ROLE_DEFAULT_ROUTE[savedProfile.role as UserRole]);
      } else {
        // Generate real user public ECDH P-256 key on signup
        let ecdhPublicKeyJwk: JsonWebKey | null = null;
        if (window.crypto?.subtle) {
          const kp = await crypto.subtle.generateKey(
            { name: 'ECDH', namedCurve: 'P-256' },
            true,
            ['deriveBits']
          );
          ecdhPublicKeyJwk = await crypto.subtle.exportKey('jwk', kp.publicKey);
        }

        const { data, error } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: {
            data: {
              full_name: fullName.trim() || email.split('@')[0],
              role,
              responder_tier: role === 'responder' ? responderTier : null,
              nmc_registration_id:
                role === 'responder' && responderTier === 'TIER_A_NMC' ? nmcId.trim() : null,
              abdm_hpr_id:
                role === 'responder' && responderTier === 'TIER_A_NMC' ? abdmHprId.trim() : null,
              bls_certification_id:
                role === 'responder' && responderTier === 'TIER_B_BLS' ? blsCertId.trim() : null,
              specialty: role === 'responder' ? specialty.trim() : null,
            },
          },
        });
        if (error) throw error;

        if (data.session?.user) {
          const { data: updatedProfile, error: profileUpdateError } = await supabase
            .from('profiles')
            .update({ ecdh_public_key_jwk: ecdhPublicKeyJwk })
            .eq('id', data.session.user.id)
            .select('id')
            .maybeSingle();
          if (profileUpdateError || !updatedProfile) {
            throw new Error(
              profileUpdateError?.message ||
                'Your account was created, but the Supabase profile row is missing. Run the required SQL schema and migration.'
            );
          }
          const { data: provisionedProfile, error: profileLookupError } = await supabase
            .from('profiles')
            .select('role')
            .eq('id', data.session.user.id)
            .maybeSingle();
          if (profileLookupError || !provisionedProfile) {
            throw new Error(
                profileLookupError?.message ||
                  'Your account was created, but Supabase did not provision a profile row.'
            );
          }
          if (role === 'responder' && provisionedProfile.role !== 'responder') {
            // Responder access is granted only after an administrator verifies credentials.
            setInfoMsg(
              'Account created. Your responder credentials were submitted for administrator verification — you will get responder access once approved. Meanwhile you can use the Citizen portal.'
            );
            await refreshProfile();
            return;
          }
          if (provisionedProfile.role !== role) {
            throw new Error(
                'Your account exists, but its selected role was not provisioned. Run the latest PulseGuard SQL migration, then contact an administrator if this continues.'
            );
          }
          await refreshProfile();
        } else {
          setInfoMsg(
            'Account created. Check your email inbox to confirm your address before signing in (or disable email confirmation in Supabase Auth settings for rapid testing).'
          );
        }
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#05080F] text-slate-100">
      <AppNavbar profile={profile} />

      <main className="mx-auto max-w-xl px-4 py-12 sm:px-6">
        <div className="rounded-2xl border border-slate-800 bg-[#0B1120] p-6 sm:p-8">
          <div className="flex items-center gap-2 font-mono text-xs text-cyan-400">
            <Lock className="h-4 w-4" />
            SUPABASE AUTH · ROW-LEVEL SECURITY · MULTI-ROLE
          </div>
          <h1 className="mt-2 text-2xl font-bold text-white">
            {mode === 'signin' ? 'Sign In to PulseGuard AI' : 'Create Authenticated Mesh Identity'}
          </h1>
          <p className="mt-1 text-xs text-slate-400">
          Citizen and Responder accounts are stored in Supabase profiles. Dispatcher and Admin
          roles remain administrator-provisioned; Demo Evaluator Mode uses a separate demo identity.
          </p>

          <section className="mt-5 rounded-xl border border-amber-500/30 bg-amber-950/15 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-amber-100">Demo Evaluator Mode</h2>
                <p className="mt-1 max-w-md text-[11px] leading-4 text-slate-400">
                  Opens synthetic demo identities for the portals without changing Supabase roles.
                  Enable it on both devices to test the live responder mesh without signing in.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <DemoEvaluatorToggle onEnabled={() => router.push('/portal/responder')} />
                <button
                  type="button"
                  onClick={() => {
                    setDemoEvaluatorEnabled(true);
                    router.push('/portal/responder');
                  }}
                  className="rounded-lg border border-emerald-500/40 bg-emerald-950/30 px-3 py-2 text-xs font-semibold text-emerald-200 hover:bg-emerald-900/40"
                >
                  Open Responder Demo
                </button>
              </div>
            </div>
          </section>

          {!configured && (
            <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-amber-500/40 bg-amber-950/40 p-3.5 text-xs text-amber-200">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              <div>
                Configure <code className="font-mono">NEXT_PUBLIC_SUPABASE_URL</code> and{' '}
                <code className="font-mono">NEXT_PUBLIC_SUPABASE_ANON_KEY</code> and execute{' '}
                <code className="font-mono">supabase/schema.sql</code> to enable live authentication.
              </div>
            </div>
          )}

          {profileError && (
            <div className="mt-4 flex items-start gap-2 rounded-xl border border-red-500/40 bg-red-950/30 p-3 text-xs text-red-200">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
              <span>{profileError}</span>
            </div>
          )}

          <div className="mt-5 grid grid-cols-2 gap-2 rounded-xl border border-slate-800 bg-slate-950 p-1">
            <button
              type="button"
              onClick={() => setMode('signin')}
              className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition ${
                mode === 'signin'
                  ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/40'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <LogIn className="h-3.5 w-3.5" />
              Sign In
            </button>
            <button
              type="button"
              onClick={() => setMode('signup')}
              className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition ${
                mode === 'signup'
                  ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/40'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <UserPlus className="h-3.5 w-3.5" />
              Register Identity
            </button>
          </div>

          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            {mode === 'signin' && (
              <div>
                <label className="block text-xs font-medium text-slate-300">Sign in to portal</label>
                <select
                  value={role}
                  onChange={(e) => setRole(e.target.value as UserRole)}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-cyan-500 focus:outline-none"
                >
                  <option value="citizen">Citizen Portal A</option>
                  <option value="responder">Responder Portal B</option>
                </select>
              </div>
            )}
            {mode === 'signup' && (
              <>
                {!isEvaluatorRole && (
                  <div>
                    <label className="block text-xs font-medium text-slate-300">Full Legal Name</label>
                    <input
                      type="text"
                      required
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="Full name"
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
                    />
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium text-slate-300">
                    {mode === 'signup' ? 'Operational Role' : 'Open as'}
                  </label>
                  <select
                    value={role}
                    onChange={(e) => setRole(e.target.value as UserRole)}
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-cyan-500 focus:outline-none"
                  >
                    <option value="citizen">Citizen / Safety Sentinel (Portal A)</option>
                    <option value="responder">Doctor / Nurse / BLS Responder (Portal B)</option>
                    <option value="dispatcher">Police 112 Dispatcher (Demo Access)</option>
                    <option value="admin">IoT &amp; DPDP Administrator (Demo Access)</option>
                  </select>
                  <p className="mt-1 text-[11px] text-slate-400">
                    {isEvaluatorRole
                      ? 'This selection only opens a local preview; no dispatcher/admin role is created or granted.'
                      : role === 'responder'
                        ? 'Responder details are self-reported and stored in the responder profile. Do not enter credentials you are not authorized to use.'
                      : 'Production dispatcher and administrator roles remain administrator-provisioned.'}
                  </p>
                </div>

                {role === 'responder' && (
                  <div className="space-y-3 rounded-xl border border-emerald-500/30 bg-emerald-950/20 p-4">
                    <div className="flex items-center gap-2 text-xs font-semibold text-emerald-300">
                      <ShieldCheck className="h-4 w-4" />
                      Responder Clinical Credential Tier
                    </div>
                    <select
                      value={responderTier}
                      onChange={(e) => setResponderTier(e.target.value as ResponderTier)}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-emerald-500 focus:outline-none"
                    >
                      <option value="TIER_A_NMC">
                        Tier A — NMC/NMR Doctor, Nurse, or CRMI (ID is self-reported)
                      </option>
                      <option value="TIER_B_BLS">
                        Tier B — AHA / Red Cross BLS/CPR (ID is self-reported)
                      </option>
                    </select>

                    {responderTier === 'TIER_A_NMC' ? (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                          <label className="block text-[11px] text-slate-300">
                            NMC / NMR Registration ID
                          </label>
                          <input
                            type="text"
                            required
                            value={nmcId}
                            onChange={(e) => setNmcId(e.target.value)}
                            placeholder="NMC/NMR registration ID"
                            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white focus:border-emerald-500 focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] text-slate-300">
                            ABDM HPR ID (Optional)
                          </label>
                          <input
                            type="text"
                            value={abdmHprId}
                            onChange={(e) => setAbdmHprId(e.target.value)}
                            placeholder="ABDM HPR ID"
                            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white focus:border-emerald-500 focus:outline-none"
                          />
                        </div>
                      </div>
                    ) : (
                      <div>
                        <label className="block text-[11px] text-slate-300">
                          AHA / Red Cross BLS Certification ID
                        </label>
                        <input
                          type="text"
                          required
                          value={blsCertId}
                          onChange={(e) => setBlsCertId(e.target.value)}
                          placeholder="BLS certification ID"
                          className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white focus:border-emerald-500 focus:outline-none"
                        />
                      </div>
                    )}

                    <div>
                      <label className="block text-[11px] text-slate-300">Clinical Specialty</label>
                      <input
                        type="text"
                        value={specialty}
                        onChange={(e) => setSpecialty(e.target.value)}
                        placeholder="Clinical specialty"
                        className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white focus:border-emerald-500 focus:outline-none"
                      />
                    </div>
                  </div>
                )}

                {isEvaluatorRole && (
                  <div className="rounded-xl border border-amber-500/30 bg-amber-950/20 p-3 text-xs text-amber-100">
                    Preview only. PostgreSQL role CHECK constraints, role-provisioning triggers, and
                    RLS policies remain unchanged.
                  </div>
                )}
              </>
            )}

            {(mode === 'signin' || !isEvaluatorRole) && (
              <div>
                <label className="block text-xs font-medium text-slate-300">Email Address</label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@organization.org"
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
                />
              </div>
            )}

            {(mode === 'signin' || !isEvaluatorRole) && (
              <div>
                <label className="block text-xs font-medium text-slate-300">Password</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Minimum 6 characters"
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
                />
              </div>
            )}

            {errorMsg && (
              <div className="flex items-start gap-2 rounded-lg border border-red-500/40 bg-red-950/40 p-3 text-xs text-red-200">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                <span>{errorMsg}</span>
              </div>
            )}

            {/* A status note, not an error; the success message already covers a fresh application. */}
            {!errorMsg && !infoMsg && responderRoleWarning && (
              <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-950/40 p-3 text-xs text-amber-200">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                <span>{responderRoleWarning}</span>
              </div>
            )}

            {infoMsg && (
              <div className="flex items-start gap-2 rounded-lg border border-emerald-500/40 bg-emerald-950/40 p-3 text-xs text-emerald-200">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                <span>{infoMsg}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || (mode === 'signup' && !isEvaluatorRole && !configured)}
              className="w-full rounded-xl bg-cyan-600 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-cyan-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting
                ? 'Authenticating with Supabase...'
                : mode === 'signin'
                  ? 'Sign In'
                  : isEvaluatorRole
                    ? role === 'dispatcher'
                      ? 'Open 112 Command Demo'
                      : 'Open IoT & DPDP Demo'
                    : 'Register Supabase Profile'}
            </button>
          </form>
        </div>
      </main>
    </div>
  );
}
