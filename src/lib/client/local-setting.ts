/**
 * A small setting remembered on this device (localStorage), read with
 * `useSyncExternalStore(setting.subscribe, setting.snapshot, () => null)`.
 * If storage is blocked the value still lasts until the page is reloaded.
 */
export type LocalSetting = {
  subscribe: (onChange: () => void) => () => void;
  /** The stored string, or null when nothing was chosen yet. */
  snapshot: () => string | null;
  write: (value: string) => void;
};

export function createLocalSetting(key: string): LocalSetting {
  const listeners = new Set<() => void>();
  /** The last choice, used while storage refuses to keep it. */
  let fallback: string | null = null;
  let blocked = false;
  return {
    subscribe(onChange) {
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
      };
    },
    snapshot() {
      if (blocked) return fallback;
      try {
        return localStorage.getItem(key);
      } catch {
        return fallback;
      }
    },
    write(value) {
      fallback = value;
      try {
        localStorage.setItem(key, value);
        blocked = false;
      } catch {
        // Storage blocked or full: the choice lasts until the page is reloaded.
        blocked = true;
      }
      listeners.forEach((fn) => fn());
    },
  };
}
