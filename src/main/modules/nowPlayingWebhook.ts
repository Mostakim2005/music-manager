import { ipcMain } from 'electron';

import { assertSafePublicHttpUrl } from '../utils/security';
import { getSharedStore } from './config';

const WEBHOOK_CONFIG_STORE_KEY = 'set.nowPlayingWebhook';
const WEBHOOK_TIMEOUT_MS = 5000;
const DEFAULT_MIN_INTERVAL_MS = 300;
const MAX_MIN_INTERVAL_MS = 60000;

export interface NowPlayingWebhookConfig {
  enabled: boolean;
  url: string;
  secret?: string;
  minIntervalMs?: number;
}

export interface NowPlayingEvent {
  event: 'track-change' | 'play-state' | 'stopped';
  title: string;
  artist: string;
  album?: string;
  trackId?: string | number;
  durationMs?: number;
  positionMs?: number;
  isPlaying: boolean;
  artworkUrl?: string;
  timestamp?: number;
}

export interface NowPlayingWebhookValidationResult {
  valid: boolean;
  url?: string;
  isLocal?: boolean;
  error?: string;
}

export interface NowPlayingConfigUpdateResult {
  ok: boolean;
  config: NowPlayingWebhookConfig;
  error?: string;
}

export interface NowPlayingBroadcastResult {
  sent: boolean;
  status?: number;
  reason?: 'disabled' | 'invalid-url' | 'duplicate' | 'rate-limited' | 'error';
  error?: string;
}

let currentConfig: NowPlayingWebhookConfig = {
  enabled: false,
  url: '',
  minIntervalMs: DEFAULT_MIN_INTERVAL_MS
};

let lastPayloadKey: string | null = null;
let lastSentAt = 0;
let isInitialized = false;

function clampIntervalMs(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return DEFAULT_MIN_INTERVAL_MS;
  }
  return Math.min(Math.floor(parsed), MAX_MIN_INTERVAL_MS);
}

function isLocalLoopbackHttpUrl(parsed: URL): boolean {
  if (parsed.protocol !== 'http:') {
    return false;
  }
  const hostname = parsed.hostname.toLowerCase();
  return hostname === '127.0.0.1' || hostname === 'localhost';
}

/**
 * Validates a webhook destination URL.
 * Explicitly permits local loopback hooks (http://127.0.0.1:* and http://localhost:*)
 * for OBS, Rainmeter, and local automation scripts, or remote https:// hooks verified
 * through assertSafePublicHttpUrl.
 */
export async function validateWebhookUrl(rawUrl: string): Promise<NowPlayingWebhookValidationResult> {
  try {
    if (
      typeof rawUrl !== 'string' ||
      !rawUrl.trim() ||
      rawUrl.length > 4096 ||
      /[\r\n\0]/.test(rawUrl)
    ) {
      return { valid: false, error: 'Webhook URL must be a non-empty string' };
    }

    const trimmed = rawUrl.trim();
    const parsed = new URL(trimmed);

    if (parsed.username || parsed.password) {
      return { valid: false, error: 'Credentials in webhook URL are not allowed' };
    }

    if (isLocalLoopbackHttpUrl(parsed)) {
      return { valid: true, url: parsed.toString(), isLocal: true };
    }

    if (parsed.protocol !== 'https:') {
      return {
        valid: false,
        error: 'Remote webhook URLs must use https:// (http:// is only allowed for localhost or 127.0.0.1)'
      };
    }

    const safeUrl = await assertSafePublicHttpUrl(trimmed);
    return { valid: true, url: safeUrl.toString(), isLocal: false };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return { valid: false, error: message };
  }
}

function persistConfig(config: NowPlayingWebhookConfig): void {
  try {
    const store = getSharedStore();
    store?.set(WEBHOOK_CONFIG_STORE_KEY, {
      enabled: config.enabled,
      url: config.url,
      ...(config.secret ? { secret: config.secret } : {}),
      minIntervalMs: config.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS
    });
  } catch {
    // Ignore store persistence errors in headless or test environments
  }
}

function hydrateConfigFromStore(): void {
  try {
    const store = getSharedStore();
    const saved = store?.get(WEBHOOK_CONFIG_STORE_KEY) as Partial<NowPlayingWebhookConfig> | undefined;
    if (saved && typeof saved === 'object') {
      currentConfig = {
        enabled: Boolean(saved.enabled),
        url: typeof saved.url === 'string' ? saved.url.trim() : '',
        ...(typeof saved.secret === 'string' && saved.secret ? { secret: saved.secret } : {}),
        minIntervalMs: clampIntervalMs(saved.minIntervalMs)
      };
    }
  } catch {
    // Ignore store read errors
  }
}

/**
 * Returns a copy of the active Now Playing webhook configuration.
 */
export function getNowPlayingWebhookConfig(): NowPlayingWebhookConfig {
  return {
    enabled: currentConfig.enabled,
    url: currentConfig.url,
    ...(currentConfig.secret ? { secret: currentConfig.secret } : {}),
    minIntervalMs: currentConfig.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS
  };
}

/**
 * Validates and updates the Now Playing webhook configuration.
 * Never throws uncaught errors.
 */
