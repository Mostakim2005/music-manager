import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AudioDspGraph, createDefaultEqBands } from '../src/renderer/services/audioDspGraph';
import {
  DEVICE_EQ_PROFILES_STORAGE_KEY,
  applyProfileForOutputDevice,
  deleteDeviceEqProfile,
  getDeviceEqProfile,
  listDeviceEqProfiles,
  saveDeviceEqProfile
} from '../src/renderer/services/deviceEqProfiles';
import { hasHangul, romanizeHangul } from '../src/shared/romanizerExtra';

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => store.clear()
  };
}

describe('Namida Phase A3: Korean Hangul Romanization', () => {
  it('romanizes Hangul syllables via algorithmic Unicode decomposition', () => {
    // Annyeonghaseyo (\uC548\uB155\uD558\uC138\uC694)
    expect(romanizeHangul('\uC548\uB155\uD558\uC138\uC694')).toBe('annyeonghaseyo');
    // Saranghae (\uC0AC\uB791\uD574)
    expect(romanizeHangul('\uC0AC\uB791\uD574')).toBe('saranghae');
    // Seoul (\uC11C\uC6B8) & Busan (\uBD80\uC0B0)
    expect(romanizeHangul('\uC11C\uC6B8 \uBD80\uC0B0')).toBe('seoul busan');
    // Bangtansonyeondan (\uBC29\uD0C4\uC18C\uB144\uB2E8)
    expect(romanizeHangul('\uBC29\uD0C4\uC18C\uB144\uB2E8')).toBe('bangtansonyeondan');
  });

  it('preserves non-Hangul text, punctuation, and handles empty input', () => {
    expect(romanizeHangul('')).toBe('');
    expect(romanizeHangul('Hello, World! 123')).toBe('Hello, World! 123');
    expect(romanizeHangul('Track 01: \uC0AC\uB791\uD574 (Live)')).toBe(
      'Track 01: saranghae (Live)'
    );
  });

  it('detects Hangul presence accurately with hasHangul', () => {
    expect(hasHangul('')).toBe(false);
    expect(hasHangul('English Lyrics 2026')).toBe(false);
    expect(hasHangul('\uC548\uB155')).toBe(true);
    expect(hasHangul('Mix \uC0AC\uB791')).toBe(true);
  });
});

describe('Namida Phase A3: Per-Device EQ Profiles', () => {
  const origLocalStorage = globalThis.localStorage;

  beforeEach(() => {
    (globalThis as any).localStorage = createMemoryStorage();
  });

  afterEach(() => {
    (globalThis as any).localStorage = origLocalStorage;
    vi.restoreAllMocks();
  });

  it('supports save, load, list, update, and delete round-trip in localStorage', () => {
    expect(listDeviceEqProfiles()).toEqual([]);
    expect(getDeviceEqProfile('usb-dac-1')).toBeNull();

    const customBands = createDefaultEqBands();
    customBands[0].gain = 4.5;
    customBands[9].gain = -2.0;

    const saved = saveDeviceEqProfile('usb-dac-1', 'Sennheiser HD 600', {
      eqEnabled: true,
      preampDb: -4.5,
      bands: customBands,
      mono: false
    });

    expect(saved.outputDeviceId).toBe('usb-dac-1');
    expect(saved.profileName).toBe('Sennheiser HD 600');
    expect(saved.preampDb).toBe(-4.5);
    expect(saved.bands[0].gain).toBe(4.5);
    expect(saved.bands[9].gain).toBe(-2.0);
    expect(saved.mono).toBe(false);

    // Persisted under the expected localStorage key
    const rawStored = globalThis.localStorage.getItem(DEVICE_EQ_PROFILES_STORAGE_KEY);
    expect(rawStored).not.toBeNull();
    const parsed = JSON.parse(rawStored!);
    expect(parsed['usb-dac-1'].profileName).toBe('Sennheiser HD 600');

    // Load returns an isolated clone
    const loaded = getDeviceEqProfile('usb-dac-1');
    expect(loaded).not.toBeNull();
    expect(loaded!.preampDb).toBe(-4.5);
    loaded!.bands[0].gain = 99;
    expect(getDeviceEqProfile('usb-dac-1')!.bands[0].gain).toBe(4.5);

    // Save a second profile and list both
    saveDeviceEqProfile('bt-earbuds-2', 'Moondrop Aria', {
      eqEnabled: true,
      preampDb: -2.0,
      bands: [
        { frequency: 105, gain: 3.0, q: 0.71, type: 'lowshelf' },
        { frequency: 3000, gain: -1.5, q: 1.8, type: 'peaking' }
      ],
      mono: true
    });

    const all = listDeviceEqProfiles();
    expect(all).toHaveLength(2);
    expect(all.map((p) => p.outputDeviceId).sort()).toEqual(['bt-earbuds-2', 'usb-dac-1']);

    // Delete round-trip
    expect(deleteDeviceEqProfile('usb-dac-1')).toBe(true);
    expect(deleteDeviceEqProfile('usb-dac-1')).toBe(false);
    expect(getDeviceEqProfile('usb-dac-1')).toBeNull();
    expect(listDeviceEqProfiles()).toHaveLength(1);
  });

  it('applies a saved device profile directly onto AudioDspGraph', () => {
    const graph = new AudioDspGraph();
    const parametricBands = [
      { frequency: 80, gain: 5.0, q: 0.71, type: 'lowshelf' as const },
      { frequency: 2500, gain: -3.2, q: 2.0, type: 'peaking' as const }
    ];

    saveDeviceEqProfile('studio-monitors', 'Studio Reference', {
      eqEnabled: true,
      preampDb: -5.0,
      bands: parametricBands,
      mono: true
    });

    const applied = applyProfileForOutputDevice('studio-monitors', graph);
    expect(applied).not.toBeNull();
    expect(applied!.profileName).toBe('Studio Reference');

    const state = graph.getState();
    expect(state.eqEnabled).toBe(true);
    expect(state.preampDb).toBe(-5.0);
    expect(state.mono).toBe(true);
    expect(state.bands).toEqual(parametricBands);

    // Unknown device returns null and leaves DSP state unchanged
    expect(applyProfileForOutputDevice('unknown-device', graph)).toBeNull();
    expect(graph.getState().preampDb).toBe(-5.0);
  });
});
