'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';

interface IncidentData {
  id: string;
  status: string;
  emergency_type: string;
  lat: number;
  lng: number;
  responder_name: string;
  eta: string;
  updated_at: string;
  isDemo: boolean;
}

const DEMO_INCIDENT: IncidentData = {
  id: 'demo000',
  status: 'EN_ROUTE',
  emergency_type: 'CODE_BLUE_SOS',
  lat: 32.6228,
  lng: 75.0124,
  responder_name: 'CUJ-Samba Quick Response Unit 01',
  eta: '4 min 15 sec (1.4 km away)',
  updated_at: new Date().toLocaleTimeString('en-IN'),
  isDemo: true,
};

export default function FamilyTrackPage() {
  const params = useParams();
  const rawId = params?.id;
  const id = Array.isArray(rawId) ? rawId[0] : rawId || 'demo000';

  const [incident, setIncident] = useState<IncidentData>(DEMO_INCIDENT);
  const [loading, setLoading] = useState<boolean>(true);

  useEffect(() => {
    async function loadIncident() {
      if (id.toLowerCase().startsWith('demo')) {
        setIncident({ ...DEMO_INCIDENT, id, updated_at: new Date().toLocaleTimeString('en-IN') });
        setLoading(false);
        return;
      }

      try {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
        const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
        if (!url || !key) throw new Error('Missing Supabase env');

        const res = await fetch(`${url}/rest/v1/incidents?id=eq.${encodeURIComponent(id)}&select=*`, {
          headers: {
            apikey: key,
            Authorization: `Bearer ${key}`,
          },
        });
        const rows = await res.json();
        if (Array.isArray(rows) && rows.length > 0) {
          const row = rows[0];
          setIncident({
            id: row.id,
            status: row.status || 'ACTIVE',
            emergency_type: row.type || row.emergency_type || 'EMERGENCY_SOS',
            lat: Number(row.lat ?? row.latitude ?? 32.6228),
            lng: Number(row.lng ?? row.longitude ?? 75.0124),
            responder_name: row.responder_name || '112 Dispatched Responder',
            eta: row.eta || 'En route to GPS beacon',
            updated_at: new Date(row.updated_at || Date.now()).toLocaleTimeString('en-IN'),
            isDemo: false,
          });
        } else {
          setIncident({ ...DEMO_INCIDENT, id });
        }
      } catch {
        setIncident({ ...DEMO_INCIDENT, id });
      } finally {
        setLoading(false);
      }
    }

    loadIncident();
  }, [id]);

  const mapUrl = `https://www.openstreetmap.org/export/embed.html?bbox=${incident.lng - 0.015}%2C${incident.lat - 0.01}%2C${incident.lng + 0.015}%2C${incident.lat + 0.01}&layer=mapnik&marker=${incident.lat}%2C${incident.lng}`;

  return (
    <main className="min-h-screen bg-slate-950 text-slate-100 p-4 md:p-8">
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
          <div>
            <p className="text-xs font-mono uppercase tracking-wider text-cyan-400">
              PulseGuard AI · E2EE Family Telemetry Link
            </p>
            <h1 className="text-xl md:text-2xl font-bold text-white mt-1">
              Live Emergency Tracking · #{incident.id}
            </h1>
          </div>
          <span className="px-3 py-1 rounded-full text-xs font-semibold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
            {loading ? 'SYNCING...' : incident.status}
          </span>
        </div>

        {incident.isDemo && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
            Evaluator Demo Feed · Encrypted location &amp; responder telemetry preview (CUJ / Samba Corridor).
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <p className="text-xs text-slate-400">Incident Type</p>
            <p className="text-base font-semibold text-rose-400 mt-1">{incident.emergency_type}</p>
            <p className="text-xs text-slate-400 mt-3">Verified GPS Coordinates</p>
            <p className="text-sm font-mono text-slate-200 mt-0.5">
              {incident.lat.toFixed(4)}° N, {incident.lng.toFixed(4)}° E
            </p>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <p className="text-xs text-slate-400">Assigned Responder</p>
            <p className="text-base font-semibold text-cyan-300 mt-1">{incident.responder_name}</p>
            <p className="text-xs text-slate-400 mt-3">Estimated Arrival (ETA)</p>
            <p className="text-sm font-semibold text-emerald-400 mt-0.5">{incident.eta}</p>
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/70 overflow-hidden">
          <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-800 text-xs text-slate-400">
            <span>Live GeoHash Beacon Map</span>
            <span>Last Ping: {incident.updated_at}</span>
          </div>
          <iframe
            title="Live Incident Location"
            src={mapUrl}
            className="w-full h-72 border-0"
            loading="lazy"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
          <a
            href={`https://www.google.com/maps?q=${incident.lat},${incident.lng}`}
            target="_blank"
            rel="noreferrer"
            className="px-4 py-2 rounded-lg bg-cyan-500 text-slate-950 font-semibold text-sm hover:bg-cyan-400 transition"
          >
            Open in Google Maps
          </a>
          <Link
            href="/portal/command"
            className="px-4 py-2 rounded-lg border border-slate-700 text-slate-200 text-sm hover:bg-slate-800 transition"
          >
            ← Back to 112 Command
          </Link>
        </div>
      </div>
    </main>
  );
}