import { describe, expect, it } from 'vitest';

import {
  analyzeLosslessIntegrity,
  analyzeRhythmAndBounds,
  computeMagnitudeSpectrum
} from '../src/main/modules/audioAnalysisTools';

function generateSinePcm(
  frequencyHz: number,
  sampleRate: number,
  sampleCount: number,
  amplitude = 0.8
): Float32Array {
  const out = new Float32Array(sampleCount);
  const omega = (2 * Math.PI * frequencyHz) / sampleRate;
  for (let i = 0; i < sampleCount; i += 1) {
    out[i] = amplitude * Math.sin(omega * i);
  }
  return out;
}

function generateBandMultiTone(
  sampleRate: number,
  durationSec: number,
  maxFrequencyHz: number
): Float32Array {
  const totalSamples = Math.floor(sampleRate * durationSec);
  const out = new Float32Array(totalSamples);
  const freqs: number[] = [];
  for (let f = 1000; f <= maxFrequencyHz; f += 350) {
    freqs.push(f);
  }
  const scale = 0.8 / Math.max(1, Math.sqrt(freqs.length));
  for (let i = 0; i < totalSamples; i += 1) {
    let sum = 0;
    const t = i / sampleRate;
    for (let j = 0; j < freqs.length; j += 1) {
      // Deterministic phase spread avoids crest-factor spikes.
      sum += Math.sin(2 * Math.PI * freqs[j] * t + j * 1.13);
    }
    out[i] = sum * scale;
  }
  return out;
}

function generatePulseTrainPcm(options: {
  sampleRate: number;
  bpm: number;
  durationSec: number;
  leadingSilenceSec: number;
  trailingSilenceSec: number;
}): Float32Array {
  const { sampleRate, bpm, durationSec, leadingSilenceSec, trailingSilenceSec } = options;
  const totalSamples = Math.floor(sampleRate * durationSec);
  const out = new Float32Array(totalSamples);
  const startSample = Math.floor(leadingSilenceSec * sampleRate);
  const endSample = Math.floor((durationSec - trailingSilenceSec) * sampleRate);
  const beatIntervalSamples = Math.round((60 / bpm) * sampleRate);
  const pulseLen = Math.floor(0.035 * sampleRate);

  for (let pos = startSample; pos < endSample; pos += beatIntervalSamples) {
    for (let k = 0; k < pulseLen && pos + k < endSample; k += 1) {
      const env = Math.exp(-k / (sampleRate * 0.008));
      const tone =
        Math.sin((2 * Math.PI * 120 * k) / sampleRate) * 0.7 +
        Math.sin((2 * Math.PI * 261.63 * k) / sampleRate) * 0.3;
      out[pos + k] += env * tone;
    }
  }

  return out;
}

describe('Phase C: Audio Analysis Tools (FFT, Lossless Auditor & Rhythm/Key/Bounds Engine)', () => {
  it('computes accurate peak frequency with computeMagnitudeSpectrum', () => {
    const sampleRate = 44100;
    const fftSize = 4096;
    const targetHz = 1000;
    const sine = generateSinePcm(targetHz, sampleRate, fftSize);

    const spectrum = computeMagnitudeSpectrum(sine, fftSize);
    expect(spectrum.length).toBe(fftSize / 2 + 1);

    let peakBin = 0;
    let peakMag = -1;
    for (let i = 1; i < spectrum.length; i += 1) {
      if (spectrum[i] > peakMag) {
        peakMag = spectrum[i];
        peakBin = i;
      }
    }

    const detectedHz = (peakBin * sampleRate) / fftSize;
    const binWidthHz = sampleRate / fftSize;
    expect(Math.abs(detectedHz - targetHz)).toBeLessThanOrEqual(binWidthHz);
  });

  it('flags a 14 kHz band-limited signal as suspected upscale while passing full-band audio', () => {
    const sampleRate = 44100;

    const bandLimited14k = generateBandMultiTone(sampleRate, 1.5, 14000);
    const upscaleAudit = analyzeLosslessIntegrity(bandLimited14k, sampleRate, 16);

    expect(upscaleAudit.isSuspectedUpscale).toBe(true);
    expect(upscaleAudit.cutoffHz).toBeGreaterThanOrEqual(13500);
    expect(upscaleAudit.cutoffHz).toBeLessThan(20500);
    expect(upscaleAudit.cutoffDropDb).toBeGreaterThan(25);

    const fullBand = generateBandMultiTone(sampleRate, 1.5, 21800);
    const losslessAudit = analyzeLosslessIntegrity(fullBand, sampleRate, 16);

    expect(losslessAudit.isSuspectedUpscale).toBe(false);
    expect(losslessAudit.cutoffHz).toBeGreaterThanOrEqual(20500);
  });

  it('detects 16-bit audio padded inside a 24-bit container', () => {
    const sampleRate = 44100;
    const samples = new Int32Array(8192);
    for (let i = 0; i < samples.length; i += 1) {
      const s16 = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 20000);
      // Left-align 16-bit PCM into 32-bit container (low 16 bits zeroed).
      samples[i] = s16 << 16;
    }

    const audit = analyzeLosslessIntegrity(samples, sampleRate, 24);
    expect(audit.effectiveBitDepth).toBe(16);
    expect(audit.storedBitDepth).toBe(24);
    expect(audit.isPaddedBitDepth).toBe(true);
  });

  it('detects 120 BPM pulse train and accurate audible start/end bounds', () => {
    const sampleRate = 22050;
    const pcm = generatePulseTrainPcm({
      sampleRate,
      bpm: 120,
      durationSec: 8,
      leadingSilenceSec: 0.6,
      trailingSilenceSec: 0.8
    });

    const result = analyzeRhythmAndBounds(pcm, sampleRate);

    expect(result.bpm).toBeGreaterThanOrEqual(118);
    expect(result.bpm).toBeLessThanOrEqual(122);
    expect(result.audibleStartMs).toBeGreaterThanOrEqual(550);
    expect(result.audibleStartMs).toBeLessThanOrEqual(650);
    expect(result.audibleEndMs).toBeGreaterThanOrEqual(6500);
    expect(result.audibleEndMs).toBeLessThanOrEqual(7300);
    expect(result.fadeOutStartMs).toBeGreaterThanOrEqual(result.audibleStartMs);
    expect(result.fadeOutStartMs).toBeLessThanOrEqual(result.audibleEndMs);
  });

  it('estimates C Major musical key from a harmonic C Major triad', () => {
    const sampleRate = 22050;
    const length = sampleRate * 2;
    const pcm = new Float32Array(length);
    const cMajorFreqs = [261.63, 329.63, 392.0, 523.25];
    for (let i = 0; i < length; i += 1) {
      const t = i / sampleRate;
      let val = 0;
      for (const freq of cMajorFreqs) {
        val += Math.sin(2 * Math.PI * freq * t);
      }
      pcm[i] = val * 0.2;
    }

    const result = analyzeRhythmAndBounds(pcm, sampleRate);
    expect(result.keyLabel).toBe('C Major');
    expect(result.keyConfidence).toBeGreaterThan(0.5);
  });
});
