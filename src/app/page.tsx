'use client';

import { useSyncExternalStore } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import {
  Activity,
  Bluetooth,
  Camera,
  CheckCircle2,
  Cpu,
  Landmark,
  Lock,
  Mic,
  Navigation,
  RadioTower,
  ShieldAlert,
  ShieldCheck,
  Stethoscope,
  Wifi,
  XCircle,
  ArrowRight,
} from 'lucide-react';
import AppNavbar from '@/components/AppNavbar';
import RadarHero3D from '@/components/RadarHero3D';
import TiltCard3D from '@/components/TiltCard3D';
import { useSupabaseProfile } from '@/hooks/useSupabaseProfile';

const EmergencyGlobe3D = dynamic(() => import('@/components/EmergencyGlobe3D'), {
  ssr: false,
  loading: () => <RadarHero3D />,
});

interface HardwareProbe {
  name: string;
  supported: boolean;
  detail: string;
}

const SERVER_PROBES: HardwareProbe[] = [];
let cachedClientProbes: HardwareProbe[] | null = null;

function subscribeProbes(callback: () => void): () => void {
  window.addEventListener('online', callback);
  window.addEventListener('offline', callback);
  return () => {
    window.removeEventListener('online', callback);
    window.removeEventListener('offline', callback);
  };
}

function getClientProbesSnapshot(): HardwareProbe[] {
  if (cachedClientProbes && cachedClientProbes.length > 0) {
    const onlineDetail = navigator.onLine
      ? 'Online & IndexedDB ready'
      : 'Offline failover mode active';
    if (cachedClientProbes[cachedClientProbes.length - 1].detail === onlineDetail) {
      return cachedClientProbes;
    }
  }

  const win = window as unknown as Record<string, unknown>;
  const nav = navigator as unknown as Record<string, unknown>;
  const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;

  cachedClientProbes = [
    {
      name: 'Web Audio + AudioWorklet (16kHz Ring Buffer)',
      supported: Boolean(win.AudioContext || win.webkitAudioContext),
      detail:
        typeof AudioWorkletNode !== 'undefined'
          ? 'AudioWorkletNode active'
          : 'ScriptProcessor fallback available',
    },
    {
      name: 'Local Web Speech API (SafeWord)',
      supported: Boolean(SpeechRec),
      detail: SpeechRec ? 'SpeechRecognition available' : 'MFCC DTW acoustic detector active',
    },
    {
      name: 'Web Bluetooth GATT (0x180D / OBD-II)',
      supported: Boolean(nav.bluetooth),
      detail: nav.bluetooth ? 'navigator.bluetooth available' : 'Use Chrome/Edge HTTPS or Android',
    },
    {
      name: 'Optical PPG Rear Camera + Torch',
      supported: typeof navigator.mediaDevices !== 'undefined',
      detail:
        typeof navigator.mediaDevices !== 'undefined'
          ? 'getUserMedia available'
          : 'Camera unavailable',
    },
    {
      name: 'IMU Crash Physics (DeviceMotion)',
      supported: 'DeviceMotionEvent' in window,
      detail: 'DeviceMotionEvent' in window ? 'Motion API present' : 'No browser motion API',
    },
    {
      name: 'Geolocation + Web Crypto + Offline SW',
      supported: Boolean(
        navigator.geolocation && window.crypto?.subtle && 'serviceWorker' in navigator
      ),
      detail: navigator.onLine ? 'Online & IndexedDB ready' : 'Offline failover mode active',
    },
  ];
  return cachedClientProbes;
}

