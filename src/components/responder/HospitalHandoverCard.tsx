'use client';

import { useMemo, useState } from 'react';
import { Ambulance, CheckCircle2, ClipboardCopy, Send, ShieldAlert } from 'lucide-react';
import type { Incident, TriageGuidance } from '@/types/pulseguard';

interface HospitalHandoverCardProps {
  incident: Incident;
  etaLabel: string | null;
  severity: TriageGuidance['urgencyLevel'] | null;
}

function isRoadTrauma(incident: Incident): boolean {
  return (
    incident.trigger_type === 'AUTOMOTIVE_CRASH_OBD' ||
    incident.trigger_type === 'AUTOMOTIVE_ROLLOVER_IMU'
  );
}

export default function HospitalHandoverCard({
  incident,
  etaLabel,
  severity,
}: HospitalHandoverCardProps) {
  const [preAlertTimestamp, setPreAlertTimestamp] = useState<string | null>(null);
  const [copyMessage, setCopyMessage] = useState<string | null>(null);
  const roadTrauma = isRoadTrauma(incident);

  const summary = useMemo(
    () =>
      [
        'PULSEGUARD AI — HOSPITAL ER PRE-ARRIVAL HANDOVER',
        `Incident ID: ${incident.id}`,
        `Severity: ${severity || 'CODE BLUE — emergency priority'}`,
        `Incident status: ${incident.status}`,
        `Trigger: ${incident.trigger_type}`,
        `GeoHash: ${incident.geohash}`,
        `Responder ETA: ${etaLabel || 'Unavailable'}`,
        `Vitals: HR ${incident.hr_bpm ?? 'N/A'} BPM; SpO2 ${incident.spo2_pct ?? 'N/A'}%; HRV RMSSD ${incident.hrv_rmssd_ms ?? 'N/A'} ms`,
        `Blood group: ${incident.victim_blood_group || 'Unknown'}`,
        `Allergies: ${incident.victim_allergies || 'Not provided'}`,
        roadTrauma
          ? 'PM-RAHAT 2026: road-trauma pathway; verify PM-JAY empanelment and eligibility for up to ₹1.5L / 7 days.'
          : 'PM-RAHAT 2026 cashless road-trauma pathway: not applicable to this trigger.',
      ].join('\n'),
    [etaLabel, incident, roadTrauma, severity]
  );

  const copySummary = async () => {
    setCopyMessage(null);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(summary);
      } else {
        const field = document.createElement('textarea');
        field.value = summary;
        field.setAttribute('readonly', '');
        field.style.position = 'fixed';
        field.style.opacity = '0';
        document.body.appendChild(field);
        field.select();
        const copied = document.execCommand('copy');
        field.remove();
        if (!copied) throw new Error('Clipboard access is unavailable in this browser.');
      }
      setCopyMessage('Handover summary copied.');
    } catch (reason) {
      setCopyMessage(reason instanceof Error ? reason.message : 'Could not copy the handover summary.');
    }
  };

  const dispatchPreAlert = () => {
    setPreAlertTimestamp(new Date().toLocaleString('en-IN', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }));
  };

  return (
    <section className="rounded-xl border border-cyan-500/30 bg-cyan-950/15 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Ambulance className="h-4 w-4 text-cyan-300" />
            Hospital ER Pre-Arrival Handover Brief
          </div>
          <p className="mt-1 text-[11px] text-slate-400">
            Structured clinical handover; no patient name or phone number is included.
          </p>
        </div>
        <span className="inline-flex items-center gap-1 rounded-full border border-red-500/40 bg-red-950/30 px-2.5 py-1 font-mono text-[10px] font-bold text-red-200">
          <ShieldAlert className="h-3 w-3" />
          CODE BLUE · {severity || 'PRIORITY'}
        </span>
      </div>

      <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3">
          <div className="text-[10px] font-mono text-slate-500">INCIDENT</div>
          <div className="mt-1 break-all font-mono text-xs text-slate-100">{incident.id}</div>
        </div>
        <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3">
          <div className="text-[10px] font-mono text-slate-500">GEOHASH · ETA</div>
          <div className="mt-1 font-mono text-xs text-slate-100">
            {incident.geohash} · {etaLabel || 'ETA unavailable'}
          </div>
        </div>
        <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3">
          <div className="text-[10px] font-mono text-slate-500">VITALS · BLOOD GROUP</div>
          <div className="mt-1 text-xs text-slate-100">
            HR {incident.hr_bpm ?? '--'} · SpO₂ {incident.spo2_pct ?? '--'}% ·{' '}
            {incident.victim_blood_group || 'Unknown'}
          </div>
        </div>
      </div>

      {roadTrauma ? (
        <div className="mt-3 rounded-lg border border-amber-500/30 bg-amber-950/20 p-3 text-xs text-amber-100">
          <div className="font-bold">
            PM-RAHAT 2026 · Road-trauma cashless pathway may apply — up to ₹1.5L / 7 days at a
            PM-JAY empanelled hospital.
          </div>
          <p className="mt-1 text-[10px] leading-4 text-amber-100/70">
            Eligibility and hospital empanelment must be independently verified. This prototype
            cannot authorize benefits, submit claims, or send a hospital alert.
          </p>
        </div>
      ) : (
        <div className="mt-3 rounded-lg border border-slate-700 bg-slate-900/70 p-3 text-xs text-slate-400">
          PM-RAHAT road-trauma cashless pathway: not applicable to this trigger type.
        </div>
      )}

      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={dispatchPreAlert}
          className="inline-flex items-center gap-2 rounded-lg bg-cyan-600 px-3 py-2 text-xs font-bold text-white hover:bg-cyan-500"
        >
          <Send className="h-3.5 w-3.5" />
          Dispatch ER Pre-Alert
        </button>
        <button
          type="button"
          onClick={() => void copySummary()}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-200 hover:border-emerald-500/40"
        >
          <ClipboardCopy className="h-3.5 w-3.5" />
          Copy Handover Summary
        </button>
      </div>
      {preAlertTimestamp && (
        <p role="status" className="mt-2 flex items-center gap-1.5 text-[11px] text-emerald-300">
          <CheckCircle2 className="h-3.5 w-3.5" />
          Pre-alert prepared locally at {preAlertTimestamp}; no hospital system received it.
        </p>
      )}
      {copyMessage && <p role="status" className="mt-2 text-[11px] text-cyan-200">{copyMessage}</p>}
    </section>
  );
}
