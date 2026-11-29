'use client';

interface DemoEvaluatorBadgeProps {
  active: boolean;
}

export default function DemoEvaluatorBadge({ active }: DemoEvaluatorBadgeProps) {
  if (!active) return null;
  return (
    <span className="inline-flex max-w-full rounded-lg border border-amber-500/30 bg-amber-950/30 px-2.5 py-1 font-mono text-[10px] leading-4 text-amber-100">
      Production: Admin-Provisioned RBAC • Active: Demo Evaluator Preview
    </span>
  );
}