export default function LandingPage() {
  const { profile } = useSupabaseProfile();
  const probes = useSyncExternalStore(
    subscribeProbes,
    getClientProbesSnapshot,
    () => SERVER_PROBES
  );

  const portals = [
    {
      href: '/portal/citizen',
      badge: 'PORTAL A',
      title: 'Citizen & Women Safety Edge Sentinel',
      icon: Activity,
      accent: 'border-red-500/40 hover:border-red-400/70',
      iconColor: 'text-red-400',
      spanFull: false,
      points: [
        '2.5s Volatile RAM Audio Ring Buffer (16kHz STFT -> 40-Mel -> 13 MFCC) + custom SafeWord trigger',
        'Web Bluetooth GATT Heart Rate (0x180D/0x2A37), OBD-II BLE, Optical Camera PPG & DeviceMotion IMU',
        '3-State Low-Power Engine + 5s Haptic Countdown + ECDH P-256 / 64-Byte SMS URI failover',
      ],
    },
    {
      href: '/portal/responder',
      badge: 'PORTAL B',
      title: 'NMC/ABDM Doctor & BLS Responder Mesh',
      icon: Stethoscope,
      accent: 'border-emerald-500/40 hover:border-emerald-400/70',
      iconColor: 'text-emerald-400',
      spanFull: false,
      points: [
        'Tier A (NMC/NMR Doctor/Nurse) & Tier B (AHA/Red Cross BLS) Online toggle & live GPS streaming',
        'Instant <2s Supabase Realtime Code Blue alerts filtered within 2 km GeoHash radius',
        'Nearest PulseBox AED routing and optional Gemini triage decision support',
      ],
    },
    {
      href: '/portal/command',
      badge: 'PORTAL C',
      title: 'Smart City Police 112 & Triage Command Desk',
      icon: RadioTower,
      accent: 'border-cyan-500/40 hover:border-cyan-400/70',
      iconColor: 'text-cyan-400',
      spanFull: false,
      points: [
        'Live OpenStreetMap + Leaflet tactical map with GeoHash clusters & active responder ETAs',
        'Cryptographic payload SHA-256 & 64-byte frame verification + ephemeral key revocation status',
        'Full lifecycle transitions: ACTIVE -> DISPATCHED -> EN_ROUTE -> STABILIZED -> CLOSED',
      ],
    },
    {
      href: '/portal/governance',
      badge: 'PORTAL D',
      title: 'Hardware IoT & DPDP Act 2023 Governance',
      icon: Cpu,
      accent: 'border-amber-500/40 hover:border-amber-400/70',
      iconColor: 'text-amber-400',
      spanFull: false,
      points: [
        'Register & monitor physical ESP32-S3 OBD-II Lite/Pro dongles & PulseBox AED cabinets',
        'Live incoming hardware webhook pings via authenticated POST /api/iot/telemetry',
        'PostgreSQL DPDP Act 2023 explicit consent logs, JSON portability export & data erasure controls',
      ],
    },
    {
      href: '/portal/ministry',
      badge: 'PORTAL E',
      title: 'Ministry of Health & Family Welfare — Golden-Hour Analytics',
      icon: Landmark,
      accent: 'border-indigo-500/40 hover:border-indigo-400/70',
      iconColor: 'text-indigo-400',
      spanFull: true,
      points: [
        'District & highway corridor Golden-Hour response time trends, AED uptime, and hotspot advisories',
        'DPDP Act 2023 PII masking, ABDM / PM-RAHAT alignment, and Good Samaritan Protection Charter readiness',
      ],
    },
  ];

  return (
    <div className="min-h-screen overflow-x-hidden bg-[#05080F] text-slate-100">
      <AppNavbar profile={profile} />

      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:py-10">
        {/* Hero */}
        <section className="relative isolate grid overflow-hidden rounded-2xl border border-slate-800 bg-gradient-to-br from-[#0B1120] via-[#070C17] to-[#05080F] p-5 sm:p-8 lg:grid-cols-[1.35fr_0.85fr] lg:items-center lg:gap-6">
          <div className="relative z-10 min-w-0">
            <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] uppercase tracking-wider">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-red-500/40 bg-red-500/10 px-3 py-1 text-red-300">
                <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                Zero Mock Data · Production Telemetry
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-cyan-500/30 bg-cyan-500/10 px-3 py-1 text-cyan-300">
                <Lock className="h-3.5 w-3.5 shrink-0" />
                ECDH P-256 + AES-256-GCM (64B SMS)
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-emerald-300">
                <Wifi className="h-3.5 w-3.5 shrink-0" />
                Mumbai ap-south-1 · Realtime
              </span>
            </div>

            <h1 className="mt-5 max-w-4xl text-2xl font-extrabold tracking-tight text-white sm:text-4xl lg:text-5xl">
              PulseGuard AI — Autonomous Edge Sentinel &amp; Hyper-Local Clinical Dispatch Mesh
            </h1>
            <p className="mt-4 max-w-3xl text-sm leading-relaxed text-slate-300 sm:text-base">
              Built on real browser signal-processing pipelines, volatile RAM audio isolation,
              hardware Web Bluetooth &amp; Optical PPG biometrics, smartphone crash physics,
              64-byte E2EE binary SMS failover, and Supabase Realtime dispatch across Citizens,
              NMC/BLS Responders, Police 112 Command, IoT Hardware Nodes, and Health Ministry Analytics.
            </p>

            <div className="mt-6 flex flex-wrap gap-3">
              <Link
                href={
                  profile
                    ? `/portal/${
                        profile.role === 'responder'
                          ? 'responder'
                          : profile.role === 'dispatcher'
                            ? 'command'
                            : profile.role === 'admin'
                              ? 'governance'
                              : 'citizen'
                      }`
                    : '/auth'
                }
                className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-5 py-3 text-sm font-bold text-white shadow-lg shadow-red-900/30 transition hover:bg-red-500"
              >
                {profile ? 'Open Active Role Portal' : 'Sign In / Enroll in Mesh'}
                <ArrowRight className="h-4 w-4" />
              </Link>
              <Link
                href="/portal/citizen"
                className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-900/80 px-5 py-3 text-sm font-semibold text-slate-200 hover:border-cyan-500/50 hover:text-white"
              >
                Launch Citizen Edge Sentinel
              </Link>
            </div>
          </div>
          <div className="min-w-0">
            <EmergencyGlobe3D />
          </div>
        </section>

        {/* Architecture Tiers */}
        <section className="mt-8 grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
          <div className="min-w-0 rounded-xl border border-slate-800 bg-[#0B1120] p-5">
            <div className="flex items-center gap-2 font-mono text-xs text-cyan-400">
              <Mic className="h-4 w-4 shrink-0" /> TIER 1 · VOLATILE EDGE DSP
            </div>
            <h2 className="mt-2 text-base font-bold text-white">2.5s In-Memory Ring Buffer</h2>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
              16kHz Float32Array circular buffer computes 25ms Hann / 10ms hop STFT power spectra,
              40-band Mel energies, and 13 DCT MFCC coefficients in volatile RAM. 0 bytes written to disk.
            </p>
          </div>

          <div className="min-w-0 rounded-xl border border-slate-800 bg-[#0B1120] p-5">
            <div className="flex items-center gap-2 font-mono text-xs text-emerald-400">
              <Bluetooth className="h-4 w-4 shrink-0" /> TIER 2 · SENSOR FUSION
            </div>
            <h2 className="mt-2 text-base font-bold text-white">BLE GATT, Camera PPG &amp; IMU</h2>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
              Streams live 0x180D/0x2A37 RR-intervals, rear-camera optical red-channel PPG peaks,
              OBD-II CAN delta-V, and gravity-subtracted linear IMU acceleration with a 5s haptic abort.
            </p>
          </div>

          <div className="min-w-0 rounded-xl border border-slate-800 bg-[#0B1120] p-5">
            <div className="flex items-center gap-2 font-mono text-xs text-amber-400">
              <Lock className="h-4 w-4 shrink-0" /> TIER 3 · E2EE &amp; 64B SMS
            </div>
            <h2 className="mt-2 text-base font-bold text-white">88-Char GSM-7 Failover</h2>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
              Ephemeral ECDH P-256 + AES-256-GCM seals an exact encrypted telemetry struct + 12B IV + 16B tag
              into 64 bytes (88 Base64 chars), synced offline via IndexedDB SW or one-tap sms: URI.
            </p>
          </div>

          <div className="min-w-0 rounded-xl border border-slate-800 bg-[#0B1120] p-5">
            <div className="flex items-center gap-2 font-mono text-xs text-red-400">
              <Navigation className="h-4 w-4 shrink-0" /> TIER 4 · GEOHASH MESH
            </div>
            <h2 className="mt-2 text-base font-bold text-white">2km Clinical Dispatch &amp; 112</h2>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
              GeoHash micro-fencing + Leaflet live tracking + Resend family alerts + optional Gemini AHA
              triage decision support and responder incident handover records.
            </p>
          </div>
        </section>

        {/* Live Device Hardware Capability Probe */}
        <section className="mt-8 rounded-2xl border border-slate-800 bg-[#0B1120] p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-lg font-bold text-white">
                Live Browser &amp; Hardware Sensor Capability Probe
              </h2>
              <p className="text-xs text-slate-400">
                Real-time feature detection on your current device (no simulated flags).
              </p>
            </div>
            <div className="flex items-center gap-2 font-mono text-xs text-slate-400">
              <Camera className="h-4 w-4 text-cyan-400" />
              Permissions-Policy enabled
            </div>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {probes.map((probe) => (
              <div
                key={probe.name}
                className="flex items-start gap-3 rounded-xl border border-slate-800/90 bg-slate-950/70 p-3.5"
              >
                {probe.supported ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                ) : (
                  <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                )}
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-slate-100">{probe.name}</div>
                  <div className="mt-0.5 font-mono text-[11px] text-slate-400">{probe.detail}</div>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* 5 Role Portals */}
        <section className="mt-8">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-bold text-white">5-Role Emergency Response &amp; Governance Portals</h2>
            <span className="font-mono text-xs text-slate-400">
              Toggle Evaluator Mode in Navbar for instant A–E preview
            </span>
          </div>
          <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
            {portals.map((portal) => {
              const Icon = portal.icon;
              return (
                <div key={portal.href} className={portal.spanFull ? 'md:col-span-2' : ''}>
                  <TiltCard3D>
                    <Link
                      href={portal.href}
                      className={`group block h-full rounded-2xl border bg-[#0B1120] p-6 transition ${portal.accent}`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-mono text-xs font-bold tracking-wider text-slate-400">
                          {portal.badge}
                        </span>
                        <Icon className={`h-5 w-5 ${portal.iconColor}`} />
                      </div>
                      <h3 className="mt-2 text-lg font-bold text-white group-hover:text-cyan-200">
                        {portal.title}
                      </h3>
                      <ul className="mt-3 space-y-1.5 text-xs text-slate-300">
                        {portal.points.map((pt) => (
                          <li key={pt} className="flex items-start gap-2">
                            <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-slate-500" />
                            <span>{pt}</span>
                          </li>
                        ))}
                      </ul>
                      <div className="mt-4 inline-flex items-center gap-1.5 text-xs font-semibold text-cyan-300">
                        Enter Portal{' '}
                        <ArrowRight className="h-3.5 w-3.5 transition group-hover:translate-x-1" />
                      </div>
                    </Link>
                  </TiltCard3D>
                </div>
              );
            })}
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="mt-12 border-t border-slate-800/90 bg-[#04070D]">
        <div className="mx-auto flex max-w-7xl flex-col gap-6 px-4 py-8 sm:px-6 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex items-center gap-2 text-sm font-bold text-white">
              <ShieldAlert className="h-4 w-4 text-red-400" />
              PulseGuard AI
              <span className="inline-flex items-center gap-1 rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                <ShieldCheck className="h-3 w-3" />
                DPDP ACT 2023 · MUMBAI (ap-south-1)
              </span>
            </div>
            <p className="mt-1.5 text-xs text-slate-400">
              Autonomous Edge Sentinel &amp; 2 km Hyperlocal Clinical Dispatch Mesh · CUJ / Samba Highway Pilot Architecture
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-300">
            <Link href="/portal/citizen" className="hover:text-cyan-300">
              Citizen (A)
            </Link>
            <Link href="/portal/responder" className="hover:text-cyan-300">
              Responder (B)
            </Link>
            <Link href="/portal/command" className="hover:text-cyan-300">
              112 Command (C)
            </Link>
            <Link href="/portal/governance" className="hover:text-cyan-300">
              IoT &amp; DPDP (D)
            </Link>
            <Link href="/portal/ministry" className="hover:text-cyan-300">
              Health Ministry (E)
            </Link>
            <Link href="/track/demo000" className="font-mono text-amber-300 hover:text-amber-200">
              Live Family Track Demo
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}