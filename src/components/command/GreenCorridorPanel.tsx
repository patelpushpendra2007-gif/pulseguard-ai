'use client';

import { useEffect, useMemo, useState } from 'react';
import { Ambulance, CheckCircle2, Clock3, Hospital, Radio, Route, ShieldAlert } from 'lucide-react';
import { getSupabaseBrowserClient } from '@/lib/supabase/client';
import {
  getGreenCorridorState,
  mergeGreenCorridorIntoNotes,
  saveLocalGreenCorridorState,
  type GreenCorridorState,
} from '@/lib/tracking/greenCorridor';
import { formatEta } from '@/lib/geohash';
import type { Incident } from '@/types/pulseguard';

interface GreenCorridorPanelProps {
  incident: Incident;
  localOnly?: boolean;
}

export default function GreenCorridorPanel({
  incident,
  localOnly = false,
}: GreenCorridorPanelProps) {
  const [corridor, setCorridor] = useState<GreenCorridorState>(() =>
    getGreenCorridorState(incident)
  );
  // The panel is keyed on incident id only, so pick up updates made on other devices here.
  const [syncedUpdatedAt, setSyncedUpdatedAt] = useState(incident.updated_at);
  if (incident.updated_at !== syncedUpdatedAt) {
    setSyncedUpdatedAt(incident.updated_at);
    setCorridor(getGreenCorridorState(incident));
  }
  // Start from the real time so the first render doesn't show a huge ETA.
  const [clock, setClock] = useState(() => Date.now());
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setClock(() => Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const ambulanceEta = useMemo(() => {
    if (!corridor.ambulanceDispatchedAt) return null;
    const elapsed = Math.floor((clock - Date.parse(corridor.ambulanceDispatchedAt)) / 1000);
    return Math.max(0, corridor.ambulanceEtaSeconds - elapsed);
  }, [clock, corridor.ambulanceDispatchedAt, corridor.ambulanceEtaSeconds]);

  const recordUpdate = async (
    agency: GreenCorridorState['timeline'][number]['agency'],
    detail: string,
    patch: Partial<GreenCorridorState>
  ) => {
    setSaving(true);
    setNotice(null);
    const at = new Date().toISOString();
    const next: GreenCorridorState = {
      ...corridor,
      ...patch,
      timeline: [...corridor.timeline, { at, agency, detail }].slice(-20),
      updatedAt: at,
    };
    let localSaved = false;
    try {
      saveLocalGreenCorridorState(incident.id, next);
      localSaved = true;
      setCorridor(next);
      const supabase = getSupabaseBrowserClient();
      if (supabase && !localOnly) {
        // Merge into the latest notes, not the props snapshot, so concurrent triage
        // guidance written by a responder isn't overwritten.
        const { data: latest, error: readError } = await supabase
          .from('incidents')
          .select('triage_notes')
          .eq('id', incident.id)
          .maybeSingle();
        if (readError) throw new Error(readError.message);
        const { error } = await supabase
          .from('incidents')
          .update({
            triage_notes: mergeGreenCorridorIntoNotes(
              (latest?.triage_notes as Incident['triage_notes'] | undefined) ?? null,
              next
            ),
          })
          .eq('id', incident.id);
        if (error) throw new Error(error.message);
        setNotice('Dispatch update synced to the incident record.');
      } else {
        setNotice('Preview update saved on this device only; no agency was contacted.');
      }
    } catch (reason) {
      setNotice(
        reason instanceof Error
          ? localSaved
            ? `Local update saved; Supabase sync failed: ${reason.message}`
            : `Could not save dispatch update locally: ${reason.message}`
          : localSaved
            ? 'Local update saved; Supabase sync failed.'
            : 'Could not save dispatch update locally.'
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="rounded-2xl border border-emerald-500/30 bg-[#0B1120] p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 font-mono text-xs font-bold text-emerald-300">
            <Route className="h-4 w-4" />
            MULTI-AGENCY GREEN CORRIDOR DISPATCH
          </div>
          <h2 className="mt-1 text-lg font-bold text-white">Unified agency coordination</h2>
          <p className="mt-1 text-xs text-slate-400">
            Incident <span className="font-mono text-slate-300">{incident.id.slice(0, 8)}</span>
            {' · '}agency actions are prototype records, not external dispatches.
          </p>
        </div>
        <span className="rounded-full border border-amber-500/30 bg-amber-950/30 px-2.5 py-1 font-mono text-[10px] text-amber-200">
          DEMO / PROTOTYPE
        </span>
      </div>

      <div className="mt-4 grid gap-3 lg:grid-cols-3">
        <article className="rounded-xl border border-slate-800 bg-slate-950/70 p-4">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Ambulance className="h-4 w-4 text-cyan-300" />
            108 Ambulance Unit
          </div>
          <p className="mt-2 text-xs text-slate-400">
            {ambulanceEta === null
              ? 'Awaiting operator dispatch.'
              : ambulanceEta > 0
                ? `Simulated arrival in ${formatEta(ambulanceEta)}`
                : 'Simulated arrival window reached.'}
          </p>
          <button
            type="button"
            disabled={saving || Boolean(corridor.ambulanceDispatchedAt)}
            onClick={() =>
              void recordUpdate('108 Ambulance', 'Ambulance unit dispatched; simulated ETA 6 minutes.', {
                ambulanceDispatchedAt: new Date().toISOString(),
                ambulanceEtaSeconds: 360,
              })
            }
            className="mt-3 w-full rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-2 text-xs font-bold text-cyan-100 hover:bg-cyan-500/25 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {corridor.ambulanceDispatchedAt ? '108 Unit Dispatched' : 'Dispatch 108 Ambulance'}
          </button>
        </article>

        <article className="rounded-xl border border-slate-800 bg-slate-950/70 p-4">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Radio className="h-4 w-4 text-emerald-300" />
            Traffic Police
          </div>
          <p className="mt-2 text-xs text-slate-400">
            {corridor.trafficClearedAt
              ? `Corridor marked clear at ${new Date(corridor.trafficClearedAt).toLocaleTimeString()}`
              : 'Junction clearance is pending.'}
          </p>
          <button
            type="button"
            disabled={saving || Boolean(corridor.trafficClearedAt)}
            onClick={() =>
              void recordUpdate('Traffic Police', 'Green corridor clearance marked complete.', {
                trafficClearedAt: new Date().toISOString(),
              })
            }
            className="mt-3 w-full rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-2 text-xs font-bold text-emerald-100 hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {corridor.trafficClearedAt ? 'Junctions Marked Clear' : 'Mark Corridor Clear'}
          </button>
        </article>

        <article className="rounded-xl border border-slate-800 bg-slate-950/70 p-4">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Hospital className="h-4 w-4 text-red-300" />
            PM-JAY Trauma Center
          </div>
          <p className="mt-2 text-xs text-slate-400">
            {corridor.hospitalPreAlertAt
              ? `Pre-alert prepared at ${new Date(corridor.hospitalPreAlertAt).toLocaleTimeString()}.`
              : 'No facility mapping is configured; pre-alert is not transmitted.'}
          </p>
          <button
            type="button"
            disabled={saving || Boolean(corridor.hospitalPreAlertAt)}
            onClick={() =>
              void recordUpdate('Trauma Center', 'ER pre-alert prepared locally; no hospital system received it.', {
                hospitalPreAlertAt: new Date().toISOString(),
                assignedHospital: null,
              })
            }
            className="mt-3 w-full rounded-lg border border-red-500/40 bg-red-500/15 px-3 py-2 text-xs font-bold text-red-100 hover:bg-red-500/25 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {corridor.hospitalPreAlertAt ? 'Pre-Alert Prepared' : 'Prepare ER Pre-Alert'}
          </button>
        </article>
      </div>

      <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/60 p-4">
        <h3 className="flex items-center gap-2 text-xs font-bold text-slate-200">
          <Clock3 className="h-4 w-4 text-amber-300" />
          UNIFIED INCIDENT TIMELINE
        </h3>
        {corridor.timeline.length ? (
          <ol className="mt-3 space-y-2">
            {[...corridor.timeline].reverse().map((entry, index) => (
              <li key={`${entry.at}-${index}`} className="flex gap-3 text-xs">
                <time className="shrink-0 font-mono text-slate-500">
                  {new Date(entry.at).toLocaleTimeString()}
                </time>
                <span className="text-emerald-300">{entry.agency}</span>
                <span className="text-slate-300">{entry.detail}</span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="mt-2 text-xs text-slate-500">Agency actions will appear here with timestamps.</p>
        )}
      </div>

      {notice && (
        <p role="status" className="mt-3 flex items-center gap-1.5 text-xs text-slate-300">
          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-300" />
          {notice}
        </p>
      )}
      <p className="mt-2 flex items-start gap-1.5 text-[10px] leading-4 text-amber-200/70">
        <ShieldAlert className="mt-0.5 h-3 w-3 shrink-0" />
        This panel records a demo workflow only. It does not contact 108, police, or a hospital.
      </p>
    </section>
  );
}
