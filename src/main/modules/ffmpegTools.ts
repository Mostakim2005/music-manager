// FFmpeg audio/image processing helpers and IPC handlers.
// Strictly uses the single bundled FFmpeg binary from ./youtube (TRAP 1)
// and async child_process.spawn with timeouts (never blocking sync calls).

import { spawn } from 'child_process';
import { ipcMain } from 'electron';
import * as fs from 'fs';
import * as path from 'path';

import { isAllowedMediaExtension } from '../utils/security';
import { getFfmpegPath } from './youtube';

export interface AudioSegment {
  startTime: number;
  endTime: number;
}

export interface ExtractRangeParams {
  inputPath: string;
  outputPath: string;
  startSec: number;
  endSec: number;
}

export interface RemoveSegmentsParams {
  inputPath: string;
  outputPath: string;
  segments: AudioSegment[];
}

const DEFAULT_FFMPEG_TIMEOUT_MS = 120_000;
const IMAGE_FFMPEG_TIMEOUT_MS = 30_000;

/**
 * Validates that a file path is an absolute local media path with an allowed extension
 * and no URL scheme / protocol injection or control characters.
 */
export function validateMediaFilePath(filePath: string, label = 'filePath'): string {
  if (typeof filePath !== 'string' || !filePath.trim()) {
    throw new Error(`Invalid ${label}: path must be a non-empty string`);
  }
  const trimmed = filePath.trim();
  if (/[\0\r\n]/.test(trimmed)) {
    throw new Error(`Invalid ${label}: path contains illegal control characters`);
  }
  if (trimmed.includes('://')) {
    throw new Error(`Invalid ${label}: protocol URIs are not permitted`);
  }
  if (!path.isAbsolute(trimmed)) {
    throw new Error(`Invalid ${label}: path must be absolute`);
  }
  if (!isAllowedMediaExtension(trimmed)) {
    throw new Error(`Invalid ${label}: disallowed media file extension`);
  }
  return path.normalize(trimmed);
}

function assertFfmpegBinary(): string {
  const ffmpeg = getFfmpegPath();
  if (!ffmpeg || !fs.existsSync(ffmpeg)) {
    throw new Error('FFmpeg binary not available');
  }
  return ffmpeg;
}

