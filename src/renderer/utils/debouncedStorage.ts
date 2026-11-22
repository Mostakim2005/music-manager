//

import { debounce } from 'lodash';

const pendingWrites = new Map<string, string>();

const safeSetItem = (key: string, value: string): boolean => {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (error) {
    console.error(
      `[debouncedStorage] localStorage write failed, key=${key} (quota likely exceeded):`,
      error
    );
    return false;
  }
};

const flushPendingWrites = () => {
  for (const [key, value] of Array.from(pendingWrites.entries())) {
    if (safeSetItem(key, value)) {
      pendingWrites.delete(key);
    }
  }
};

const debouncedFlush = debounce(flushPendingWrites, 2000);

/**
 *
 */
export const debouncedLocalStorage = {
  getItem: (key: string) =>
    pendingWrites.has(key) ? pendingWrites.get(key)! : localStorage.getItem(key),
  setItem: (key: string, value: string) => {
    pendingWrites.set(key, value);
    debouncedFlush();
  },
  removeItem: (key: string) => {
    pendingWrites.delete(key);
    localStorage.removeItem(key);
  }
};

/**
 */
export const flushDebouncedStorage = () => {
  debouncedFlush.cancel();
  flushPendingWrites();
};

if (typeof window !== 'undefined') {
  if (typeof window.addEventListener === 'function') {
    window.addEventListener('beforeunload', flushDebouncedStorage);
    window.addEventListener('pagehide', flushDebouncedStorage);
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushDebouncedStorage();
      }
    });
  }
}
