import crypto from 'crypto';
import dns from 'dns/promises';
import net from 'net';
import path from 'path';

const ALLOWED_MEDIA_EXTENSIONS = new Set([
  '.mp3',
  '.flac',
  '.m4a',
  '.mp4',
  '.webm',
  '.wav',
  '.ogg',
  '.opus',
  '.aac',
  '.mkv',
  '.mov',
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
  '.svg',
  '.lrc'
]);

const ALLOWED_DELETABLE_MEDIA_EXTENSIONS = new Set([
  '.mp3',
  '.flac',
  '.m4a',
  '.mp4',
  '.webm',
  '.wav',
  '.ogg',
  '.opus',
  '.aac',
  '.mkv',
  '.lrc'
]);

export function isAllowedMediaExtension(filePath: string): boolean {
  const ext = path.extname(filePath || '').toLowerCase();
  return ALLOWED_MEDIA_EXTENSIONS.has(ext);
}

export function isAllowedDeletableMediaExtension(filePath: string): boolean {
  const ext = path.extname(filePath || '').toLowerCase();
  return ALLOWED_DELETABLE_MEDIA_EXTENSIONS.has(ext);
}

export function isPathInsideDirectory(targetPath: string, parentDir: string): boolean {
  if (!targetPath || !parentDir) return false;
  const resolvedTarget = path.resolve(targetPath);
  const resolvedParent = path.resolve(parentDir);
  const rel = path.relative(resolvedParent, resolvedTarget);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function safeEqualStrings(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function redactSensitiveText(input: string): string {
  if (!input) return input;
  return input
    .replace(/([A-Za-z]:\\Users\\)[^\\\s"']+/g, '$1<user>')
    .replace(/(\/(?:Users|home)\/)[^/\s"']+/g, '$1<user>')
    .replace(/([?&](?:token|pin|cookie|auth|key)=)[^&\s"']+/gi, '$1<redacted>');
}

function isPrivateOrReservedIp(ip: string): boolean {
  const normalized = ip.replace(/^::ffff:/i, '');
  if (net.isIPv4(normalized)) {
    const parts = normalized.split('.').map((n) => Number.parseInt(n, 10));
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(normalized)) {
    const lower = normalized.toLowerCase();
    if (lower === '::' || lower === '::1') return true;
    if (lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd')) return true;
    if (lower.startsWith('ff')) return true;
    return false;
  }
  return true;
}

export async function assertSafePublicHttpUrl(rawUrl: string): Promise<URL> {
  if (typeof rawUrl !== 'string' || !rawUrl.trim() || rawUrl.length > 4096 || /[\r\n\0]/.test(rawUrl)) {
    throw new Error('Invalid URL');
  }
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Disallowed URL scheme: ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('Credentials in URL are not allowed');
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')) {
    throw new Error(`Blocked local hostname: ${hostname}`);
  }
  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new Error(`Blocked private/reserved IP: ${hostname}`);
    }
    return parsed;
  }
  const records = await dns.lookup(hostname, { all: true });
  if (!records.length) {
    throw new Error(`Could not resolve host: ${hostname}`);
  }
  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error(`Blocked private/reserved resolved IP for ${hostname}`);
    }
  }
  return parsed;
}
