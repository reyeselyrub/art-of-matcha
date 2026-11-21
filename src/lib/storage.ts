/** Storage helpers that never throw (private mode, quota, disabled storage). */

export function readJSON<T = unknown>(storage: Storage | undefined, key: string): T | null {
  try {
    const raw = storage?.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export function writeJSON(storage: Storage | undefined, key: string, value: unknown): void {
  try {
    storage?.setItem(key, JSON.stringify(value));
  } catch {
    /* ignore — the app keeps working from memory */
  }
}

export function removeKey(storage: Storage | undefined, key: string): void {
  try {
    storage?.removeItem(key);
  } catch {
    /* ignore */
  }
}

export const local = (): Storage | undefined => (typeof window !== 'undefined' ? safe(() => window.localStorage) : undefined);
export const session = (): Storage | undefined => (typeof window !== 'undefined' ? safe(() => window.sessionStorage) : undefined);

function safe<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch {
    return undefined;
  }
}
