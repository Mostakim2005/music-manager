import {
  type AudioDspGraph,
  audioDspGraph,
  type AudioDspState,
  createDefaultEqBands,
  type EqBand
} from './audioDspGraph';

export const DEVICE_EQ_PROFILES_STORAGE_KEY = 'music_manager_device_eq_profiles_v1';

export type DeviceEqProfileState = Pick<AudioDspState, 'eqEnabled' | 'preampDb' | 'bands' | 'mono'>;

export interface DeviceEqProfile extends DeviceEqProfileState {
  outputDeviceId: string;
  profileName: string;
  updatedAt: number;
}

function clampNumber(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

function sanitizeBands(bands: unknown): EqBand[] {
  if (!Array.isArray(bands) || bands.length === 0) {
    return createDefaultEqBands();
  }
  return bands.map((raw) => {
    const b = (raw && typeof raw === 'object' ? raw : {}) as Partial<EqBand>;
    const type: BiquadFilterType =
      b.type === 'lowshelf' || b.type === 'highshelf' || b.type === 'peaking' ? b.type : 'peaking';
    return {
      frequency: clampNumber(Number(b.frequency), 10, 22000, 1000),
      gain: clampNumber(Number(b.gain), -24, 24, 0),
      q: clampNumber(Number(b.q), 0.1, 20, 1.41),
      type
    };
  });
}

function cloneProfile(profile: DeviceEqProfile): DeviceEqProfile {
  return {
    outputDeviceId: profile.outputDeviceId,
    profileName: profile.profileName,
    eqEnabled: profile.eqEnabled,
    preampDb: profile.preampDb,
    bands: profile.bands.map((b) => ({ ...b })),
    mono: profile.mono,
    updatedAt: profile.updatedAt
  };
}

function safeReadStorage(key: string): string | null {
  try {
    if (typeof localStorage !== 'undefined' && typeof localStorage.getItem === 'function') {
      return localStorage.getItem(key);
    }
  } catch {
    // Ignore storage errors in restricted contexts
  }
  return null;
}

function safeWriteStorage(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined' && typeof localStorage.setItem === 'function') {
      localStorage.setItem(key, value);
    }
  } catch {
    // Ignore storage errors in restricted contexts
  }
}

function loadProfileMap(): Record<string, DeviceEqProfile> {
  const raw = safeReadStorage(DEVICE_EQ_PROFILES_STORAGE_KEY);
  if (!raw) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, DeviceEqProfile> = {};
    for (const [key, value] of Object.entries(parsed)) {
      const normalizedKey = String(key || '').trim();
      if (!normalizedKey || !value || typeof value !== 'object') {
        continue;
      }
      const entry = value as Partial<DeviceEqProfile>;
      result[normalizedKey] = {
        outputDeviceId:
          typeof entry.outputDeviceId === 'string' && entry.outputDeviceId.trim()
            ? entry.outputDeviceId.trim()
            : normalizedKey,
        profileName:
          typeof entry.profileName === 'string' && entry.profileName.trim()
            ? entry.profileName.trim()
            : normalizedKey,
        eqEnabled: typeof entry.eqEnabled === 'boolean' ? entry.eqEnabled : true,
        preampDb: clampNumber(Number(entry.preampDb), -24, 24, 0),
        bands: sanitizeBands(entry.bands),
        mono: Boolean(entry.mono),
        updatedAt: Number.isFinite(Number(entry.updatedAt)) ? Number(entry.updatedAt) : 0
      };
    }
    return result;
  } catch {
    return {};
  }
}

function saveProfileMap(map: Record<string, DeviceEqProfile>): void {
  safeWriteStorage(DEVICE_EQ_PROFILES_STORAGE_KEY, JSON.stringify(map));
}

/**
 * Saves or updates a per-output-device EQ/AutoEQ profile in localStorage.
 */
export function saveDeviceEqProfile(
  deviceId: string,
  profileName: string,
  state: DeviceEqProfileState
): DeviceEqProfile {
  const normalizedId = String(deviceId || '').trim();
  if (!normalizedId) {
    throw new Error('outputDeviceId is required');
  }

  const normalizedName = String(profileName || '').trim() || normalizedId;
  const profile: DeviceEqProfile = {
    outputDeviceId: normalizedId,
    profileName: normalizedName,
    eqEnabled: Boolean(state?.eqEnabled),
    preampDb: clampNumber(Number(state?.preampDb), -24, 24, 0),
    bands: sanitizeBands(state?.bands),
    mono: Boolean(state?.mono),
    updatedAt: Date.now()
  };

  const map = loadProfileMap();
  map[normalizedId] = profile;
  saveProfileMap(map);

  return cloneProfile(profile);
}

/**
 * Retrieves the saved EQ profile for a specific audio output device ID, or null if none exists.
 */
export function getDeviceEqProfile(deviceId: string): DeviceEqProfile | null {
  const normalizedId = String(deviceId || '').trim();
  if (!normalizedId) {
    return null;
  }
  const map = loadProfileMap();
  const found = map[normalizedId];
  return found ? cloneProfile(found) : null;
}

/**
 * Deletes the saved EQ profile for a specific output device ID.
 * Returns true if a profile was removed, or false if none existed.
 */
export function deleteDeviceEqProfile(deviceId: string): boolean {
  const normalizedId = String(deviceId || '').trim();
  if (!normalizedId) {
    return false;
  }
  const map = loadProfileMap();
  if (!Object.prototype.hasOwnProperty.call(map, normalizedId)) {
    return false;
  }
  delete map[normalizedId];
  saveProfileMap(map);
  return true;
}

/**
 * Lists all saved per-device EQ profiles, sorted by most recently updated first.
 */
export function listDeviceEqProfiles(): DeviceEqProfile[] {
  const map = loadProfileMap();
  return Object.values(map)
    .map((profile) => cloneProfile(profile))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

/**
 * Applies the saved EQ profile for the given output device directly onto the DSP graph.
 * Returns the applied profile, or null if no profile is stored for that device.
 */
export function applyProfileForOutputDevice(
  deviceId: string,
  graph: AudioDspGraph = audioDspGraph
): DeviceEqProfile | null {
  const profile = getDeviceEqProfile(deviceId);
  if (!profile) {
    return null;
  }

  graph.setBands(profile.bands, profile.preampDb);
  graph.setEqEnabled(profile.eqEnabled);
  graph.setMono(profile.mono);

  return profile;
}
