/**
 * Zero-native-addon pure TypeScript DSP analyzers for local audio files.
 *
 * Provides:
 * - Radix-2 Cooley-Tukey FFT with Hann windowing (`computeMagnitudeSpectrum`)
 * - Fake-lossless spectral cutoff and bit-depth auditor (`analyzeLosslessIntegrity`)
 * - Rhythm BPM, Temperley musical key, and audible-bounds engine (`analyzeRhythmAndBounds`)
 * - Main-process IPC handlers (`initializeAudioAnalysisTools`)
 *
 * Decodes PCM exclusively through the single bundled FFmpeg binary resolved by
 * `getFfmpegPath()` in `./youtube` (see DECISIONS_AND_TRAPS.md).
 */

import { spawn } from 'child_process';
import { ipcMain } from 'electron';

import { getFfmpegPath } from './youtube';

export type PcmSamples = Float32Array | Int16Array | Int32Array;
export type PcmSampleFormat = 's16le' | 's32le';

export interface DecodePcmOptions {
  sampleRate?: number;
  maxSeconds?: number | null;
  sampleFormat?: PcmSampleFormat;
  timeoutMs?: number;
  maxBytes?: number;
}

export interface LosslessAuditResult {
  cutoffHz: number;
  cutoffDropDb: number;
  isSuspectedUpscale: boolean;
  effectiveBitDepth: number;
  storedBitDepth: number | null;
  isPaddedBitDepth: boolean;
  nyquistHz: number;
  slicesAnalyzed: number;
}

export interface RhythmAndBoundsResult {
  durationMs: number;
  audibleStartMs: number;
  audibleEndMs: number;
  fadeOutStartMs: number;
  bpm: number;
  bpmConfidence: number;
  keyLabel: string;
  keyConfidence: number;
}

const DEFAULT_ANALYSIS_SAMPLE_RATE = 44100;
const DEFAULT_MAX_SECONDS = 90;
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_BYTES = 32 * 1024 * 1024;
const PROTOCOL_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;

const PITCH_CLASS_NAMES = [
  'C',
  'C#',
  'D',
  'D#',
  'E',
  'F',
  'F#',
  'G',
  'G#',
  'A',
  'A#',
  'B'
] as const;

// Temperley (CBMS / Kostka-Payne) key profiles for major and minor modes.
const TEMPERLEY_MAJOR_PROFILE = [5.0, 2.0, 3.5, 2.0, 4.5, 4.0, 2.0, 4.5, 2.0, 3.5, 1.5, 4.0];
const TEMPERLEY_MINOR_PROFILE = [5.0, 2.0, 3.5, 4.5, 2.0, 4.0, 2.0, 4.5, 3.5, 2.0, 1.5, 4.0];

let ipcInitialized = false;

function normalizeSample(samples: PcmSamples | number[], index: number): number {
  const value = samples[index] ?? 0;
  if (samples instanceof Int16Array) {
    return value / 32768;
  }
  if (samples instanceof Int32Array) {
    return value / 2147483648;
  }
  return value;
}

function toNormalizedFloat32(samples: PcmSamples | number[]): Float32Array {
  if (samples instanceof Float32Array) {
    return samples;
  }
  const out = new Float32Array(samples.length);
  if (samples instanceof Int16Array) {
    const inv = 1 / 32768;
    for (let i = 0; i < samples.length; i += 1) {
      out[i] = samples[i] * inv;
    }
    return out;
  }
  if (samples instanceof Int32Array) {
    const inv = 1 / 2147483648;
    for (let i = 0; i < samples.length; i += 1) {
      out[i] = samples[i] * inv;
    }
    return out;
  }
  for (let i = 0; i < samples.length; i += 1) {
    out[i] = samples[i];
  }
  return out;
}

function resolvePowerOfTwo(size: number): number {
  const safe = Math.max(2, Math.floor(size));
  let n = 2;
  while (n < safe) {
    n <<= 1;
  }
  return n;
}

function largestPowerOfTwoAtMost(size: number): number {
  const safe = Math.max(2, Math.floor(size));
  let n = 2;
  while ((n << 1) <= safe) {
    n <<= 1;
  }
  return n;
}

/**
 * Decodes local audio into mono PCM using the bundled FFmpeg binary.
 * Rejects URL protocols (`://`), enforces an execution timeout, and caps stdout memory.
 */
