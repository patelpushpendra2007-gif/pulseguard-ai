'use client';

import { useState } from 'react';
import { Award, Download, ShieldCheck } from 'lucide-react';
import type { Incident, ResponderTier } from '@/types/pulseguard';

interface GoodSamaritanCertificateProps {
  incident: Incident;
  responderName: string;
  responderTier: ResponderTier | null;
  credentialVerified: boolean;
}

function drawWrappedText(
  context: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number
): number {
  const words = text.split(/\s+/);
  let line = '';
  let currentY = y;
  words.forEach((word) => {
    const candidate = line ? `${line} ${word}` : word;
    if (context.measureText(candidate).width > maxWidth && line) {
      context.fillText(line, x, currentY);
      currentY += lineHeight;
      line = word;
    } else {
      line = candidate;
    }
  });
  if (line) {
    context.fillText(line, x, currentY);
    currentY += lineHeight;
  }
  return currentY;
}

export default function GoodSamaritanCertificate({
  incident,
  responderName,
  responderTier,
  credentialVerified,
}: GoodSamaritanCertificateProps) {
  const [includeName, setIncludeName] = useState(false);
  const [name, setName] = useState(responderName);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const certificateDate = incident.closed_at || incident.stabilized_at || incident.accepted_at || incident.created_at;
  const formattedDate = new Date(certificateDate).toLocaleString('en-IN', {
    dateStyle: 'long',
    timeStyle: 'short',
  });

  const downloadCertificate = () => {
    setNotice(null);
    setError(null);
    const canvas = document.createElement('canvas');
    canvas.width = 1400;
    canvas.height = 1000;
    const context = canvas.getContext('2d');
    if (!context) {
      setError('This browser could not create the certificate image.');
      return;
    }

    context.fillStyle = '#f8fafc';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.strokeStyle = '#059669';
    context.lineWidth = 18;
    context.strokeRect(32, 32, canvas.width - 64, canvas.height - 64);
    context.fillStyle = '#07111f';
    context.fillRect(50, 50, canvas.width - 100, 235);
    context.fillStyle = '#34d399';
    context.fillRect(50, 280, canvas.width - 100, 8);

    context.textAlign = 'center';
    context.fillStyle = '#a7f3d0';
    context.font = 'bold 25px Arial, sans-serif';
    context.fillText('PULSEGUARD AI · CIVIC-TECH ACKNOWLEDGEMENT', canvas.width / 2, 112);
    context.fillStyle = '#ffffff';
    context.font = 'bold 43px Arial, sans-serif';
    context.fillText('GOOD SAMARITAN', canvas.width / 2, 180);
    context.fillText('ACKNOWLEDGEMENT & IMPACT CERTIFICATE', canvas.width / 2, 236);

    let y = 365;
    context.textAlign = 'left';
    context.fillStyle = credentialVerified ? '#047857' : '#b45309';
    context.font = 'bold 23px Arial, sans-serif';
    context.fillText(
      credentialVerified
        ? 'VERIFIED RESPONDER IMPACT'
        : 'RESPONDER IMPACT · VERIFICATION PENDING',
      100,
      y
    );
    context.fillStyle = '#334155';
    context.font = '22px Arial, sans-serif';
    y += 52;
    if (includeName && name.trim()) {
      context.fillStyle = '#0f172a';
      context.font = 'bold 28px Arial, sans-serif';
      context.fillText(name.trim(), 100, y);
      y += 58;
    } else {
      context.fillStyle = '#64748b';
      context.fillText('Responder identity withheld (voluntary).', 100, y);
      y += 58;
    }

    context.fillStyle = '#334155';
    context.font = '23px Arial, sans-serif';
    context.fillText(`Incident ID: ${incident.id}`, 100, y);
    y += 52;
    context.fillText(`Date / Time: ${formattedDate}`, 100, y);
    y += 52;
    context.fillText(
      `Responder tier: ${responderTier || 'Not specified'} · Verification: ${
        credentialVerified ? 'PulseGuard account credential on file' : 'Not confirmed'
      }`,
      100,
      y,
      1180
    );

    context.fillStyle = '#475569';
    context.font = '20px Arial, sans-serif';
    context.textAlign = 'center';
    drawWrappedText(
      context,
      'This acknowledgement recognizes participation in an emergency response. It is not a government certificate or a determination of legal status.',
      110,
      720,
      1180,
      34
    );
    context.fillStyle = '#047857';
    context.font = 'bold 20px Arial, sans-serif';
    context.fillText(
      'PulseGuard AI Civic-Tech Acknowledgement — Aligned with MoHFW Good Samaritan Guidelines (Prototype).',
      canvas.width / 2,
      875,
      1180
    );

    try {
      const link = document.createElement('a');
      link.href = canvas.toDataURL('image/png');
      link.download = `pulseguard-good-samaritan-${incident.id.slice(0, 8)}.png`;
      link.click();
      setNotice('Acknowledgement certificate downloaded.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The certificate PNG could not be downloaded.');
    }
  };

  return (
    <section className="rounded-2xl border border-emerald-500/25 bg-emerald-950/10 p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-bold text-white">
            <Award className="h-4 w-4 text-emerald-300" />
            Good Samaritan Acknowledgement &amp; Impact Certificate
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            A voluntary civic-tech acknowledgement for this accepted or completed response.
          </p>
        </div>
        <span
          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 font-mono text-[10px] font-bold ${
            credentialVerified
              ? 'border-emerald-500/30 bg-emerald-950/40 text-emerald-200'
              : 'border-amber-500/30 bg-amber-950/30 text-amber-200'
          }`}
        >
          <ShieldCheck className="h-3 w-3" />
          {credentialVerified ? 'VERIFIED RESPONDER IMPACT' : 'RESPONDER IMPACT · VERIFICATION PENDING'}
        </span>
      </div>

      <div className="mt-4 grid gap-3 rounded-xl border border-slate-800 bg-slate-950/50 p-4 sm:grid-cols-2">
        <div>
          <div className="text-[10px] font-mono text-slate-500">INCIDENT ID</div>
          <div className="mt-1 break-all font-mono text-xs text-slate-100">{incident.id}</div>
        </div>
        <div>
          <div className="text-[10px] font-mono text-slate-500">RESPONSE DATE / TIME</div>
          <div className="mt-1 text-xs text-slate-100">{formattedDate}</div>
        </div>
      </div>

      <label className="mt-3 flex items-center gap-2 text-xs text-slate-300">
        <input
          type="checkbox"
          checked={includeName}
          onChange={(event) => setIncludeName(event.target.checked)}
          className="h-4 w-4 accent-emerald-500"
        />
        Include responder name (voluntary under MoHFW / MoRTH GSR 594(E); leave unchecked to omit)
      </label>
      {includeName && (
        <div className="mt-2 max-w-md">
          <label htmlFor="certificate-responder-name" className="block text-xs text-slate-400">
            Responder name
          </label>
          <input
            id="certificate-responder-name"
            value={name}
            maxLength={100}
            onChange={(event) => setName(event.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
          />
        </div>
      )}

      <div className="mt-4">
        <button
          type="button"
          onClick={downloadCertificate}
          className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-500"
        >
          <Download className="h-3.5 w-3.5" />
          Download Acknowledgement PNG
        </button>
      </div>
      {notice && <p role="status" className="mt-2 text-xs text-emerald-300">{notice}</p>}
      {error && <p role="alert" className="mt-2 text-xs text-red-300">{error}</p>}
      <p className="mt-3 border-t border-slate-800 pt-3 text-[10px] leading-4 text-slate-500">
        PulseGuard AI Civic-Tech Acknowledgement — Aligned with MoHFW Good Samaritan Guidelines
        (Prototype). This is not an official Government of India certificate; no government emblem
        is used.
      </p>
    </section>
  );
}
