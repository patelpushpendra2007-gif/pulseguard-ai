'use client';

import { useSyncExternalStore } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import {
  isDemoEvaluatorEnabled,
  setDemoEvaluatorEnabled,
  subscribeDemoEvaluatorMode,
} from '@/lib/demo/evaluatorMode';

interface DemoEvaluatorToggleProps {
  compact?: boolean;
  onEnabled?: () => void;
}

export default function DemoEvaluatorToggle({
  compact = false,
  onEnabled,
}: DemoEvaluatorToggleProps) {
  const enabled = useSyncExternalStore(
    subscribeDemoEvaluatorMode,
    isDemoEvaluatorEnabled,
    () => false
  );

  const toggle = () => {
    const nextEnabled = !enabled;
    setDemoEvaluatorEnabled(nextEnabled);
    if (nextEnabled) onEnabled?.();
  };

  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      onClick={toggle}
      className={`inline-flex items-center gap-1.5 rounded-lg border font-semibold transition ${
        compact ? 'px-2.5 py-1.5 text-[11px]' : 'px-3 py-2 text-xs'
      } ${
        enabled
          ? 'border-amber-400/50 bg-amber-950/40 text-amber-100'
          : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-amber-500/40'
      }`}
    >
      {enabled ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
      <span>{compact ? 'Evaluator' : 'Demo Evaluator Mode (All Portals A–E)'}</span>
      <span className="font-mono text-[9px] uppercase opacity-70">{enabled ? 'On' : 'Off'}</span>
    </button>
  );
}
