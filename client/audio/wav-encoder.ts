/**
 * Lightweight, zero-dependency 16 kHz mono PCM16 WAV encoder for browser
 * Push-to-Talk recordings sent to multimodal local AI backends (Gemma 4 audio).
 */

export const TARGET_AUDIO_SAMPLE_RATE = 16_000;
export const SPEECH_FRAME_WINDOW_MS = 50;
/** Minimum 50 ms frame RMS (-40 dBFS) required to treat a PTT clip as speech. */
export const MIN_SPEECH_FRAME_RMS = 0.01;

/**
 * Compute the peak RMS energy across sliding windows (default 50 ms) of mono
 * Float32 PCM samples. Unlike whole-clip RMS (which dilutes short utterances
 * inside a longer PTT hold) or raw peak (which a single key click can spike),
 * max-frame RMS reliably separates speech bursts from silence/hum.
 */
export function computeMaxFrameRms(
  samples: Float32Array,
  sampleRate: number,
  windowMs = SPEECH_FRAME_WINDOW_MS,
): number {
  if (samples.length === 0 || sampleRate <= 0) return 0;
  const windowSize = Math.max(1, Math.round((sampleRate * windowMs) / 1000));
  if (samples.length <= windowSize) {
    let sumSq = 0;
    for (let i = 0; i < samples.length; i++) {
      sumSq += samples[i] * samples[i];
    }
    return Math.sqrt(sumSq / samples.length);
  }

  let sumSq = 0;
  for (let i = 0; i < windowSize; i++) {
    sumSq += samples[i] * samples[i];
  }
  let maxMeanSq = sumSq / windowSize;

  for (let i = windowSize; i < samples.length; i++) {
    const incoming = samples[i];
    const outgoing = samples[i - windowSize];
    sumSq += incoming * incoming - outgoing * outgoing;
    if (sumSq < 0) sumSq = 0;
    const meanSq = sumSq / windowSize;
    if (meanSq > maxMeanSq) {
      maxMeanSq = meanSq;
    }
  }

  return Math.sqrt(maxMeanSq);
}

/**
 * Downsample mono Float32 PCM samples via linear interpolation.
 */
export function downsampleFloat32(
  input: Float32Array,
  inputSampleRate: number,
  targetSampleRate: number,
): Float32Array {
  if (
    input.length === 0 ||
    inputSampleRate <= 0 ||
    targetSampleRate <= 0 ||
    inputSampleRate === targetSampleRate
  ) {
    return input;
  }

  const ratio = inputSampleRate / targetSampleRate;
  const outLength = Math.max(1, Math.round(input.length / ratio));
  const output = new Float32Array(outLength);

  for (let i = 0; i < outLength; i++) {
    const srcPos = i * ratio;
    const low = Math.floor(srcPos);
    const high = Math.min(input.length - 1, low + 1);
    const frac = srcPos - low;
    output[i] = input[low] * (1 - frac) + input[high] * frac;
  }

  return output;
}

/**
 * Encode mono Float32 PCM samples ([-1, 1]) into a standard 44-byte header
 * RIFF/WAVE PCM16 little-endian byte buffer.
 */
export function encodePcm16MonoWav(
  samples: Float32Array,
  sampleRate: number,
): Uint8Array {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);
  const dataSize = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // PCM format = 1
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    const int16 = clamped < 0
      ? Math.round(clamped * 0x8000)
      : Math.round(clamped * 0x7fff);
    view.setInt16(offset, int16, true);
    offset += 2;
  }

  return new Uint8Array(buffer);
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

/**
 * Convert a Uint8Array to base64 safely in chunks (avoids call-stack overflow).
 */
export function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + chunkSize));
    let chunk = "";
    for (let j = 0; j < slice.length; j++) {
      chunk += String.fromCharCode(slice[j]);
    }
    binary += chunk;
  }
  return btoa(binary);
}

/**
 * Decode an encoded browser `MediaRecorder` audio Blob (webm/ogg/mp4) into
 * mono 16 kHz PCM16 WAV base64 suitable for Ollama/Gemma 4 `input_audio`.
 */
export async function blobToWavBase64(
  blob: Blob,
  targetSampleRate = TARGET_AUDIO_SAMPLE_RATE,
): Promise<{
  readonly base64: string;
  readonly durationSec: number;
  readonly maxFrameRms: number;
}> {
  const arrayBuffer = await blob.arrayBuffer();
  const g = globalThis as Record<string, unknown>;
  const AudioCtx = (g.AudioContext ?? g.webkitAudioContext) as
    | (new () => AudioContext)
    | undefined;
  if (!AudioCtx) {
    throw new Error("Web Audio API unavailable for WAV encoding");
  }

  const ctx = new AudioCtx();
  try {
    const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
    const numChannels = decoded.numberOfChannels;
    const length = decoded.length;
    const mono = new Float32Array(length);

    if (numChannels === 1) {
      mono.set(decoded.getChannelData(0));
    } else {
      for (let ch = 0; ch < numChannels; ch++) {
        const channelData = decoded.getChannelData(ch);
        for (let i = 0; i < length; i++) {
          mono[i] += channelData[i] / numChannels;
        }
      }
    }

    const resampled = downsampleFloat32(
      mono,
      decoded.sampleRate,
      targetSampleRate,
    );
    const maxFrameRms = computeMaxFrameRms(resampled, targetSampleRate);
    const wavBytes = encodePcm16MonoWav(resampled, targetSampleRate);
    return {
      base64: uint8ArrayToBase64(wavBytes),
      durationSec: decoded.duration,
      maxFrameRms,
    };
  } finally {
    void ctx.close().catch(() => {});
  }
}
