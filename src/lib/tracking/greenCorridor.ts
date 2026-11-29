import type { Incident } from '@/types/pulseguard';

export const GREEN_CORRIDOR_EVENT = 'pulseguard:green-corridor-changed';
const GREEN_CORRIDOR_STORAGE_KEY = 'pulseguard:green-corridor:v1';

export interface GreenCorridorTimelineItem {
  at: string;
  agency: 'System' | '108 Ambulance' | 'Traffic Police' | 'Trauma Center';
  detail: string;
}

export interface GreenCorridorState {
  ambulanceDispatchedAt: string | null;
  ambulanceEtaSeconds: number;
  trafficClearedAt: string | null;
  hospitalPreAlertAt: string | null;
  assignedHospital: string | null;
  timeline: GreenCorridorTimelineItem[];
  updatedAt: string | null;
}

export const EMPTY_GREEN_CORRIDOR_STATE: GreenCorridorState = {
  ambulanceDispatchedAt: null,
  ambulanceEtaSeconds: 360,
  trafficClearedAt: null,
  hospitalPreAlertAt: null,
  assignedHospital: null,
  timeline: [],
  updatedAt: null,
};

function isTimelineItem(value: unknown): value is GreenCorridorTimelineItem {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<GreenCorridorTimelineItem>;
  return (
    typeof item.at === 'string' &&
    typeof item.detail === 'string' &&
    ['System', '108 Ambulance', 'Traffic Police', 'Trauma Center'].includes(
      item.agency as string
    )
  );
}

function sanitizeState(value: unknown): GreenCorridorState | null {
  if (!value || typeof value !== 'object') return null;
  const state = value as Partial<GreenCorridorState>;
  return {
    ambulanceDispatchedAt:
      typeof state.ambulanceDispatchedAt === 'string' ? state.ambulanceDispatchedAt : null,
    ambulanceEtaSeconds:
      typeof state.ambulanceEtaSeconds === 'number' &&
      Number.isFinite(state.ambulanceEtaSeconds)
        ? Math.max(0, Math.min(3600, state.ambulanceEtaSeconds))
        : EMPTY_GREEN_CORRIDOR_STATE.ambulanceEtaSeconds,
    trafficClearedAt: typeof state.trafficClearedAt === 'string' ? state.trafficClearedAt : null,
    hospitalPreAlertAt: typeof state.hospitalPreAlertAt === 'string' ? state.hospitalPreAlertAt : null,
    assignedHospital:
      typeof state.assignedHospital === 'string' ? state.assignedHospital.slice(0, 100) : null,
    timeline: Array.isArray(state.timeline) ? state.timeline.filter(isTimelineItem).slice(-20) : [],
    updatedAt: typeof state.updatedAt === 'string' ? state.updatedAt : null,
  };
}

function readLocalStates(): Record<string, GreenCorridorState> {
  if (typeof window === 'undefined') return {};
  try {
    const stored = window.localStorage.getItem(GREEN_CORRIDOR_STORAGE_KEY);
    if (!stored) return {};
    const parsed: unknown = JSON.parse(stored);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).flatMap(([id, value]) => {
        const state = sanitizeState(value);
        return state ? [[id, state]] : [];
      })
    );
  } catch {
    return {};
  }
}

export function getGreenCorridorState(incident: Incident): GreenCorridorState {
  const notes = incident.triage_notes as Record<string, unknown> | null;
  const persisted = sanitizeState(notes?.greenCorridor);
  const local = readLocalStates()[incident.id];
  if (persisted && local) {
    const persistedAt = persisted.updatedAt ? Date.parse(persisted.updatedAt) : 0;
    const localAt = local.updatedAt ? Date.parse(local.updatedAt) : 0;
    return localAt > persistedAt ? local : persisted;
  }
  return local || persisted || EMPTY_GREEN_CORRIDOR_STATE;
}

export function saveLocalGreenCorridorState(incidentId: string, state: GreenCorridorState): void {
  if (typeof window === 'undefined') return;
  const states = readLocalStates();
  states[incidentId] = state;
  window.localStorage.setItem(GREEN_CORRIDOR_STORAGE_KEY, JSON.stringify(states));
  window.dispatchEvent(new Event(GREEN_CORRIDOR_EVENT));
}

export function subscribeGreenCorridor(callback: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  window.addEventListener(GREEN_CORRIDOR_EVENT, callback);
  window.addEventListener('storage', callback);
  return () => {
    window.removeEventListener(GREEN_CORRIDOR_EVENT, callback);
    window.removeEventListener('storage', callback);
  };
}

export function mergeGreenCorridorIntoNotes(
  existing: Incident['triage_notes'],
  state: GreenCorridorState
): Record<string, unknown> {
  return {
    ...(existing || {}),
    greenCorridor: state,
  };
}
