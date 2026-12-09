'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, HeartPulse, Save, ShieldCheck } from 'lucide-react';
import { QRCodeCanvas } from 'qrcode.react';
import type { BloodGroup } from '@/types/pulseguard';
import {
  LOCAL_DATA_ERASED_EVENT,
  MEDICAL_QR_PROFILE_STORAGE_KEY,
} from '@/lib/privacy/localMedicalProfile';

export interface MedicalQrProfileValues {
  bloodGroup: BloodGroup | '';
  allergies: string;
  chronicConditions: string;
  icePhone: string;
  abhaId: string;
}

interface MedicalQrCardProps {
  /** Saved profile values ('' = cleared). null = no profile value; use the local copy. */
  bloodGroup: BloodGroup | '' | null;
  allergies: string | null;
  chronicConditions: string | null;
  icePhone: string | null;
  onSave: (values: MedicalQrProfileValues) => Promise<void>;
}

const EMPTY_PROFILE: MedicalQrProfileValues = {
  bloodGroup: '',
  allergies: '',
  chronicConditions: '',
  icePhone: '',
  abhaId: '',
};

const BLOOD_GROUPS: BloodGroup[] = ['O+', 'O-', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-'];

function readLocalProfile(): MedicalQrProfileValues {
  const raw = window.localStorage.getItem(MEDICAL_QR_PROFILE_STORAGE_KEY);
  if (!raw) return EMPTY_PROFILE;
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null) return EMPTY_PROFILE;
  const record = parsed as Record<string, unknown>;
  const bloodGroup =
    typeof record.bloodGroup === 'string' &&
    BLOOD_GROUPS.includes(record.bloodGroup as BloodGroup)
      ? (record.bloodGroup as BloodGroup)
      : '';
  return {
    bloodGroup,
    allergies: typeof record.allergies === 'string' ? record.allergies : '',
    chronicConditions: typeof record.chronicConditions === 'string' ? record.chronicConditions : '',
    icePhone: typeof record.icePhone === 'string' ? record.icePhone : '',
    abhaId:
      typeof record.abhaId === 'string' && /^\d{0,14}$/.test(record.abhaId)
        ? record.abhaId
        : '',
  };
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

export default function MedicalQrCard({
  bloodGroup,
  allergies,
  chronicConditions,
  icePhone,
  onSave,
}: MedicalQrCardProps) {
  const [values, setValues] = useState<MedicalQrProfileValues>(EMPTY_PROFILE);
  const [hydrated, setHydrated] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const qrCanvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const hydrateTimer = window.setTimeout(() => {
      let localValues = EMPTY_PROFILE;
      let localReadError: string | null = null;
      try {
        localValues = readLocalProfile();
      } catch {
        localReadError = 'Local fallback could not be read; current profile values are shown.';
      }
      // Props are the saved profile values: '' means the field was cleared and must stay
      // cleared; only null (no profile value available) falls back to this device's copy.
      setValues({
        bloodGroup: bloodGroup ?? localValues.bloodGroup,
        allergies: allergies ?? localValues.allergies,
        chronicConditions: chronicConditions ?? localValues.chronicConditions,
        icePhone: icePhone ?? localValues.icePhone,
        abhaId: localValues.abhaId,
      });
      setHydrated(true);
      if (localReadError) setNotice(localReadError);
    }, 0);
    return () => window.clearTimeout(hydrateTimer);
  }, [allergies, bloodGroup, chronicConditions, icePhone]);

  useEffect(() => {
    const eraseLocalProfile = () => {
      setValues(EMPTY_PROFILE);
      setNotice('Locally saved medical-card data was erased.');
    };
    window.addEventListener(LOCAL_DATA_ERASED_EVENT, eraseLocalProfile);
    return () => window.removeEventListener(LOCAL_DATA_ERASED_EVENT, eraseLocalProfile);
  }, []);

  const qrPayload = useMemo(() => {
    const fields = [
      ['BG', values.bloodGroup || 'NA'],
      ['ALG', values.allergies || 'NA'],
      ['CHR', values.chronicConditions || 'NA'],
      ['ICE', values.icePhone || 'NA'],
      ['ABHA', values.abhaId || 'NA'],
    ];
    return `PGMED1|${fields.map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join('|')}`;
  }, [values]);

  const saveProfile = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setNotice(null);
    setError(null);
    if (!hydrated) return;
    if (values.abhaId && !/^\d{14}$/.test(values.abhaId)) {
      setError('ABHA ID must contain exactly 14 digits, or be left blank.');
      return;
    }

    let localSaveError: string | null = null;
    try {
      window.localStorage.setItem(MEDICAL_QR_PROFILE_STORAGE_KEY, JSON.stringify(values));
    } catch (reason) {
      localSaveError =
        reason instanceof Error ? reason.message : 'Local fallback could not be saved.';
    }

    setSaving(true);
    try {
      await onSave(values);
      setNotice(
        localSaveError
          ? `Profile saved to your PulseGuard account. Local fallback unavailable: ${localSaveError}`
          : 'Medical profile saved. ABHA ID is stored on this device only.'
      );
    } catch (reason) {
      setError(
        [
          'Could not save profile to your PulseGuard account.',
          localSaveError
            ? `Local fallback also failed: ${localSaveError}`
            : 'Your current edits are retained on this device.',
          reason instanceof Error ? reason.message : null,
        ]
          .filter(Boolean)
          .join(' ')
      );
    } finally {
      setSaving(false);
    }
  };

  const downloadWallpaper = () => {
    setError(null);
    const qrCanvas = qrCanvasRef.current;
    if (!qrCanvas) {
      setError('The QR code is not ready yet. Try again in a moment.');
      return;
    }

    const canvas = document.createElement('canvas');
    canvas.width = 1080;
    canvas.height = 1920;
    const context = canvas.getContext('2d');
    if (!context) {
      setError('This browser could not create the wallpaper image.');
      return;
    }

    context.fillStyle = '#f8fafc';
    context.fillRect(0, 0, canvas.width, canvas.height);
    const header = context.createLinearGradient(0, 0, canvas.width, 290);
    header.addColorStop(0, '#07111f');
    header.addColorStop(1, '#123b32');
    context.fillStyle = header;
    context.fillRect(0, 0, canvas.width, 290);
    context.fillStyle = '#ef4444';
    context.fillRect(0, 286, canvas.width, 8);

    context.fillStyle = '#a7f3d0';
    context.font = 'bold 26px Arial, sans-serif';
    context.fillText('PULSEGUARD AI · EMERGENCY MEDICAL CARD', 72, 86);
    context.fillStyle = '#ffffff';
    context.font = 'bold 52px Arial, sans-serif';
    context.fillText('IN CASE OF EMERGENCY', 72, 166);
    context.font = '24px Arial, sans-serif';
    context.fillText('Scan for essential medical information', 72, 218);

    const rows = [
      ['BLOOD GROUP', values.bloodGroup || 'Not provided'],
      ['ALLERGIES', values.allergies || 'Not provided'],
      ['CHRONIC CONDITIONS', values.chronicConditions || 'Not provided'],
      ['ICE PHONE', values.icePhone || 'Not provided'],
      ['ABHA ID', values.abhaId || 'Not provided'],
    ];
    let y = 380;
    rows.forEach(([label, value]) => {
      context.fillStyle = '#475569';
      context.font = 'bold 22px Arial, sans-serif';
      context.fillText(label, 72, y);
      y += 42;
      context.fillStyle = '#0f172a';
      context.font = '30px Arial, sans-serif';
      y = drawWrappedText(context, value, 72, y, 920, 42) + 32;
    });

    const qrSize = 330;
    const qrX = (canvas.width - qrSize) / 2;
    const qrY = Math.max(y + 20, 1310);
    context.fillStyle = '#ffffff';
    context.fillRect(qrX - 24, qrY - 24, qrSize + 48, qrSize + 48);
    context.strokeStyle = '#cbd5e1';
    context.lineWidth = 3;
    context.strokeRect(qrX - 24, qrY - 24, qrSize + 48, qrSize + 48);
    context.drawImage(qrCanvas, qrX, qrY, qrSize, qrSize);
    context.fillStyle = '#334155';
    context.font = '20px Arial, sans-serif';
    context.textAlign = 'center';
    context.fillText('Keep visible on your lock screen for emergency responders', canvas.width / 2, qrY + qrSize + 72);
    context.fillText('QR contains only the medical fields shown on this card; no auth tokens.', canvas.width / 2, qrY + qrSize + 108);
    context.textAlign = 'start';

    try {
      const link = document.createElement('a');
      link.href = canvas.toDataURL('image/png');
      link.download = 'pulseguard-lock-screen-medical-card.png';
      link.click();
      setNotice('Wallpaper card downloaded. Set the PNG as your lock-screen wallpaper.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The wallpaper PNG could not be downloaded.');
    }
  };

  const updateValue = <K extends keyof MedicalQrProfileValues>(
    key: K,
    value: MedicalQrProfileValues[K]
  ) => {
    setValues((current) => ({ ...current, [key]: value }));
  };

  return (
    <section className="rounded-2xl border border-slate-800 bg-[#0B1120] p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 font-mono text-xs text-emerald-300">
            <HeartPulse className="h-4 w-4" />
            CITIZEN MEDICAL QR · LOCK-SCREEN EMERGENCY CARD
          </div>
          <h2 className="mt-1 text-base font-bold text-white">Emergency Medical Profile</h2>
          <p className="mt-1 text-xs leading-5 text-slate-400">
            QR is plain text for quick emergency access. It contains no account credentials or
            authentication tokens.
          </p>
        </div>
        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-950/30 px-2.5 py-1 font-mono text-[10px] text-emerald-200">
          <ShieldCheck className="h-3 w-3" />
          TOKEN-FREE
        </span>
      </div>

      <div className="mt-4 grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(280px,0.8fr)]">
        <form onSubmit={saveProfile} className="grid gap-3 sm:grid-cols-2">
          <fieldset disabled={!hydrated || saving} className="contents">
            <div>
              <label htmlFor="qr-blood-group" className="block text-xs text-slate-300">
                Blood Group
              </label>
              <select
                id="qr-blood-group"
                value={values.bloodGroup}
                onChange={(event) => updateValue('bloodGroup', event.target.value as BloodGroup | '')}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
              >
                <option value="">Not provided</option>
                {BLOOD_GROUPS.map((group) => (
                  <option key={group} value={group}>{group}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="qr-ice-phone" className="block text-xs text-slate-300">
                ICE Phone Number
              </label>
              <input
                id="qr-ice-phone"
                type="tel"
                autoComplete="tel"
                value={values.icePhone}
                onChange={(event) => updateValue('icePhone', event.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="qr-allergies" className="block text-xs text-slate-300">
                Allergies
              </label>
              <input
                id="qr-allergies"
                value={values.allergies}
                onChange={(event) => updateValue('allergies', event.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="qr-chronic-conditions" className="block text-xs text-slate-300">
                Chronic Conditions
              </label>
              <textarea
                id="qr-chronic-conditions"
                rows={2}
                value={values.chronicConditions}
                onChange={(event) => updateValue('chronicConditions', event.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="qr-abha-id" className="block text-xs text-slate-300">
                ABHA ID <span className="text-slate-500">(optional, 14 digits)</span>
              </label>
              <input
                id="qr-abha-id"
                inputMode="numeric"
                maxLength={14}
                value={values.abhaId}
                onChange={(event) =>
                  updateValue('abhaId', event.target.value.replace(/\D/g, '').slice(0, 14))
                }
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
              />
              <p className="mt-1 text-[10px] text-slate-500">
                Stored on this device only; the current profile schema has no ABHA ID field.
              </p>
            </div>
          </fieldset>

          <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
            <button
              type="submit"
              disabled={!hydrated || saving}
              className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              {saving ? 'Saving…' : 'Save Medical Profile'}
            </button>
            <button
              type="button"
              onClick={downloadWallpaper}
              disabled={!hydrated}
              className="inline-flex items-center gap-2 rounded-lg border border-cyan-500/40 bg-cyan-950/30 px-3 py-2 text-xs font-semibold text-cyan-100 hover:bg-cyan-900/40 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              Download Wallpaper Card (PNG)
            </button>
          </div>
          {notice && (
            <p role="status" className="text-xs text-emerald-300 sm:col-span-2">{notice}</p>
          )}
          {error && (
            <p role="alert" className="text-xs text-red-300 sm:col-span-2">{error}</p>
          )}
        </form>

        <div className="rounded-xl border border-slate-700 bg-slate-950/60 p-3">
          <div className="mb-2 text-[10px] font-bold uppercase tracking-wide text-slate-400">
            Lock-Screen Emergency Card Preview
          </div>
          <div className="rounded-xl border border-slate-300 bg-white p-3 text-slate-950 shadow-lg">
            <div className="rounded-lg bg-[#0b1120] p-3 text-white">
              <div className="font-mono text-[9px] font-bold tracking-wider text-emerald-200">
                PULSEGUARD AI · EMERGENCY
              </div>
              <div className="mt-1 text-sm font-extrabold">MEDICAL CARD</div>
            </div>
            <div className="mt-3 flex items-center justify-between gap-3">
              <div className="min-w-0 space-y-1.5 text-[10px]">
                <p><strong>Blood:</strong> {values.bloodGroup || 'Not provided'}</p>
                <p className="break-words"><strong>Allergies:</strong> {values.allergies || 'Not provided'}</p>
                <p className="break-words"><strong>Conditions:</strong> {values.chronicConditions || 'Not provided'}</p>
                <p className="break-words"><strong>ICE:</strong> {values.icePhone || 'Not provided'}</p>
                {values.abhaId && <p><strong>ABHA:</strong> {values.abhaId}</p>}
              </div>
              <QRCodeCanvas
                ref={qrCanvasRef}
                value={qrPayload}
                size={148}
                level="M"
                includeMargin
                bgColor="#ffffff"
                fgColor="#05080f"
                aria-label="Scannable emergency medical profile QR code"
              />
            </div>
          </div>
          <p className="mt-2 text-[10px] leading-4 text-slate-500">
            Download and set the PNG as your phone wallpaper. Keep visible medical details limited
            to what you are comfortable sharing.
          </p>
        </div>
      </div>
    </section>
  );
}
