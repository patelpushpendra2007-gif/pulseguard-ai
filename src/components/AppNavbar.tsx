'use client';

import { useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  ShieldAlert,
  Activity,
  Stethoscope,
  RadioTower,
  Cpu,
  Landmark,
  Wifi,
  WifiOff,
  LogOut,
  LogIn,
  ShieldCheck,
} from 'lucide-react';
import ComplianceModal from '@/components/ComplianceModal';
import DemoEvaluatorToggle from '@/components/DemoEvaluatorToggle';
import DemoSimulatorControl from '@/components/DemoSimulatorControl';
import {
  isDemoEvaluatorEnabled,
  setDemoEvaluatorEnabled,
  subscribeDemoEvaluatorMode,
} from '@/lib/demo/evaluatorMode';
import { getSupabaseBrowserClient } from '@/lib/supabase/client';
import type { Profile } from '@/types/pulseguard';

interface AppNavbarProps {
  profile: Profile | null;
  userLocation?: { lat: number; lng: number } | null;
}

const PORTALS = [
  { href: '/portal/citizen', label: 'A · Citizen', fullLabel: 'A · Citizen Sentinel', icon: Activity },
  { href: '/portal/responder', label: 'B · Responder', fullLabel: 'B · Responder Mesh', icon: Stethoscope },
  { href: '/portal/command', label: 'C · 112 Cmd', fullLabel: 'C · 112 Command', icon: RadioTower },
  { href: '/portal/governance', label: 'D · IoT/DPDP', fullLabel: 'D · IoT & DPDP', icon: Cpu },
  { href: '/portal/ministry', label: 'E · Ministry', fullLabel: 'E · Health Ministry', icon: Landmark },
];

function subscribeOnlineStatus(callback: () => void): () => void {
  window.addEventListener('online', callback);
  window.addEventListener('offline', callback);
  return () => {
    window.removeEventListener('online', callback);
    window.removeEventListener('offline', callback);
  };
}

export default function AppNavbar({ profile, userLocation }: AppNavbarProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [privacyCenterOpen, setPrivacyCenterOpen] = useState(false);
  const isOnline = useSyncExternalStore(
    subscribeOnlineStatus,
    () => navigator.onLine,
    () => true
  );
  const demoEvaluatorMode = useSyncExternalStore(
    subscribeDemoEvaluatorMode,
    isDemoEvaluatorEnabled,
    () => false
  );

  const handleSignOut = async () => {
    const supabase = getSupabaseBrowserClient();
    if (supabase) {
      const { error } = await supabase.auth.signOut();
      // auth-js keeps the stored session when the server call fails; drop it locally anyway.
      if (error) await supabase.auth.signOut({ scope: 'local' });
    }
    setDemoEvaluatorEnabled(false);
    router.push('/auth');
  };

  return (
    <header className="sticky top-0 z-40 w-full overflow-x-hidden border-b border-slate-800/90 bg-[#05080F]/95 backdrop-blur-md">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 py-2.5 sm:px-6">
        <div className="flex items-center gap-2.5">
          <Link href="/" className="group flex items-center gap-2">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-red-500/40 bg-red-500/10 text-red-400 group-hover:bg-red-500/20">
              <ShieldAlert className="h-4 w-4" />
            </span>
            <div>
              <div className="flex items-center gap-1.5 text-sm font-bold tracking-tight text-white">
                PulseGuard AI
                <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
                  REALTIME
                </span>
              </div>
              <div className="font-mono text-[10px] text-slate-400">
                EDGE SENTINEL · E2EE 64B · 112 MESH
              </div>
            </div>
          </Link>
        </div>

        <nav className="flex flex-wrap items-center gap-1">
          {PORTALS.map((portal) => {
            const Icon = portal.icon;
            const active = pathname === portal.href;
            return (
              <Link
                key={portal.href}
                href={portal.href}
                className={`inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium transition ${
                  active
                    ? 'border border-cyan-500/50 bg-cyan-500/15 text-cyan-200'
                    : 'border border-slate-800 bg-slate-900/60 text-slate-300 hover:border-slate-700 hover:text-white'
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span className="xl:hidden">{portal.label}</span>
                <span className="hidden xl:inline">{portal.fullLabel}</span>
              </Link>
            );
          })}
        </nav>

        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-1 font-mono text-[10px] font-medium ${
              isOnline
                ? 'border-emerald-500/30 bg-emerald-950/40 text-emerald-300'
                : 'border-red-500/40 bg-red-950/50 text-red-300'
            }`}
          >
            {isOnline ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
            {isOnline ? 'ONLINE' : 'OFFLINE'}
          </span>
          <DemoEvaluatorToggle compact />

          {profile ? (
            <div className="flex items-center gap-1.5">
              {!demoEvaluatorMode && (
                <DemoSimulatorControl profile={profile} userLocation={userLocation} />
              )}
              <button
                type="button"
                onClick={() => setPrivacyCenterOpen(true)}
                className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/30 bg-emerald-950/30 px-2 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-900/40"
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                <span>Privacy</span>
              </button>
              <button
                type="button"
                onClick={handleSignOut}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs font-medium text-slate-200 hover:border-red-500/50 hover:text-red-300"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>Sign Out</span>
              </button>
            </div>
          ) : (
            <Link
              href="/auth"
              className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25"
            >
              <LogIn className="h-3.5 w-3.5" />
              Authenticate
            </Link>
          )}
        </div>
      </div>
      {privacyCenterOpen && profile && (
        <ComplianceModal profile={profile} onClose={() => setPrivacyCenterOpen(false)} />
      )}
    </header>
  );
}