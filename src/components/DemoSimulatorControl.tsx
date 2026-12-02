'use client';

import { useState } from 'react';
import { Activity, RotateCcw, Siren, X } from 'lucide-react';
import type { Profile } from '@/types/pulseguard';
import { getSupabaseBrowserClient } from '@/lib/supabase/client';
import {
  createSimulatedRoadTrauma,
  DEMO_SESSION_MARKER,
  isResetDemoIncident,
  readDemoIncidents,
  writeDemoIncidents,
} from '@/lib/demo/simulation';

interface DemoSimulatorControlProps {
  profile: Profile;
  userLocation?: { lat: number; lng: number } | null;
}

function detectUserLocation(): Promise<{ lat: number; lng: number }> {
  if (!navigator.geolocation) {
    return Promise.reject(new Error('Location services are unavailable in this browser.'));
  }

  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      (position) =>
        resolve({
          lat: position.coords.latitude,
          lng: position.coords.longitude,
        }),
      (error) =>
        reject(
          new Error(
            error.code === error.PERMISSION_DENIED
              ? 'Allow location access to place the simulated incident near you.'
              : 'Could not detect your live location. Try again when location services are available.'
          )
        ),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  });
}

export default function DemoSimulatorControl({
  profile,
  userLocation,
}: DemoSimulatorControlProps) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const simulateAccident = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const current = readDemoIncidents();
      const active = current.find(
        (incident) =>
          incident.ownerId === profile.id &&
          incident.status !== 'CLOSED' &&
          !isResetDemoIncident(incident)
      );
      if (active) {
        setMessage('A demo incident is already active. Reset it before creating another.');
        return;
      }

      const location = userLocation ?? (await detectUserLocation());
      const incident = await createSimulatedRoadTrauma(profile, location);
      writeDemoIncidents([...current, incident]);
      const supabase = getSupabaseBrowserClient();
      if (!supabase) {
        setMessage('Simulated road-trauma incident is live on this device only.');
        return;
      }

      const { ownerId, synced, ...incidentRow } = incident;
      void ownerId;
      void synced;
      const { error } = await supabase.from('incidents').insert(incidentRow);
      if (error) {
        setMessage(`Local demo is live; Supabase sync failed: ${error.message}`);
        return;
      }

      writeDemoIncidents(
        readDemoIncidents().map((row) =>
          row.id === incident.id ? { ...row, synced: true } : row
        )
      );
      setMessage('Demo incident synced. No emergency notifications were sent.');
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : 'Could not start the demo incident.');
    } finally {
      setBusy(false);
    }
  };

  const resetDemo = async () => {
    setBusy(true);
    setMessage(null);
    const supabase = getSupabaseBrowserClient();
    let remoteError: string | null = null;
    let localError: string | null = null;
    const resetAt = new Date().toISOString();

    try {
      if (supabase) {
        const { data, error } = await supabase
          .from('incidents')
          .select('id, triage_notes')
          .eq('victim_id', profile.id)
          .contains('triage_notes', { demoSession: DEMO_SESSION_MARKER });
        if (error) throw new Error(error.message);

        for (const row of data || []) {
          const notes =
            row.triage_notes && typeof row.triage_notes === 'object'
              ? (row.triage_notes as Record<string, unknown>)
              : {};
          const { error: updateError } = await supabase
            .from('incidents')
            .update({
              status: 'CLOSED',
              closed_at: resetAt,
              ephemeral_key_revoked: true,
              ephemeral_key_revoked_at: resetAt,
              triage_notes: { ...notes, demoResetAt: resetAt },
            })
            .eq('id', row.id)
            .eq('victim_id', profile.id);
          if (updateError) throw new Error(updateError.message);
        }
      }
    } catch (reason) {
      remoteError = reason instanceof Error ? reason.message : 'Supabase reset failed.';
    } finally {
      try {
        const localRows = readDemoIncidents();
        writeDemoIncidents(
          remoteError
            ? localRows.map((row) => ({
                ...row,
                status: 'CLOSED',
                closed_at: resetAt,
                ephemeral_key_revoked: true,
                ephemeral_key_revoked_at: resetAt,
                triage_notes: { ...row.triage_notes, demoResetAt: resetAt },
              }))
            : []
        );
      } catch (reason) {
        localError =
          reason instanceof Error ? reason.message : 'Local demo state could not be cleared.';
      }
      setBusy(false);
      const failures = [
        remoteError ? `Supabase: ${remoteError}` : null,
        localError ? `Local storage: ${localError}` : null,
      ].filter((failure): failure is string => failure !== null);
      setMessage(
        failures.length
          ? `Reset partially completed. ${failures.join('; ')}`
          : supabase
            ? 'Demo reset. Simulated records were marked closed and excluded from live metrics.'
            : 'Demo state reset on this device.'
      );
    }
  };

  return (
    <div className="relative">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          setOpen((value) => !value);
          setMessage(null);
        }}
        className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-950/30 px-2.5 py-1.5 text-xs font-semibold text-amber-200 hover:border-amber-400/60 hover:bg-amber-900/30"
      >
        <Activity className="h-3.5 w-3.5" />
        <span className="hidden sm:inline">Live Demo</span>
        <span className="sm:hidden">Demo</span>
      </button>

      {open && (
        <div className="absolute right-0 top-full z-50 mt-2 w-72 rounded-xl border border-slate-700 bg-[#0B1120] p-3 shadow-2xl">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-bold text-white">Live Demo Simulator</p>
              <p className="mt-0.5 text-[10px] text-slate-400">
                Synthetic data only · no 112 alert is sent
              </p>
            </div>
            <button
              type="button"
              aria-label="Close demo simulator"
              onClick={() => setOpen(false)}
              className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-3 grid gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void simulateAccident()}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-red-600 px-3 py-2 text-xs font-bold text-white hover:bg-red-500 disabled:opacity-50"
            >
              <Siren className="h-4 w-4" />
              Simulate Accident SOS
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void resetDemo()}
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-200 hover:border-emerald-500/50 disabled:opacity-50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset Demo
            </button>
          </div>
          {message && (
            <p role="status" className="mt-2 text-[11px] leading-4 text-slate-300">
              {message}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
