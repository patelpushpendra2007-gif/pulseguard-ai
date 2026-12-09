// Fixed responder rows used by Demo Evaluator Mode. They live in the real `responders`
// table, so dispatch must keep demo alerts and real alerts apart: demo alerts only reach
// these units, and real alerts never do.
export const DEMO_RESPONDERS = [
  { id: 'd3d30000-0000-4000-8000-000000000101', name: 'Demo City Hospital', type: 'hospital', distanceKm: 0.45, bearing: 0 },
  { id: 'd3d30000-0000-4000-8000-000000000102', name: 'Demo Police PCR Unit', type: 'police', distanceKm: 0.85, bearing: 90 },
  { id: 'd3d30000-0000-4000-8000-000000000103', name: 'Demo Ambulance 108', type: 'ambulance', distanceKm: 1.3, bearing: 180 },
  { id: 'd3d30000-0000-4000-8000-000000000104', name: 'Demo On-Call Doctor', type: 'doctor', distanceKm: 1.75, bearing: 270 },
] as const;

const DEMO_RESPONDER_IDS: ReadonlySet<string> = new Set(DEMO_RESPONDERS.map((unit) => unit.id));

export function isDemoResponderId(id: string): boolean {
  return DEMO_RESPONDER_IDS.has(id);
}
