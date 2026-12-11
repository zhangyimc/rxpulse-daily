import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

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
      'loudnorm=I=-16:TP=-1.5:LRA=11',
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