export async function configureNowPlayingWebhook(
  config: Partial<NowPlayingWebhookConfig>
): Promise<NowPlayingConfigUpdateResult> {
  try {
    const nextEnabled =
      typeof config?.enabled === 'boolean' ? config.enabled : currentConfig.enabled;
    const nextUrlRaw = typeof config?.url === 'string' ? config.url.trim() : currentConfig.url;
    const nextSecret =
      config && Object.prototype.hasOwnProperty.call(config, 'secret')
        ? typeof config.secret === 'string' && config.secret.trim()
          ? config.secret.trim()
          : undefined
        : currentConfig.secret;
    const nextMinIntervalMs =
      config && Object.prototype.hasOwnProperty.call(config, 'minIntervalMs')
        ? clampIntervalMs(config.minIntervalMs)
        : (currentConfig.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS);

    let validatedUrl = nextUrlRaw;
    if (nextEnabled || nextUrlRaw) {
      const check = await validateWebhookUrl(nextUrlRaw);
      if (!check.valid || !check.url) {
        return {
          ok: false,
          config: getNowPlayingWebhookConfig(),
          error: check.error || 'Invalid webhook URL'
        };
      }
      validatedUrl = check.url;
    }

    const urlOrEnabledChanged =
      validatedUrl !== currentConfig.url || nextEnabled !== currentConfig.enabled;

    currentConfig = {
      enabled: nextEnabled,
      url: validatedUrl,
      ...(nextSecret ? { secret: nextSecret } : {}),
      minIntervalMs: nextMinIntervalMs
    };

    if (urlOrEnabledChanged) {
      lastPayloadKey = null;
    }

    persistConfig(currentConfig);
    return {
      ok: true,
      config: getNowPlayingWebhookConfig()
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      config: getNowPlayingWebhookConfig(),
      error: message
    };
  }
}

function buildCanonicalKey(event: NowPlayingEvent): string {
  return JSON.stringify({
    event: event.event,
    title: event.title || '',
    artist: event.artist || '',
    album: event.album || '',
    trackId: event.trackId ?? null,
    durationMs: event.durationMs ?? 0,
    isPlaying: Boolean(event.isPlaying),
    artworkUrl: event.artworkUrl || ''
  });
}

/**
 * Broadcasts a Now Playing JSON event to the configured webhook endpoint.
 * Enforces URL validation, consecutive payload deduplication, rate limiting,
 * and a 5-second AbortSignal.timeout. Never throws uncaught errors.
 */
export async function broadcastNowPlayingEvent(
  event: NowPlayingEvent
): Promise<NowPlayingBroadcastResult> {
  try {
    if (!currentConfig.enabled || !currentConfig.url) {
      return { sent: false, reason: 'disabled' };
    }

    const payloadKey = buildCanonicalKey(event);
    if (payloadKey === lastPayloadKey) {
      return { sent: false, reason: 'duplicate' };
    }

    const now = Date.now();
    const minInterval = currentConfig.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS;
    if (minInterval > 0 && lastSentAt > 0 && now - lastSentAt < minInterval) {
      return { sent: false, reason: 'rate-limited' };
    }

    const validation = await validateWebhookUrl(currentConfig.url);
    if (!validation.valid || !validation.url) {
      return {
        sent: false,
        reason: 'invalid-url',
        error: validation.error || 'Invalid webhook URL'
      };
    }

    const payload = {
      event: event.event,
      title: event.title || '',
      artist: event.artist || '',
      album: event.album || '',
      trackId: event.trackId ?? null,
      durationMs: Number.isFinite(Number(event.durationMs)) ? Number(event.durationMs) : 0,
      positionMs: Number.isFinite(Number(event.positionMs)) ? Number(event.positionMs) : 0,
      isPlaying: Boolean(event.isPlaying),
      artworkUrl: event.artworkUrl || '',
      timestamp: Number.isFinite(Number(event.timestamp)) ? Number(event.timestamp) : now
    };

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': 'MusicManager-NowPlayingWebhook/1.0'
    };
    if (currentConfig.secret) {
      headers['X-Webhook-Secret'] = currentConfig.secret;
    }

    lastPayloadKey = payloadKey;
    lastSentAt = now;

    const response = await fetch(validation.url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS)
    });

    if (!response.ok) {
      return {
        sent: false,
        status: response.status,
        reason: 'error',
        error: `Webhook responded with HTTP ${response.status}`
      };
    }

    return {
      sent: true,
      status: response.status
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      sent: false,
      reason: 'error',
      error: message
    };
  }
}

/**
 * Hydrates persisted webhook configuration and registers IPC handlers
 * (`webhook:get-config` and `webhook:set-config`). Idempotent and never throws.
 */
export function initializeNowPlayingWebhook(): void {
  if (isInitialized) {
    return;
  }
  isInitialized = true;

  try {
    hydrateConfigFromStore();

    if (ipcMain && typeof ipcMain.handle === 'function') {
      ipcMain.handle('webhook:get-config', () => {
        return getNowPlayingWebhookConfig();
      });

      ipcMain.handle(
        'webhook:set-config',
        async (_event, nextConfig: Partial<NowPlayingWebhookConfig>) => {
          return configureNowPlayingWebhook(nextConfig || {});
        }
      );
    }
  } catch {
    // Never throw uncaught errors during initialization
  }
}
