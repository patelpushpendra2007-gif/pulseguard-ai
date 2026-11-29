export const EVALUATOR_MODE_KEY = 'pulseguard:demo-evaluator:v1';
export const EVALUATOR_MODE_EVENT = 'pulseguard:demo-evaluator-changed';
const EVALUATOR_MODE_COOKIE = 'pulseguard_demo_evaluator';

export function isDemoEvaluatorEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const stored = window.localStorage.getItem(EVALUATOR_MODE_KEY);
    if (stored === 'enabled') return true;
    if (stored === 'disabled') return false;
  } catch {
    // The preference cookie remains available if localStorage is blocked.
  }
  return document.cookie
    .split(';')
    .some((value) => value.trim() === `${EVALUATOR_MODE_COOKIE}=1`);
}

export function setDemoEvaluatorEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(EVALUATOR_MODE_KEY, enabled ? 'enabled' : 'disabled');
  } catch {
    // Persist the non-authoritative UI preference in a regular browser cookie.
  }
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${EVALUATOR_MODE_COOKIE}=${enabled ? '1' : '0'}; Max-Age=604800; Path=/; SameSite=Lax${secure}`;
  window.dispatchEvent(new Event(EVALUATOR_MODE_EVENT));
}

export function subscribeDemoEvaluatorMode(callback: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  window.addEventListener(EVALUATOR_MODE_EVENT, callback);
  window.addEventListener('storage', callback);
  return () => {
    window.removeEventListener(EVALUATOR_MODE_EVENT, callback);
    window.removeEventListener('storage', callback);
  };
}
