import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/**
 * Level active-speech RMS across 16-bit LE mono PCM chunks so separate TTS segments
 * match in perceived loudness without clipping, adding short linear boundary fades.
 * @param {Buffer[]} chunks
 * @param {{ sampleRate?: number, targetRms?: number, maxGain?: number, minGain?: number, fadeMs?: number }} [options]
 * @returns {Buffer[]}
 */
export function levelPcmChunks(
  chunks,
  { sampleRate = 24000, targetRms = 4200, maxGain = 2.4, minGain = 0.4, fadeMs = 10 } = {}
) {
  if (!Array.isArray(chunks) || chunks.length === 0) return [];
  const fadeSamplesTarget = Math.max(0, Math.round((sampleRate * fadeMs) / 1000));

  return chunks.map((chunk) => {
    if (!Buffer.isBuffer(chunk) || chunk.length < 2) {
      return Buffer.isBuffer(chunk) ? Buffer.from(chunk) : Buffer.alloc(0);
    }

    const sampleCount = Math.floor(chunk.length / 2);
    let activeSumSq = 0;
    let activeCount = 0;
    let allSumSq = 0;
    let maxAbs = 0;

    for (let i = 0; i < sampleCount; i += 1) {
      const s = chunk.readInt16LE(i * 2);
      const abs = Math.abs(s);
      if (abs > maxAbs) maxAbs = abs;
      const sq = s * s;
      allSumSq += sq;
      if (abs >= 250) {
        activeSumSq += sq;
        activeCount += 1;
      }
    }

    const rms =
      activeCount > 0
        ? Math.sqrt(activeSumSq / activeCount)
        : Math.sqrt(allSumSq / Math.max(1, sampleCount));
    let gain = rms > 0 ? Math.min(maxGain, Math.max(minGain, targetRms / rms)) : 1;
    if (maxAbs > 0) {
      gain = Math.min(gain, 31000 / maxAbs);
    }

    const out = Buffer.alloc(chunk.length);
    const fadeLen = Math.min(Math.floor(sampleCount / 2), fadeSamplesTarget);

    for (let i = 0; i < sampleCount; i += 1) {
      let env = 1;
      if (fadeLen > 0) {
        if (i < fadeLen) env = i / fadeLen;
        else if (i >= sampleCount - fadeLen) env = (sampleCount - 1 - i) / fadeLen;
      }
      const scaled = Math.round(chunk.readInt16LE(i * 2) * gain * env);
      out.writeInt16LE(Math.max(-32768, Math.min(32767, scaled)), i * 2);
    }
    if (chunk.length % 2 === 1) {
      out[chunk.length - 1] = chunk[chunk.length - 1];
    }
    return out;
  });
}

/**
 * Concatenate raw 16-bit LE mono PCM chunks with silence gaps between segments.
 * @param {Buffer[]} chunks
 * @param {number} [sampleRate=24000]
 * @param {number} [gapSeconds=0.35]
 * @returns {Buffer}
 */
export function concatPcmWithSilence(chunks, sampleRate = 24000, gapSeconds = 0.35) {
  if (!Array.isArray(chunks) || chunks.length === 0) {
    return Buffer.alloc(0);
  }
  const gapSamples = Math.max(0, Math.round(sampleRate * gapSeconds));
  const silence = Buffer.alloc(gapSamples * 2); // 16-bit mono = 2 bytes/sample
  const parts = [];

  chunks.forEach((chunk, index) => {
    if (index > 0 && silence.length > 0) {
      parts.push(silence);
    }
    parts.push(chunk);
  });

  return Buffer.concat(parts);
}

/**
 * Compute duration in seconds from raw PCM byte length.
 * @param {number} pcmByteLength
 * @param {number} [sampleRate=24000]
 * @param {number} [channels=1]
 * @param {number} [bitDepth=16]
 * @returns {number}
 */
