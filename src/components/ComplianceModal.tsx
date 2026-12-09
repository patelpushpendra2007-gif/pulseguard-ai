'use client';

import { useState } from 'react';
import { AlertTriangle, CheckCircle2, ShieldCheck, X } from 'lucide-react';
import { isEvaluatorProfileId } from '@/hooks/useSupabaseProfile';
import { getSupabaseBrowserClient } from '@/lib/supabase/client';
import { eraseOfflineOutboxLocal } from '@/lib/offline/outbox';
import {
  LOCAL_DATA_ERASED_EVENT,
  MEDICAL_QR_PROFILE_STORAGE_KEY,
} from '@/lib/privacy/localMedicalProfile';
import type { Profile } from '@/types/pulseguard';

interface ComplianceModalProps {
  profile: Profile;
  onClose: () => void;
}

export default function ComplianceModal({ profile, onClose }: ComplianceModalProps) {
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const withdrawConsentAndEraseLocalData = async () => {
    setWorking(true);
    setMessage(null);
    setError(null);

    // Demo Evaluator access swaps in a synthetic profile that has no Supabase row; leave
    // the real device data and server records alone.
    if (isEvaluatorProfileId(profile.id)) {
      setError(
        'This is a synthetic Demo Evaluator identity, so consent is not stored in Supabase and nothing was changed. Sign in with your own account to manage consent.'
      );
      setWorking(false);
      return;
    }

    try {
      let localEraseError: string | null = null;
      try {
        await eraseOfflineOutboxLocal();
      } catch (reason) {
        localEraseError =
          reason instanceof Error ? reason.message : 'Local offline data could not be erased.';
      }
      try {
        window.localStorage.removeItem(MEDICAL_QR_PROFILE_STORAGE_KEY);
        window.dispatchEvent(new Event(LOCAL_DATA_ERASED_EVENT));
      } catch (reason) {
        localEraseError = [
          localEraseError,
          reason instanceof Error ? reason.message : 'Local medical-card data could not be erased.',
        ]
          .filter(Boolean)
          .join(' ');
      }

      const supabase = getSupabaseBrowserClient();
      if (!supabase) {
        setError(
          [
            'Local cleanup was attempted, but consent could not be updated because Supabase is unavailable.',
            localEraseError,
          ]
            .filter(Boolean)
            .join(' ')
        );
        return;
      }

      const { data: updatedRows, error: consentError } = await supabase
        .from('profiles')
        .update({ dpdp_consent_granted: false, dpdp_consent_at: null })
        .eq('id', profile.id)
        .select('id');

      // RLS or a missing row makes the update match nothing without returning an error.
      if (consentError || !updatedRows?.length) {
        setError(
          [
            consentError
              ? `Consent could not be updated: ${consentError.message}`
              : 'Consent could not be updated: no profile record matching your signed-in account was found.',
            localEraseError ? `Local cleanup also failed: ${localEraseError}` : null,
          ]
            .filter(Boolean)
            .join(' ')
        );
        return;
      }

      const actionLogs = [
        'MEDICAL_PROFILE_DISPATCH',
        'VOICE_RAM_SAFEWORD',
        'BIOMETRIC_PPG_PROCESSING',
        'EMERGENCY_LOCATION_SHARING',
      ].map((consentScope) => ({
        user_id: profile.id,
        consent_scope: consentScope,
        action: 'REVOKED',
        purpose_description: 'User withdrew consent through the PulseGuard privacy center.',
      }));
      actionLogs.push({
        user_id: profile.id,
        consent_scope: 'ALL_SERVICES_DATA_ERASURE',
        action: 'ERASED',
        purpose_description:
          'Local offline SOS queue cleared; encrypted incident records and required audit history retained.',
      });

      const { error: auditError } = await supabase.from('dpdp_consent_logs').insert(actionLogs);
      if (auditError) {
        setError(
          [
            `Consent was withdrawn, but the audit event could not be recorded: ${auditError.message}`,
            localEraseError ? `Local cleanup also failed: ${localEraseError}` : null,
          ]
            .filter(Boolean)
            .join(' ')
        );
        return;
      }

      setMessage(
        localEraseError
          ? `Consent was withdrawn. Local queue cleanup needs attention: ${localEraseError}`
          : 'Consent was withdrawn; the local offline SOS queue and medical-card fallback were erased. Server profile, incident, and audit records are retained.'
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Privacy action could not be completed.');
    } finally {
      setWorking(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !working) onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="privacy-center-title"
        className="w-full max-w-2xl rounded-2xl border border-slate-700 bg-[#0B1120] p-5 shadow-2xl sm:p-6"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 font-mono text-[11px] font-semibold text-emerald-300">
              <ShieldCheck className="h-4 w-4" />
              DPDP RULES 2025 · CONSENT &amp; PRIVACY CENTER
            </div>
            <h2 id="privacy-center-title" className="mt-2 text-lg font-bold text-white">
              Your emergency data and choices
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={working}
            aria-label="Close privacy center"
            className="rounded-lg border border-slate-700 p-2 text-slate-400 hover:text-white disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 space-y-3 text-sm leading-6 text-slate-300">
          <p>
            During an emergency, PulseGuard may use a coarse location GeoHash, the SOS trigger, and
            relevant vital readings to route help and support responders. These details are used
            only for emergency response, safety, and necessary audit purposes.
          </p>
          <p>
            When an incident closes, the in-memory session key is cleared and the ephemeral key is
            revoked. Encrypted incident records and required audit history may remain on the server;
            closure does not automatically delete those records.
          </p>
          <p>
            You can withdraw consent and clear the local offline SOS queue below. This does not
            cancel an active emergency or erase server-side profile, incident, or audit records.
            The action also clears the locally saved medical-card fallback and any unsent offline
            SOS packets.
          </p>
        </div>

        {message && (
          <div
            role="status"
            className="mt-4 flex gap-2 rounded-xl border border-emerald-500/30 bg-emerald-950/30 p-3 text-xs leading-5 text-emerald-200"
          >
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            {message}
          </div>
        )}
        {error && (
          <div
            role="alert"
            className="mt-4 flex gap-2 rounded-xl border border-red-500/30 bg-red-950/30 p-3 text-xs leading-5 text-red-200"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            {error}
          </div>
        )}

        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={working}
            className="rounded-lg border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-300 hover:bg-slate-800 disabled:opacity-50"
          >
            Close
          </button>
          <button
            type="button"
            onClick={() => void withdrawConsentAndEraseLocalData()}
            disabled={working}
            className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs font-semibold text-red-200 hover:bg-red-500/20 disabled:opacity-50"
          >
            {working ? 'Processing…' : 'Withdraw Consent / Erase Local Data'}
          </button>
        </div>
      </section>
    </div>
  );
}