export function decodePcmForAnalysis(
  filePath: string,
  options?: DecodePcmOptions
): Promise<Int16Array | Int32Array> {
  const sampleRate = options?.sampleRate ?? DEFAULT_ANALYSIS_SAMPLE_RATE;
  const maxSeconds =
    options?.maxSeconds === undefined ? DEFAULT_MAX_SECONDS : options.maxSeconds;
  const sampleFormat: PcmSampleFormat = options?.sampleFormat ?? 's16le';
  const timeoutMs = Math.max(1000, options?.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const maxBytes = Math.max(4096, options?.maxBytes ?? DEFAULT_MAX_BYTES);
  const bytesPerSample = sampleFormat === 's32le' ? 4 : 2;

  return new Promise((resolve, reject) => {
    if (!filePath || PROTOCOL_RE.test(filePath)) {
      reject(new Error('Invalid local audio file path'));
      return;
    }

    const ffmpeg = getFfmpegPath();
    if (!ffmpeg) {
      reject(new Error('FFmpeg is unavailable'));
      return;
    }

    const args = ['-v', 'error'];
    if (typeof maxSeconds === 'number' && maxSeconds > 0) {
      args.push('-t', String(maxSeconds));
    }
    args.push('-i', filePath, '-ac', '1', '-ar', String(sampleRate), '-f', sampleFormat, '-');

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;
    let truncatedByCap = false;

    const proc = spawn(ffmpeg, args, { windowsHide: true });

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        proc.kill('SIGKILL');
      } catch {
        // Process may already have exited before timeout kill ran.
      }
      reject(new Error(`FFmpeg PCM decode timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    const finalize = (err?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) {
        reject(err);
        return;
      }

      const pcm = Buffer.concat(chunks, totalBytes);
      const minBytes = Math.max(bytesPerSample * 256, sampleRate * bytesPerSample * 0.25);
      if (pcm.length < minBytes) {
        reject(new Error('Not enough decoded audio for analysis'));
        return;
      }

      const alignedLen = pcm.length - (pcm.length % bytesPerSample);
      const aligned = new Uint8Array(alignedLen);
      aligned.set(pcm.subarray(0, alignedLen));

      if (sampleFormat === 's32le') {
        resolve(new Int32Array(aligned.buffer));
      } else {
        resolve(new Int16Array(aligned.buffer));
      }
    };

    proc.stdout.on('data', (chunk: Buffer) => {
      if (settled || truncatedByCap) return;
      const remaining = maxBytes - totalBytes;
      if (remaining <= 0) {
        truncatedByCap = true;
        try {
          proc.kill('SIGTERM');
        } catch {
          // Process may already be closing after hitting byte cap.
        }
        return;
      }
      if (chunk.length > remaining) {
        chunks.push(chunk.subarray(0, remaining));
        totalBytes += remaining;
        truncatedByCap = true;
        try {
          proc.kill('SIGTERM');
        } catch {
          // Process may already be closing after hitting byte cap.
        }
        return;
      }
      chunks.push(chunk);
      totalBytes += chunk.length;
    });

    proc.stderr.on('data', () => {
      // FFmpeg stderr diagnostics are intentionally ignored during PCM extraction.
    });

    proc.on('error', (error: Error) => {
      finalize(error);
    });

    proc.on('close', () => {
      finalize();
    });
  });
}

/**
 * Computes the single-sided magnitude spectrum of a real signal using an in-place
 * iterative Radix-2 Cooley-Tukey FFT with Hann windowing.
 *
 * Returns a `Float32Array` of length `N / 2 + 1` covering DC (`0 Hz`) through
 * Nyquist (`sampleRate / 2`).
 */
export function computeMagnitudeSpectrum(
  samples: PcmSamples | number[],
  fftSize?: number
): Float32Array {
  const inputLen = samples?.length ?? 0;
  if (inputLen < 2) {
    return new Float32Array(1);
  }

  const n = fftSize ? resolvePowerOfTwo(fftSize) : largestPowerOfTwoAtMost(inputLen);
  const re = new Float64Array(n);
  const im = new Float64Array(n);

  const copyLen = Math.min(inputLen, n);
  const denom = n > 1 ? n - 1 : 1;
  for (let i = 0; i < copyLen; i += 1) {
    const hann = 0.5 * (1 - Math.cos((2 * Math.PI * i) / denom));
    re[i] = normalizeSample(samples, i) * hann;
  }

  // Bit-reversal permutation.
  let j = 0;
  for (let i = 1; i < n; i += 1) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      const tmpRe = re[i];
      re[i] = re[j];
      re[j] = tmpRe;
    }
  }

  // Iterative Cooley-Tukey butterfly stages.
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const angleStep = (-2 * Math.PI) / len;
    const wStepRe = Math.cos(angleStep);
    const wStepIm = Math.sin(angleStep);

    for (let start = 0; start < n; start += len) {
      let wRe = 1;
      let wIm = 0;
      for (let k = 0; k < half; k += 1) {
        const evenIdx = start + k;
        const oddIdx = evenIdx + half;

        const oddRe = re[oddIdx] * wRe - im[oddIdx] * wIm;
        const oddIm = re[oddIdx] * wIm + im[oddIdx] * wRe;

        re[oddIdx] = re[evenIdx] - oddRe;
        im[oddIdx] = im[evenIdx] - oddIm;
        re[evenIdx] += oddRe;
        im[evenIdx] += oddIm;

        const nextWRe = wRe * wStepRe - wIm * wStepIm;
        wIm = wRe * wStepIm + wIm * wStepRe;
        wRe = nextWRe;
      }
    }
  }

  const bins = (n >> 1) + 1;
  const magnitudes = new Float32Array(bins);
  // Hann coherent gain is 0.5, so multiplying by 2 restores single-sided sinusoid amplitude.
  const dcScale = 2 / n;
  const interiorScale = 4 / n;

  magnitudes[0] = Math.hypot(re[0], im[0]) * dcScale;
  for (let k = 1; k < bins - 1; k += 1) {
    magnitudes[k] = Math.hypot(re[k], im[k]) * interiorScale;
  }
  magnitudes[bins - 1] = Math.hypot(re[bins - 1], im[bins - 1]) * dcScale;

  return magnitudes;
}

function estimateEffectiveBitDepth(pcm: PcmSamples, storedBitDepth?: number): number {
  if (pcm.length === 0) {
    return storedBitDepth ?? 16;
  }

  if (pcm instanceof Int16Array) {
    return 16;
  }

  const stride = Math.max(1, Math.floor(pcm.length / 65536));

  if (pcm instanceof Int32Array) {
    let maxAbs = 0;
    let bitUnion = 0;
    let nonZeroCount = 0;

    for (let i = 0; i < pcm.length; i += stride) {
      const val = pcm[i];
      if (val === 0) continue;
      nonZeroCount += 1;
      const absVal = val === -2147483648 ? 2147483648 : Math.abs(val);
      if (absVal > maxAbs) maxAbs = absVal;
      bitUnion |= val;
    }

    if (nonZeroCount === 0) {
      return storedBitDepth ?? 16;
    }

    // FFmpeg s32le left-aligns 16-bit and 24-bit audio into the upper bits of 32-bit ints.
    if (maxAbs > 8_388_608) {
      if ((bitUnion & 0xffff) === 0) return 16;
      if ((bitUnion & 0xff) === 0) return 24;
      return 32;
    }

    // Raw 24-bit signed integer range [-8388608, 8388607]: 16-bit padded by << 8 leaves low byte 0.
    if (maxAbs > 32768) {
      if ((bitUnion & 0xff) === 0) return 16;
      return 24;
    }

    return 16;
  }

  // Float32Array: check if non-zero samples lie strictly on the 16-bit quantization grid.
  let nonZeroCount = 0;
  let on16BitGrid = 0;
  for (let i = 0; i < pcm.length; i += stride) {
    const val = pcm[i];
    if (Math.abs(val) < 1e-7) continue;
    nonZeroCount += 1;
    const scaled = val * 32768;
    if (Math.abs(scaled - Math.round(scaled)) < 1e-3) {
      on16BitGrid += 1;
    }
  }

  if (nonZeroCount === 0) {
    return storedBitDepth ?? 16;
  }

  const gridRatio = on16BitGrid / nonZeroCount;
  if (gridRatio >= 0.995) {
    return 16;
  }
  return storedBitDepth && storedBitDepth > 16 ? storedBitDepth : 24;
}

function computeBandRmsDb(
  spectrum: Float64Array,
  binWidthHz: number,
  lowHz: number,
  highHz: number
): number {
  const startBin = Math.max(1, Math.floor(lowHz / binWidthHz));
  const endBin = Math.min(spectrum.length - 1, Math.ceil(highHz / binWidthHz));
  if (endBin < startBin) {
    return -120;
  }
  let sumSq = 0;
  let count = 0;
  for (let b = startBin; b <= endBin; b += 1) {
    const v = spectrum[b];
    sumSq += v * v;
    count += 1;
  }
  if (count === 0) return -120;
  const rms = Math.sqrt(sumSq / count);
  return 20 * Math.log10(Math.max(rms, 1e-6));
}

/**
 * Audits decoded PCM for lossy-to-lossless upscaling (spectral shelf above 8 kHz)
 * and 16-bit audio zero-padded inside 24-bit containers.
 */
export function analyzeLosslessIntegrity(
  pcm: PcmSamples,
  sampleRate: number,
  storedBitDepth?: number
): LosslessAuditResult {
  const safeRate = Math.max(8000, Math.floor(sampleRate || DEFAULT_ANALYSIS_SAMPLE_RATE));
  const nyquistHz = safeRate / 2;
  const effectiveBitDepth = estimateEffectiveBitDepth(pcm, storedBitDepth);
  const resolvedStoredBitDepth = storedBitDepth ?? null;
  const isPaddedBitDepth = Boolean(
    resolvedStoredBitDepth !== null && resolvedStoredBitDepth > effectiveBitDepth
  );

  if (!pcm || pcm.length < 256) {
    return {
      cutoffHz: nyquistHz,
      cutoffDropDb: 0,
      isSuspectedUpscale: false,
      effectiveBitDepth,
      storedBitDepth: resolvedStoredBitDepth,
      isPaddedBitDepth,
      nyquistHz,
      slicesAnalyzed: 0
    };
  }

  const normalized = toNormalizedFloat32(pcm);
  const fftSize = Math.min(4096, largestPowerOfTwoAtMost(normalized.length));
  const bins = (fftSize >> 1) + 1;
  const maxSlices = 12;
  const usableSpan = Math.max(0, normalized.length - fftSize);
  const sliceCount = Math.min(maxSlices, Math.max(1, Math.floor(normalized.length / fftSize)));

  const activeAvg = new Float64Array(bins);
  const fallbackAvg = new Float64Array(bins);
  let activeCount = 0;
  let totalCount = 0;

  for (let s = 0; s < sliceCount; s += 1) {
    const offset =
      sliceCount === 1
        ? 0
        : Math.floor(((s + 0.5) / sliceCount) * usableSpan);
    const slice = normalized.subarray(offset, offset + fftSize);

    let sumSq = 0;
    for (let i = 0; i < slice.length; i += 1) {
      sumSq += slice[i] * slice[i];
    }
    const rms = Math.sqrt(sumSq / slice.length);
    const mag = computeMagnitudeSpectrum(slice, fftSize);

    for (let k = 0; k < bins; k += 1) {
      fallbackAvg[k] += mag[k];
    }
    totalCount += 1;

    if (rms >= 1e-3) {
      for (let k = 0; k < bins; k += 1) {
        activeAvg[k] += mag[k];
      }
      activeCount += 1;
    }
  }

  const avgSpectrum = activeCount > 0 ? activeAvg : fallbackAvg;
  const divisor = activeCount > 0 ? activeCount : Math.max(1, totalCount);
  for (let k = 0; k < bins; k += 1) {
    avgSpectrum[k] /= divisor;
  }

  const binWidthHz = safeRate / fftSize;

  // Measure mid-band reference level (1 kHz - 8 kHz) and upper-band profile above 8 kHz.
  let refDb = computeBandRmsDb(avgSpectrum, binWidthHz, 1000, Math.min(8000, nyquistHz));
  if (refDb <= -110) {
    refDb = computeBandRmsDb(avgSpectrum, binWidthHz, 200, Math.min(8000, nyquistHz));
  }

  if (nyquistHz <= 8500) {
    return {
      cutoffHz: Math.round(nyquistHz),
      cutoffDropDb: 0,
      isSuspectedUpscale: false,
      effectiveBitDepth,
      storedBitDepth: resolvedStoredBitDepth,
      isPaddedBitDepth,
      nyquistHz,
      slicesAnalyzed: divisor
    };
  }

  const bandStepHz = 500;
  const bands: Array<{ lowHz: number; highHz: number; db: number }> = [];
  for (let f = 8000; f < nyquistHz; f += bandStepHz) {
    const highHz = Math.min(nyquistHz, f + bandStepHz);
    if (highHz - f < 100) break;
    bands.push({
      lowHz: f,
      highHz,
      db: computeBandRmsDb(avgSpectrum, binWidthHz, f, highHz)
    });
  }

  const activeThresholdDb = refDb - 25;
  let lastActiveIndex = -1;
  for (let i = bands.length - 1; i >= 0; i -= 1) {
    if (bands[i].db >= activeThresholdDb) {
      lastActiveIndex = i;
      break;
    }
  }

  let cutoffHz: number;
  let cutoffDropDb: number;

  if (lastActiveIndex === -1) {
    // Everything above 8 kHz is already > 25 dB below the mid-band reference.
    cutoffHz = 8000;
    const tailMeanDb =
      bands.reduce((acc, b) => acc + b.db, 0) / Math.max(1, bands.length);
    cutoffDropDb = Math.max(0, refDb - tailMeanDb);
  } else if (lastActiveIndex >= bands.length - 1) {
    // Active energy reaches the top band near Nyquist.
    cutoffHz = nyquistHz;
    const topBandDb = bands[bands.length - 1].db;
    cutoffDropDb = Math.max(0, refDb - topBandDb);
  } else {
    cutoffHz = bands[lastActiveIndex].highHz;
    const tailBands = bands.slice(lastActiveIndex + 1);
    const tailMeanDb =
      tailBands.reduce((acc, b) => acc + b.db, 0) / Math.max(1, tailBands.length);
    const preCutoffStart = Math.max(0, lastActiveIndex - 2);
    const preCutoffSlice = bands.slice(preCutoffStart, lastActiveIndex + 1);
    const preCutoffDb =
      preCutoffSlice.reduce((acc, b) => acc + b.db, 0) / Math.max(1, preCutoffSlice.length);
    const anchorDb = Math.max(refDb, preCutoffDb);
    cutoffDropDb = Math.max(0, anchorDb - tailMeanDb);
  }

  const roundedCutoffHz = Math.round(cutoffHz);
  const roundedDropDb = Math.round(cutoffDropDb * 100) / 100;
  const isSuspectedUpscale = roundedDropDb > 25 && roundedCutoffHz < 20500;

  return {
    cutoffHz: roundedCutoffHz,
    cutoffDropDb: roundedDropDb,
    isSuspectedUpscale,
    effectiveBitDepth,
    storedBitDepth: resolvedStoredBitDepth,
    isPaddedBitDepth,
    nyquistHz,
    slicesAnalyzed: divisor
  };
}

function estimateAudibleBounds(
  samples: Float32Array,
  sampleRate: number
): {
  durationMs: number;
  audibleStartMs: number;
  audibleEndMs: number;
  fadeOutStartMs: number;
} {
  const durationMs = Math.round((samples.length / sampleRate) * 1000);
  if (samples.length === 0) {
    return {
      durationMs: 0,
      audibleStartMs: 0,
      audibleEndMs: 0,
      fadeOutStartMs: 0
    };
  }

  const frameMs = 10;
  const frameLen = Math.max(1, Math.round((sampleRate * frameMs) / 1000));
  const frameCount = Math.ceil(samples.length / frameLen);
  const frameRms = new Float32Array(frameCount);

  let peakRms = 0;
  for (let f = 0; f < frameCount; f += 1) {
    const start = f * frameLen;
    const end = Math.min(samples.length, start + frameLen);
    let sumSq = 0;
    for (let i = start; i < end; i += 1) {
      sumSq += samples[i] * samples[i];
    }
    const rms = Math.sqrt(sumSq / Math.max(1, end - start));
    frameRms[f] = rms;
    if (rms > peakRms) peakRms = rms;
  }

  // Silence floor: -45 dBFS or 2% of peak RMS, whichever is higher.
  const silenceThreshold = Math.max(0.0056, peakRms * 0.02);

  let startFrame = -1;
  for (let f = 0; f < frameCount; f += 1) {
    if (frameRms[f] >= silenceThreshold) {
      startFrame = f;
      break;
    }
  }

  let endFrame = -1;
  for (let f = frameCount - 1; f >= 0; f -= 1) {
    if (frameRms[f] >= silenceThreshold) {
      endFrame = f;
      break;
    }
  }

  if (startFrame === -1 || endFrame === -1 || endFrame < startFrame) {
    return {
      durationMs,
      audibleStartMs: 0,
      audibleEndMs: durationMs,
      fadeOutStartMs: durationMs
    };
  }

  const audibleStartMs = Math.round(((startFrame * frameLen) / sampleRate) * 1000);
  const audibleEndMs = Math.min(
    durationMs,
    Math.round((((endFrame + 1) * frameLen) / sampleRate) * 1000)
  );

  // Estimate fadeOutStartMs by finding where trailing smoothed energy drops below -12 dB
  // relative to the active region's 75th-percentile RMS.
  const activeValues: number[] = [];
  for (let f = startFrame; f <= endFrame; f += 1) {
    if (frameRms[f] >= silenceThreshold) {
      activeValues.push(frameRms[f]);
    }
  }
  activeValues.sort((a, b) => a - b);
  const referenceRms =
    activeValues.length > 0
      ? activeValues[Math.floor(activeValues.length * 0.75)]
      : peakRms;
  const fadeThreshold = Math.max(silenceThreshold, referenceRms * 0.25);

  const smoothRadius = 4; // ~90 ms window
  let fadeFrame = endFrame;
  for (let f = endFrame; f >= startFrame; f -= 1) {
    const winStart = Math.max(startFrame, f - smoothRadius);
    const winEnd = Math.min(endFrame, f + smoothRadius);
    let sum = 0;
    for (let k = winStart; k <= winEnd; k += 1) {
      sum += frameRms[k];
    }
    const avg = sum / (winEnd - winStart + 1);
    if (avg >= fadeThreshold) {
      fadeFrame = f;
      break;
    }
  }

  const fadeOutStartMs = Math.max(
    audibleStartMs,
    Math.min(audibleEndMs, Math.round((((fadeFrame + 1) * frameLen) / sampleRate) * 1000))
  );

  return {
    durationMs,
    audibleStartMs,
    audibleEndMs,
    fadeOutStartMs
  };
}

function estimateBpm(
  samples: Float32Array,
  sampleRate: number
): { bpm: number; bpmConfidence: number } {
  if (samples.length < sampleRate) {
    return { bpm: 0, bpmConfidence: 0 };
  }

  // Hop ~10 ms for fine rhythmic resolution across 70-180 BPM.
  const hopSize = Math.max(64, Math.round(sampleRate * 0.01));
  const frameSize = resolvePowerOfTwo(hopSize * 2);
  const numFrames = Math.floor((samples.length - frameSize) / hopSize) + 1;
  if (numFrames < 32) {
    return { bpm: 0, bpmConfidence: 0 };
  }

  const onsetRateHz = sampleRate / hopSize;
  const onset = new Float64Array(numFrames);
  let prevSpectrum: Float32Array | null = null;
  let prevRms = 0;

  for (let f = 0; f < numFrames; f += 1) {
    const offset = f * hopSize;
    const frame = samples.subarray(offset, offset + frameSize);

    let sumSq = 0;
    for (let i = 0; i < frame.length; i += 1) {
      sumSq += frame[i] * frame[i];
    }
    const rms = Math.sqrt(sumSq / frame.length);
    const mag = computeMagnitudeSpectrum(frame, frameSize);

    if (prevSpectrum) {
      let flux = 0;
      for (let k = 1; k < mag.length; k += 1) {
        const diff = mag[k] - prevSpectrum[k];
        if (diff > 0) flux += diff;
      }
      const energyDelta = Math.max(0, rms - prevRms);
      onset[f] = flux + energyDelta * 8;
    }
    prevSpectrum = mag;
    prevRms = rms;
  }

  // Local mean subtraction and half-wave rectification to remove steady-state bias.
  const meanRadius = Math.max(4, Math.round(onsetRateHz * 0.15));
  const centered = new Float64Array(numFrames);
  let energySum = 0;

  for (let f = 0; f < numFrames; f += 1) {
    const lo = Math.max(0, f - meanRadius);
    const hi = Math.min(numFrames - 1, f + meanRadius);
    let localSum = 0;
    for (let k = lo; k <= hi; k += 1) {
      localSum += onset[k];
    }
    const localMean = localSum / (hi - lo + 1);
    const val = Math.max(0, onset[f] - localMean);
    centered[f] = val;
    energySum += val * val;
  }

  if (energySum <= 1e-12) {
    return { bpm: 0, bpmConfidence: 0 };
  }

  const minBpm = 60;
  const maxBpm = 200;
  const minLag = Math.max(2, Math.floor((60 * onsetRateHz) / maxBpm));
  const maxLag = Math.min(numFrames - 2, Math.ceil((60 * onsetRateHz) / minBpm));
  if (maxLag <= minLag) {
    return { bpm: 0, bpmConfidence: 0 };
  }

  const acf = new Float64Array(maxLag + 1);
  for (let lag = minLag; lag <= maxLag; lag += 1) {
    let dot = 0;
    const count = numFrames - lag;
    for (let i = 0; i < count; i += 1) {
      dot += centered[i] * centered[i + lag];
    }
    acf[lag] = dot / count;
  }

  // Score lags with harmonic reinforcement and log-Gaussian tempo prior centered at 120 BPM,
  // favoring the 70-180 BPM range.
  let bestLag = minLag;
  let bestScore = -1;
  let rawSum = 0;
  let rawCount = 0;

  for (let lag = minLag; lag <= maxLag; lag += 1) {
    const tempo = (60 * onsetRateHz) / lag;
    const logDist = Math.log2(tempo / 120) / 0.55;
    let prior = Math.exp(-0.5 * logDist * logDist);
    if (tempo >= 70 && tempo <= 180) {
      prior *= 1.15;
    } else {
      prior *= 0.65;
    }

    const doubleLag = lag * 2;
    const harmonicBoost = doubleLag <= maxLag ? acf[doubleLag] * 0.35 : 0;
    const score = (acf[lag] + harmonicBoost) * prior;

    rawSum += acf[lag];
    rawCount += 1;
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  // Parabolic interpolation around bestLag for sub-frame BPM accuracy.
  let refinedLag = bestLag;
  if (bestLag > minLag && bestLag < maxLag) {
    const y0 = acf[bestLag - 1];
    const y1 = acf[bestLag];
    const y2 = acf[bestLag + 1];
    const denom = y0 - 2 * y1 + y2;
    if (Math.abs(denom) > 1e-12) {
      const shift = Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / denom));
      refinedLag = bestLag + shift;
    }
  }

  let bpm = (60 * onsetRateHz) / refinedLag;
  while (bpm < 70 && bpm * 2 <= 180) {
    bpm *= 2;
  }
  while (bpm > 180 && bpm / 2 >= 70) {
    bpm /= 2;
  }

  const avgAcf = rawSum / Math.max(1, rawCount);
  const peakAcf = acf[bestLag];
  const confidence =
    peakAcf > 0 ? Math.max(0, Math.min(1, 1 - avgAcf / Math.max(peakAcf, 1e-12))) : 0;

  return {
    bpm: Math.round(bpm * 10) / 10,
    bpmConfidence: Math.round(confidence * 1000) / 1000
  };
}

function pearsonCorrelation(a: number[], b: number[]): number {
  const n = a.length;
  let meanA = 0;
  let meanB = 0;
  for (let i = 0; i < n; i += 1) {
    meanA += a[i];
    meanB += b[i];
  }
  meanA /= n;
  meanB /= n;

  let num = 0;
  let denA = 0;
  let denB = 0;
  for (let i = 0; i < n; i += 1) {
    const da = a[i] - meanA;
    const db = b[i] - meanB;
    num += da * db;
    denA += da * da;
    denB += db * db;
  }
  const denom = Math.sqrt(denA * denB);
  return denom > 1e-12 ? num / denom : 0;
}

function estimateMusicalKey(
  samples: Float32Array,
  sampleRate: number
): { keyLabel: string; keyConfidence: number } {
  if (samples.length < 1024) {
    return { keyLabel: 'Unknown', keyConfidence: 0 };
  }

  const fftSize = Math.min(4096, largestPowerOfTwoAtMost(samples.length));
  const maxFrames = 24;
  const usableSpan = Math.max(0, samples.length - fftSize);
  const frameCount = Math.min(maxFrames, Math.max(1, Math.floor(samples.length / fftSize)));

  const chroma = new Array<number>(12).fill(0);
  const binWidthHz = sampleRate / fftSize;
  const minFreq = 65.41; // C2
  const maxFreq = Math.min(2093.0, sampleRate / 2); // C7 or Nyquist

  for (let f = 0; f < frameCount; f += 1) {
    const offset =
      frameCount === 1
        ? 0
        : Math.floor(((f + 0.5) / frameCount) * usableSpan);
    const mag = computeMagnitudeSpectrum(samples.subarray(offset, offset + fftSize), fftSize);

    const startBin = Math.max(1, Math.ceil(minFreq / binWidthHz));
    const endBin = Math.min(mag.length - 1, Math.floor(maxFreq / binWidthHz));

    for (let b = startBin; b <= endBin; b += 1) {
      const freq = b * binWidthHz;
      const midi = 69 + 12 * Math.log2(freq / 440);
      const pitchClass = ((Math.round(midi) % 12) + 12) % 12;
      const energy = mag[b] * mag[b];
      chroma[pitchClass] += energy;
    }
  }

  const totalChroma = chroma.reduce((acc, v) => acc + v, 0);
  if (totalChroma <= 1e-12) {
    return { keyLabel: 'Unknown', keyConfidence: 0 };
  }

  for (let i = 0; i < 12; i += 1) {
    chroma[i] /= totalChroma;
  }

  let bestLabel = 'Unknown';
  let bestCorr = -Infinity;
  let secondBestCorr = -Infinity;

  for (let root = 0; root < 12; root += 1) {
    const rotated = new Array<number>(12);
    for (let i = 0; i < 12; i += 1) {
      rotated[i] = chroma[(root + i) % 12];
    }

    const majorCorr = pearsonCorrelation(rotated, TEMPERLEY_MAJOR_PROFILE);
    if (majorCorr > bestCorr) {
      secondBestCorr = bestCorr;
      bestCorr = majorCorr;
      bestLabel = `${PITCH_CLASS_NAMES[root]} Major`;
    } else if (majorCorr > secondBestCorr) {
      secondBestCorr = majorCorr;
    }

    const minorCorr = pearsonCorrelation(rotated, TEMPERLEY_MINOR_PROFILE);
    if (minorCorr > bestCorr) {
      secondBestCorr = bestCorr;
      bestCorr = minorCorr;
      bestLabel = `${PITCH_CLASS_NAMES[root]} Minor`;
    } else if (minorCorr > secondBestCorr) {
      secondBestCorr = minorCorr;
    }
  }

  const normalizedConf = Math.max(0, Math.min(1, (bestCorr + 1) / 2));
  return {
    keyLabel: bestLabel,
    keyConfidence: Math.round(normalizedConf * 1000) / 1000
  };
}

/**
 * Computes audible start/end/fade-out bounds, rhythmic tempo (BPM), and Temperley musical key
 * from raw PCM samples.
 */
export function analyzeRhythmAndBounds(
  pcm: PcmSamples,
  sampleRate: number
): RhythmAndBoundsResult {
  const safeRate = Math.max(8000, Math.floor(sampleRate || DEFAULT_ANALYSIS_SAMPLE_RATE));
  const normalized = toNormalizedFloat32(pcm);

  const bounds = estimateAudibleBounds(normalized, safeRate);
  const { bpm, bpmConfidence } = estimateBpm(normalized, safeRate);
  const { keyLabel, keyConfidence } = estimateMusicalKey(normalized, safeRate);

  return {
    ...bounds,
    bpm,
    bpmConfidence,
    keyLabel,
    keyConfidence
  };
}

/**
 * Decodes a local audio file at 44.1 kHz (32-bit PCM when inspecting 24-bit containers)
 * and runs the fake-lossless and bit-depth integrity audit.
 */
export async function auditFileLosslessIntegrity(
  filePath: string,
  storedBitDepth?: number
): Promise<LosslessAuditResult> {
  const sampleFormat: PcmSampleFormat =
    storedBitDepth && storedBitDepth > 16 ? 's32le' : 's16le';
  const pcm = await decodePcmForAnalysis(filePath, {
    sampleRate: DEFAULT_ANALYSIS_SAMPLE_RATE,
    maxSeconds: 60,
    sampleFormat
  });
  return analyzeLosslessIntegrity(pcm, DEFAULT_ANALYSIS_SAMPLE_RATE, storedBitDepth);
}

/**
 * Decodes a local audio file and runs the rhythm, key, and audible-bounds engine.
 */
export async function analyzeFileRhythmAndBounds(
  filePath: string
): Promise<RhythmAndBoundsResult> {
  const pcm = await decodePcmForAnalysis(filePath, {
    sampleRate: 22050,
    maxSeconds: DEFAULT_MAX_SECONDS,
    sampleFormat: 's16le'
  });
  return analyzeRhythmAndBounds(pcm, 22050);
}

/**
 * Registers main-process IPC handlers for lossless integrity and rhythm/key/bounds analysis.
 */
export function initializeAudioAnalysisTools(): void {
  if (ipcInitialized || !ipcMain || typeof ipcMain.handle !== 'function') {
    return;
  }
  ipcInitialized = true;

  ipcMain.handle(
    'audio-analysis:lossless-check',
    async (_, filePath: string, storedBitDepth?: number) => {
      try {
        return await auditFileLosslessIntegrity(filePath, storedBitDepth);
      } catch (error) {
        console.warn('[audio-analysis] lossless-check failed:', filePath, error);
        return null;
      }
    }
  );

  ipcMain.handle('audio-analysis:rhythm', async (_, filePath: string) => {
    try {
      return await analyzeFileRhythmAndBounds(filePath);
    } catch (error) {
      console.warn('[audio-analysis] rhythm analysis failed:', filePath, error);
      return null;
    }
  });
}