async function runFfmpeg(args: string[], timeoutMs = DEFAULT_FFMPEG_TIMEOUT_MS): Promise<void> {
  const ffmpeg = assertFfmpegBinary();

  await new Promise<void>((resolve, reject) => {
    const child = spawn(ffmpeg, args, {
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true
    });

    let errOut = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore kill errors
      }
      setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 2000).unref();
      reject(new Error(`FFmpeg timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);

    child.stderr?.on('data', (chunk: Buffer) => {
      if (errOut.length < 4096) {
        errOut += chunk.toString('utf8');
      }
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`FFmpeg exited with code ${code}: ${errOut.slice(0, 400)}`));
      }
    });
  });
}

async function safeReplaceFile(source: string, target: string): Promise<void> {
  const retries = 5;
  const delayMs = 200;
  let lastErr: unknown;

  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      await fs.promises.rename(source, target);
      return;
    } catch (err: any) {
      lastErr = err;
      if ((err?.code === 'EBUSY' || err?.code === 'EPERM') && attempt < retries - 1) {
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }
      break;
    }
  }

  try {
    await fs.promises.copyFile(source, target);
    await fs.promises.unlink(source).catch(() => {});
  } catch {
    throw lastErr;
  }
}

function createTempOutputPath(outputPath: string, prefix: string): string {
  const dir = path.dirname(outputPath);
  const ext = path.extname(outputPath);
  const unique = `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  return path.join(dir, `.tmp_${prefix}_${unique}${ext}`);
}

function getReencodeCodecArgs(outputPath: string): string[] {
  const ext = path.extname(outputPath).toLowerCase();
  switch (ext) {
    case '.mp3':
      return ['-c:a', 'libmp3lame', '-q:a', '2'];
    case '.flac':
      return ['-c:a', 'flac'];
    case '.m4a':
    case '.mp4':
    case '.aac':
      return ['-c:a', 'aac', '-b:a', '192k'];
    case '.opus':
      return ['-c:a', 'libopus', '-b:a', '128k'];
    case '.ogg':
      return ['-c:a', 'libvorbis', '-q:a', '5'];
    case '.wav':
      return ['-c:a', 'pcm_s16le'];
    default:
      return [];
  }
}

function normalizeSegments(segments: AudioSegment[]): AudioSegment[] {
  const valid = (segments || [])
    .filter(
      (s) =>
        s &&
        typeof s.startTime === 'number' &&
        typeof s.endTime === 'number' &&
        Number.isFinite(s.startTime) &&
        Number.isFinite(s.endTime) &&
        s.endTime > 0 &&
        s.endTime > s.startTime
    )
    .map((s) => ({
      startTime: Math.max(0, s.startTime),
      endTime: s.endTime
    }))
    .sort((a, b) => a.startTime - b.startTime);

  const merged: AudioSegment[] = [];
  for (const seg of valid) {
    const prev = merged[merged.length - 1];
    if (prev && seg.startTime <= prev.endTime + 0.001) {
      prev.endTime = Math.max(prev.endTime, seg.endTime);
    } else {
      merged.push({ ...seg });
    }
  }
  return merged;
}

/**
 * Extracts an A-B loop audio range using lossless stream copy (`-c copy`) first,
 * automatically falling back to audio re-encoding if stream copy fails.
 */
export async function extractAudioRange(
  inputPath: string,
  outputPath: string,
  startSec: number,
  endSec: number
): Promise<void> {
  const cleanInput = validateMediaFilePath(inputPath, 'inputPath');
  const cleanOutput = validateMediaFilePath(outputPath, 'outputPath');

  if (
    !Number.isFinite(startSec) ||
    !Number.isFinite(endSec) ||
    startSec < 0 ||
    endSec <= startSec
  ) {
    throw new Error(`Invalid audio range: startSec=${startSec}, endSec=${endSec}`);
  }
  if (!fs.existsSync(cleanInput)) {
    throw new Error(`Input media file not found: ${cleanInput}`);
  }

  await fs.promises.mkdir(path.dirname(cleanOutput), { recursive: true });
  const tempOut = createTempOutputPath(cleanOutput, 'range');

  const startStr = startSec.toFixed(3);
  const endStr = endSec.toFixed(3);

  try {
    let copySucceeded = false;
    try {
      await runFfmpeg([
        '-y',
        '-ss',
        startStr,
        '-to',
        endStr,
        '-i',
        cleanInput,
        '-c',
        'copy',
        '-map_metadata',
        '0',
        tempOut
      ]);
      const stat = await fs.promises.stat(tempOut).catch(() => null);
      if (stat && stat.size > 0) {
        copySucceeded = true;
      }
    } catch {
      copySucceeded = false;
    }

    if (!copySucceeded) {
      await fs.promises.unlink(tempOut).catch(() => {});
      const codecArgs = getReencodeCodecArgs(cleanOutput);
      await runFfmpeg([
        '-y',
        '-ss',
        startStr,
        '-to',
        endStr,
        '-i',
        cleanInput,
        '-vn',
        ...codecArgs,
        '-map_metadata',
        '0',
        tempOut
      ]);
    }

    await safeReplaceFile(tempOut, cleanOutput);
  } finally {
    if (fs.existsSync(tempOut)) {
      await fs.promises.unlink(tempOut).catch(() => {});
    }
  }
}

/**
 * Permanently excises SponsorBlock (or custom) time segments from an audio file
 * using an FFmpeg `atrim` + `asetpts` + `concat` filtergraph.
 */
export async function removeAudioSegments(
  inputPath: string,
  outputPath: string,
  segments: AudioSegment[]
): Promise<void> {
  const cleanInput = validateMediaFilePath(inputPath, 'inputPath');
  const cleanOutput = validateMediaFilePath(outputPath, 'outputPath');

  if (!fs.existsSync(cleanInput)) {
    throw new Error(`Input media file not found: ${cleanInput}`);
  }

  const merged = normalizeSegments(segments);
  await fs.promises.mkdir(path.dirname(cleanOutput), { recursive: true });

  if (merged.length === 0) {
    if (path.resolve(cleanInput) !== path.resolve(cleanOutput)) {
      await fs.promises.copyFile(cleanInput, cleanOutput);
    }
    return;
  }

  // Build kept intervals around the excised segments.
  const keptIntervals: Array<{ start: number; end: number | null }> = [];
  if (merged[0].startTime > 0.001) {
    keptIntervals.push({ start: 0, end: merged[0].startTime });
  }
  for (let i = 0; i < merged.length - 1; i++) {
    const gapStart = merged[i].endTime;
    const gapEnd = merged[i + 1].startTime;
    if (gapEnd > gapStart + 0.001) {
      keptIntervals.push({ start: gapStart, end: gapEnd });
    }
  }
  keptIntervals.push({ start: merged[merged.length - 1].endTime, end: null });

  const filterParts: string[] = [];
  const concatInputs: string[] = [];

  keptIntervals.forEach((interval, idx) => {
    const label = `[a${idx}]`;
    const trimExpr =
      interval.end !== null
        ? `atrim=start=${interval.start.toFixed(3)}:end=${interval.end.toFixed(3)}`
        : `atrim=start=${interval.start.toFixed(3)}`;
    filterParts.push(`[0:a]${trimExpr},asetpts=PTS-STARTPTS${label}`);
    concatInputs.push(label);
  });

  let filterComplex: string;
  let mapLabel: string;
  if (concatInputs.length === 1) {
    filterComplex = filterParts[0];
    mapLabel = concatInputs[0];
  } else {
    filterParts.push(`${concatInputs.join('')}concat=n=${concatInputs.length}:v=0:a=1[aout]`);
    filterComplex = filterParts.join(';');
    mapLabel = '[aout]';
  }

  const tempOut = createTempOutputPath(cleanOutput, 'excise');
  const codecArgs = getReencodeCodecArgs(cleanOutput);

  try {
    await runFfmpeg([
      '-y',
      '-i',
      cleanInput,
      '-filter_complex',
      filterComplex,
      '-map',
      mapLabel,
      '-map_metadata',
      '0',
      ...codecArgs,
      tempOut
    ]);
    await safeReplaceFile(tempOut, cleanOutput);
  } finally {
    if (fs.existsSync(tempOut)) {
      await fs.promises.unlink(tempOut).catch(() => {});
    }
  }
}

/**
 * Center-crops and scales oversized YouTube thumbnails to a square JPEG image.
 */
export async function squareThumbnailImage(
  inputPath: string,
  outputPath: string,
  maxSize = 800
): Promise<void> {
  const cleanInput = validateMediaFilePath(inputPath, 'inputPath');
  const cleanOutput = validateMediaFilePath(outputPath, 'outputPath');

  if (!fs.existsSync(cleanInput)) {
    throw new Error(`Input thumbnail file not found: ${cleanInput}`);
  }

  const safeMax = Number.isFinite(maxSize)
    ? Math.max(16, Math.min(4096, Math.round(maxSize)))
    : 800;

  await fs.promises.mkdir(path.dirname(cleanOutput), { recursive: true });
  const tempOut = createTempOutputPath(cleanOutput, 'thumb');

  const vf = [
    "crop='min(iw,ih)':'min(iw,ih)':'(iw-min(iw,ih))/2':'(ih-min(iw,ih))/2'",
    `scale='min(iw,${safeMax})':'min(ih,${safeMax})':flags=lanczos`
  ].join(',');

  try {
    await runFfmpeg(
      [
        '-y',
        '-i',
        cleanInput,
        '-vf',
        vf,
        '-frames:v',
        '1',
        '-q:v',
        '2',
        '-f',
        'image2',
        '-vcodec',
        'mjpeg',
        tempOut
      ],
      IMAGE_FFMPEG_TIMEOUT_MS
    );
    await safeReplaceFile(tempOut, cleanOutput);
  } finally {
    if (fs.existsSync(tempOut)) {
      await fs.promises.unlink(tempOut).catch(() => {});
    }
  }
}

/**
 * Restores a file's original access and modification timestamps via fs.promises.utimes.
 */
export async function preserveFileTimestamps(
  filePath: string,
  origAtime: Date | number,
  origMtime: Date | number
): Promise<void> {
  if (typeof filePath !== 'string' || !filePath.trim() || !path.isAbsolute(filePath.trim())) {
    throw new Error('Invalid filePath: must be an absolute path');
  }
  await fs.promises.utimes(path.normalize(filePath.trim()), origAtime, origMtime);
}

/**
 * Registers IPC handlers for FFmpeg range extraction and segment excision
 * with strict path and media extension validation.
 */
export function initializeFfmpegTools(): void {
  ipcMain.handle(
    'ffmpeg:extract-range',
    async (
      _,
      params: ExtractRangeParams
    ): Promise<{ ok: boolean; outputPath?: string; error?: string }> => {
      try {
        if (!params || typeof params !== 'object') {
          return { ok: false, error: 'Missing extract-range parameters' };
        }
        const cleanInput = validateMediaFilePath(params.inputPath, 'inputPath');
        const cleanOutput = validateMediaFilePath(params.outputPath, 'outputPath');
        await extractAudioRange(cleanInput, cleanOutput, params.startSec, params.endSec);
        return { ok: true, outputPath: cleanOutput };
      } catch (error: any) {
        return { ok: false, error: error?.message || String(error) };
      }
    }
  );

  ipcMain.handle(
    'ffmpeg:remove-segments',
    async (
      _,
      params: RemoveSegmentsParams
    ): Promise<{ ok: boolean; outputPath?: string; error?: string }> => {
      try {
        if (!params || typeof params !== 'object') {
          return { ok: false, error: 'Missing remove-segments parameters' };
        }
        const cleanInput = validateMediaFilePath(params.inputPath, 'inputPath');
        const cleanOutput = validateMediaFilePath(params.outputPath, 'outputPath');
        if (!Array.isArray(params.segments)) {
          return { ok: false, error: 'Invalid segments: expected an array' };
        }
        await removeAudioSegments(cleanInput, cleanOutput, params.segments);
        return { ok: true, outputPath: cleanOutput };
      } catch (error: any) {
        return { ok: false, error: error?.message || String(error) };
      }
    }
  );
}