export function computePcmDurationSeconds(
  pcmByteLength,
  sampleRate = 24000,
  channels = 1,
  bitDepth = 16
) {
  const bytesPerSecond = sampleRate * channels * (bitDepth / 8);
  if (!bytesPerSecond || pcmByteLength <= 0) return 0;
  return Math.round(pcmByteLength / bytesPerSecond);
}

/**
 * Wrap raw PCM bytes in a standard RIFF/WAVE header.
 * @param {Buffer} pcmBuffer
 * @param {number} [sampleRate=24000]
 * @param {number} [channels=1]
 * @param {number} [bitDepth=16]
 * @returns {Buffer}
 */
export function pcmToWavBuffer(pcmBuffer, sampleRate = 24000, channels = 1, bitDepth = 16) {
  const header = Buffer.alloc(44);
  const byteRate = sampleRate * channels * (bitDepth / 8);
  const blockAlign = channels * (bitDepth / 8);
  const dataSize = pcmBuffer.length;

  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16); // PCM fmt chunk size
  header.writeUInt16LE(1, 20); // AudioFormat = 1 (PCM)
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitDepth, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataSize, 40);

  return Buffer.concat([header, pcmBuffer]);
}

async function tryRunEncoder(cmd, args) {
  try {
    await execFileAsync(cmd, args, { timeout: 120000 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Encode raw PCM audio to MP3 (via ffmpeg), M4A (via macOS afconvert), or fallback WAV.
 * @param {object} params
 * @returns {Promise<{ filename: string, mimeType: string, sizeBytes: number, durationSeconds: number }>}
 */
export async function encodeAudioFile({ pcmBuffer, sampleRate = 24000, outDir, baseName }) {
  await fs.mkdir(outDir, { recursive: true });
  const durationSeconds = computePcmDurationSeconds(pcmBuffer.length, sampleRate, 1, 16);
  const wavBuffer = pcmToWavBuffer(pcmBuffer, sampleRate, 1, 16);
  const tempWavPath = path.join(outDir, `${baseName}.tmp.wav`);
  await fs.writeFile(tempWavPath, wavBuffer);

  let finalPath = '';
  let filename = '';
  let mimeType = '';

  try {
    // 1. Prefer ffmpeg -> MP3 48k mono (available on GitHub Actions ubuntu-latest)
    const mp3Name = `${baseName}.mp3`;
    const mp3Path = path.join(outDir, mp3Name);
    const ffmpegOk = await tryRunEncoder('ffmpeg', [
      '-y',
      '-i',
      tempWavPath,
      '-af',
      'highpass=f=75,loudnorm=I=-16:TP=-1.5:LRA=9',
      '-codec:a',
      'libmp3lame',
      '-b:a',
      '48k',
      '-ac',
      '1',
      '-ar',
      String(sampleRate),
      mp3Path,
    ]);

    if (ffmpegOk) {
      finalPath = mp3Path;
      filename = mp3Name;
      mimeType = 'audio/mpeg';
    } else {
      // 2. Fall back to macOS afconvert -> AAC M4A 48k
      const m4aName = `${baseName}.m4a`;
      const m4aPath = path.join(outDir, m4aName);
      const afconvertOk = await tryRunEncoder('afconvert', [
        '-f',
        'm4af',
        '-d',
        'aac',
        '-b',
        '48000',
        tempWavPath,
        m4aPath,
      ]);

      if (afconvertOk) {
        finalPath = m4aPath;
        filename = m4aName;
        mimeType = 'audio/mp4';
      } else {
        // 3. Final fallback -> keep standard WAV
        const wavName = `${baseName}.wav`;
        const wavPath = path.join(outDir, wavName);
        await fs.rename(tempWavPath, wavPath);
        finalPath = wavPath;
        filename = wavName;
        mimeType = 'audio/wav';
      }
    }

    const stat = await fs.stat(finalPath);
    return {
      filename,
      mimeType,
      sizeBytes: stat.size,
      durationSeconds,
    };
  } finally {
    await fs.unlink(tempWavPath).catch(() => {});
  }
}
