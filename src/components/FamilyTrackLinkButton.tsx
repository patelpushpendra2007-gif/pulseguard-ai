'use client';

import { useState } from 'react';
import { ClipboardCopy, Check } from 'lucide-react';

interface FamilyTrackLinkButtonProps {
  incidentId: string;
  compact?: boolean;
}

export default function FamilyTrackLinkButton({
  incidentId,
  compact = false,
}: FamilyTrackLinkButtonProps) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const copyLink = async () => {
    setCopied(false);
    setError(null);
    const url = `${window.location.origin}/track/${encodeURIComponent(incidentId)}`;
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('Clipboard access is unavailable in this browser.');
      }
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not copy the tracking link.');
    }
  };

  return (
    <div>
      <button
        type="button"
        onClick={() => void copyLink()}
        className={`inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-950/30 font-semibold text-cyan-100 hover:bg-cyan-900/40 ${
          compact ? 'px-2.5 py-1.5 text-[11px]' : 'px-3 py-2 text-xs'
        }`}
      >
        {copied ? <Check className="h-3.5 w-3.5" /> : <ClipboardCopy className="h-3.5 w-3.5" />}
        {copied ? 'Link Copied' : 'Copy Family Track Link'}
      </button>
      {error && <p role="status" className="mt-1 text-[10px] text-red-300">{error}</p>}
    </div>
  );
}
