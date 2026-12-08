import {
  DEFAULT_PTT_RELEASE_DELAY_MS,
  normalizePttReleaseDelayMs,
  type SttEngine,
} from "../../shared/types.ts";
import { blobToWavBase64, MIN_SPEECH_FRAME_RMS } from "./wav-encoder.ts";

/**
 * Browser-native Voice, Speech & Audio Subsystem (Thesis Ch. 6.3, 10.8, 11.4, Fig. 36;
 * Req. 4, 5, 14-15, 32-35).
 *
 * Encapsulates:
 * - ReadyChime (Web Audio API two-tone confirmation on exercise ready)
 * - SpeechSynthesisAdapter (Pilot TTS readbacks & check-ins with PTT lockout)
 * - MediaRecorderService (Keep / Play last PTT voice recording in memory)
 * - SpeechRecognitionAdapter (Push-to-Talk Space STT with graceful feature detection)
 */

interface SpeechRecognitionAlternativeLike {
  readonly transcript: string;
}

interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  readonly [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  readonly resultIndex: number;
  readonly results: {
    readonly length: number;
    readonly [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionErrorEventLike {
  readonly error: string;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  const g = globalThis as Record<string, unknown>;
  const ctor = g.SpeechRecognition ?? g.webkitSpeechRecognition;
  return typeof ctor === "function" ? (ctor as SpeechRecognitionCtor) : null;
}

function getAudioContextCtor(): (new () => AudioContext) | null {
  const g = globalThis as Record<string, unknown>;
  const ctor = g.AudioContext ?? g.webkitAudioContext;
  return typeof ctor === "function" ? (ctor as new () => AudioContext) : null;
}

// ---------------------------------------------------------------------------
// ReadyChime (Web Audio API — Req. 5)
// ---------------------------------------------------------------------------

export class ReadyChime {
  #ctx: AudioContext | null = null;

  unlock(): void {
    const Ctor = getAudioContextCtor();
    if (!Ctor) return;
    try {
      if (!this.#ctx) {
        this.#ctx = new Ctor();
      }
      if (this.#ctx.state === "suspended") {
        void this.#ctx.resume().catch(() => {});
      }
    } catch {
      // Ignore restricted audio environments
    }
  }

  play(): void {
    const Ctor = getAudioContextCtor();
    if (!Ctor) return;
    try {
      if (!this.#ctx) {
        this.#ctx = new Ctor();
      }
      if (this.#ctx.state === "suspended") {
        void this.#ctx.resume().catch(() => {});
      }
      const ctx = this.#ctx;
      const now = ctx.currentTime;
      this.#scheduleTone(ctx, 880, now, 0.09);
      this.#scheduleTone(ctx, 1174.66, now + 0.105, 0.14);
    } catch {
      // Ignore autoplay errors
    }
  }

  #scheduleTone(
    ctx: AudioContext,
    freqHz: number,
    startTime: number,
    durationSec: number,
  ): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(freqHz, startTime);

    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.exponentialRampToValueAtTime(0.14, startTime + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + durationSec);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(startTime);
    osc.stop(startTime + durationSec + 0.01);
  }
}

// ---------------------------------------------------------------------------
// SpeechSynthesisAdapter (Pilot TTS & PTT Lockout — Req. 15, 35)
// ---------------------------------------------------------------------------

export class SpeechSynthesisAdapter {
  readonly #onStateChange: (active: boolean) => void;
  readonly #queue: { readonly text: string; readonly lang: string }[] = [];
  #speaking = false;
  #safetyTimer: ReturnType<typeof globalThis.setTimeout> | undefined;

  constructor(onStateChange: (active: boolean) => void) {
    this.#onStateChange = onStateChange;
  }

  get isSupported(): boolean {
    return typeof globalThis.speechSynthesis !== "undefined" &&
      typeof globalThis.SpeechSynthesisUtterance !== "undefined";
  }

  get isSpeaking(): boolean {
    return this.#speaking;
  }

  prime(): void {
    if (!this.isSupported) return;
    try {
      globalThis.speechSynthesis.getVoices();
    } catch {
      // Ignore
    }
  }

  speak(text: string, lang: string): void {
    const trimmed = text.trim();
    if (!trimmed || !this.isSupported) return;
    this.#queue.push({ text: trimmed, lang });
    if (!this.#speaking) {
      this.#speakNext();
    }
  }

  cancelAll(): void {
    this.#queue.length = 0;
    this.#clearSafetyTimer();
    if (this.isSupported) {
      try {
        globalThis.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
    if (this.#speaking) {
      this.#speaking = false;
      this.#onStateChange(false);
    }
  }

  #speakNext(): void {
    this.#clearSafetyTimer();
    const item = this.#queue.shift();
    if (!item) {
      if (this.#speaking) {
        this.#speaking = false;
        this.#onStateChange(false);
      }
      return;
    }

    if (!this.#speaking) {
      this.#speaking = true;
      this.#onStateChange(true);
    }

    try {
      const utterance = new SpeechSynthesisUtterance(item.text);
      utterance.lang = item.lang;
      utterance.rate = 1.06;
      const voice = this.#pickVoice(item.lang);
      if (voice) {
        utterance.voice = voice;
      }

      let finished = false;
      const complete = () => {
        if (finished) return;
        finished = true;
        this.#clearSafetyTimer();
        this.#speakNext();
      };

      utterance.onend = complete;
      utterance.onerror = complete;

      // Safety timer prevents permanent PTT lockout if browser swallows onend
      const timeoutMs = Math.max(4000, item.text.length * 120 + 2500);
      this.#safetyTimer = globalThis.setTimeout(complete, timeoutMs);

      globalThis.speechSynthesis.speak(utterance);
    } catch {
      this.#speakNext();
    }
  }

  #pickVoice(lang: string): SpeechSynthesisVoice | null {
    try {
      const voices = globalThis.speechSynthesis.getVoices();
      if (!voices || voices.length === 0) return null;
      const lower = lang.toLowerCase();
      const exact = voices.find((v) => v.lang.toLowerCase() === lower);
      if (exact) return exact;
      const prefix = lower.split("-")[0];
      return (
        voices.find((v) => v.lang.toLowerCase().startsWith(prefix)) ?? null
      );
    } catch {
      return null;
    }
  }

  #clearSafetyTimer(): void {
    if (this.#safetyTimer !== undefined) {
      globalThis.clearTimeout(this.#safetyTimer);
      this.#safetyTimer = undefined;
    }
  }
}

// ---------------------------------------------------------------------------
// MediaRecorderService (Keep / Play — Req. 33-34)
// ---------------------------------------------------------------------------

export class MediaRecorderService {
  readonly #onRecordingAvailable: (available: boolean) => void;
  readonly #onClipRecorded: ((blob: Blob) => void) | undefined;
  #stream: MediaStream | null = null;
  #acquirePromise: Promise<MediaStream | null> | null = null;
  #recorder: MediaRecorder | null = null;
  #chunks: Blob[] = [];
  #lastClipUrl: string | null = null;
  #playbackAudio: HTMLAudioElement | null = null;
  #permissionDenied = false;

  constructor(
    onRecordingAvailable: (available: boolean) => void,
    onClipRecorded?: (blob: Blob) => void,
  ) {
    this.#onRecordingAvailable = onRecordingAvailable;
    this.#onClipRecorded = onClipRecorded;
  }

  get isSupported(): boolean {
    return (
      typeof globalThis.navigator !== "undefined" &&
      typeof globalThis.navigator.mediaDevices?.getUserMedia === "function" &&
      typeof globalThis.MediaRecorder !== "undefined"
    );
  }

  get hasRecording(): boolean {
    return this.#lastClipUrl !== null;
  }

  /**
   * Request and cache microphone access up front (e.g. right after page load)
   * so the browser permission dialog never interrupts the first PTT press.
   */
  requestPermission(): Promise<boolean> {
    return this.#ensureStream().then((stream) => stream !== null);
  }

  #ensureStream(): Promise<MediaStream | null> {
    if (!this.isSupported || this.#permissionDenied) {
      return Promise.resolve(null);
    }
    if (this.#stream) {
      return Promise.resolve(this.#stream);
    }
    if (this.#acquirePromise) {
      return this.#acquirePromise;
    }

    this.#acquirePromise = globalThis.navigator.mediaDevices
      .getUserMedia({ audio: true })
      .then((stream) => {
        this.#stream = stream;
        return stream;
      })
      .catch(() => {
        this.#permissionDenied = true;
        return null;
      })
      .finally(() => {
        this.#acquirePromise = null;
      });

    return this.#acquirePromise;
  }

  async startRecording(isStillActive?: () => boolean): Promise<boolean> {
    const stream = await this.#ensureStream();
    if (!stream || (isStillActive && !isStillActive())) return false;
    try {
      this.#chunks = [];
      const recorder = new MediaRecorder(stream);
      this.#recorder = recorder;

      recorder.ondataavailable = (ev: BlobEvent) => {
        if (ev.data && ev.data.size > 0) {
          this.#chunks.push(ev.data);
        }
      };

      recorder.onstop = () => {
        if (this.#chunks.length === 0) return;
        const mimeType = recorder.mimeType || "audio/webm";
        const blob = new Blob(this.#chunks, { type: mimeType });
        this.#chunks = [];
        if (this.#lastClipUrl) {
          URL.revokeObjectURL(this.#lastClipUrl);
        }
        this.#lastClipUrl = URL.createObjectURL(blob);
        this.#onRecordingAvailable(true);
        this.#onClipRecorded?.(blob);
      };

      recorder.start();
      return true;
    } catch {
      return false;
    }
  }

  stopRecording(): void {
    const rec = this.#recorder;
    this.#recorder = null;
    if (rec && rec.state !== "inactive") {
      try {
        rec.stop();
      } catch {
        // Ignore stop race
      }
    }
  }

  playLastRecording(): boolean {
    if (!this.#lastClipUrl) return false;
    if (this.#playbackAudio) {
      this.#playbackAudio.pause();
      this.#playbackAudio = null;
    }
    const audio = new Audio(this.#lastClipUrl);
    this.#playbackAudio = audio;
    void audio.play().catch(() => {});
    return true;
  }

  dispose(): void {
    this.stopRecording();
    if (this.#playbackAudio) {
      this.#playbackAudio.pause();
      this.#playbackAudio = null;
    }
    if (this.#stream) {
      for (const track of this.#stream.getTracks()) {
        track.stop();
      }
      this.#stream = null;
    }
    this.#permissionDenied = false;
  }
}

// ---------------------------------------------------------------------------
// SpeechRecognitionAdapter (PTT Space STT — Req. 14, 32)
// ---------------------------------------------------------------------------

export class SpeechRecognitionAdapter {
  readonly #onTranscript: (transcript: string) => void;
  readonly #onError: (reason: string) => void;
  #recognition: SpeechRecognitionLike | null = null;
  #finalTranscript = "";
  #interimTranscript = "";
  #dispatched = false;
  #stopFallbackTimer: ReturnType<typeof globalThis.setTimeout> | undefined;

  constructor(
    onTranscript: (transcript: string) => void,
    onError: (reason: string) => void,
  ) {
    this.#onTranscript = onTranscript;
    this.#onError = onError;
  }

  get isSupported(): boolean {
    return getSpeechRecognitionCtor() !== null;
  }

  start(lang: string): boolean {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return false;

    this.#cleanup();
    const rec = new Ctor();
    rec.lang = lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    this.#recognition = rec;
    this.#finalTranscript = "";
    this.#interimTranscript = "";
    this.#dispatched = false;

    rec.onresult = (ev: SpeechRecognitionEventLike) => {
      let finals = "";
      let interims = "";
      for (let i = 0; i < ev.results.length; i++) {
        const res = ev.results[i];
        const text = res[0]?.transcript ?? "";
        if (res.isFinal) {
          finals += `${text} `;
        } else {
          interims += `${text} `;
        }
      }
      this.#finalTranscript = finals.trim();
      this.#interimTranscript = interims.trim();
    };

    rec.onerror = (ev: SpeechRecognitionErrorEventLike) => {
      if (ev.error === "no-speech" || ev.error === "aborted") return;
      this.#onError(`Speech recognition error: ${ev.error}`);
    };

    rec.onend = () => {
      this.#flushTranscript();
    };

    try {
      rec.start();
      return true;
    } catch {
      this.#recognition = null;
      return false;
    }
  }

  stop(): void {
    const rec = this.#recognition;
    if (!rec) return;
    try {
      rec.stop();
    } catch {
      this.#flushTranscript();
      return;
    }
    // Guarantee delivery even if browser delays onend
    this.#stopFallbackTimer = globalThis.setTimeout(() => {
      this.#flushTranscript();
    }, 600);
  }

  abort(): void {
    const rec = this.#recognition;
    this.#cleanup();
    if (rec) {
      try {
        rec.abort();
      } catch {
        // Ignore
      }
    }
  }

  #flushTranscript(): void {
    if (this.#dispatched) return;
    this.#dispatched = true;
    this.#clearStopFallback();
    const combined = `${this.#finalTranscript} ${this.#interimTranscript}`
      .trim();
    this.#recognition = null;
    if (combined.length > 0) {
      this.#onTranscript(combined);
    }
  }

  #clearStopFallback(): void {
    if (this.#stopFallbackTimer !== undefined) {
      globalThis.clearTimeout(this.#stopFallbackTimer);
      this.#stopFallbackTimer = undefined;
    }
  }

  #cleanup(): void {
    this.#clearStopFallback();
    this.#recognition = null;
    this.#finalTranscript = "";
    this.#interimTranscript = "";
    this.#dispatched = false;
  }
}

// ---------------------------------------------------------------------------
// Unified SimAudioFacade
// ---------------------------------------------------------------------------

export interface SimAudioOptions {
  readonly voiceModel: string;
  readonly sttEngine?: SttEngine;
  /** Delay (ms) after releasing PTT before stopping audio recording & STT. Default: 100 ms. */
  readonly pttReleaseDelayMs?: number;
  readonly onPttStateChange: (active: boolean) => void;
  readonly onTtsStateChange: (active: boolean) => void;
  readonly onRecordingAvailable: (available: boolean) => void;
  readonly onTranscript: (transcript: string) => void;
  readonly onAudioClip?: (audioBase64: string, format: "wav") => void;
  readonly onNotice: (text: string, level: "info" | "warn") => void;
}

export class SimAudioFacade {
  readonly #opts: SimAudioOptions;
  readonly #chime = new ReadyChime();
  readonly #tts: SpeechSynthesisAdapter;
  readonly #recorder: MediaRecorderService;
  readonly #stt: SpeechRecognitionAdapter;

  #voiceModel: string;
  #sttEngine: SttEngine;
  #pttReleaseDelayMs: number;
  #pttActive = false;
  #pttUsedAiAudio = false;
  #pttStopTimer: ReturnType<typeof globalThis.setTimeout> | undefined;
  #notifiedSttUnsupported = false;

  constructor(options: SimAudioOptions) {
    this.#opts = options;
    this.#voiceModel = options.voiceModel;
    this.#sttEngine = options.sttEngine ?? "browser";
    this.#pttReleaseDelayMs = normalizePttReleaseDelayMs(
      options.pttReleaseDelayMs,
      DEFAULT_PTT_RELEASE_DELAY_MS,
    );
    this.#tts = new SpeechSynthesisAdapter((active) => {
      this.#opts.onTtsStateChange(active);
    });
    this.#recorder = new MediaRecorderService(
      (available) => this.#opts.onRecordingAvailable(available),
      (blob) => {
        if (this.#pttUsedAiAudio) {
          this.#pttUsedAiAudio = false;
          void this.#dispatchAiAudioBlob(blob);
        }
      },
    );
    this.#stt = new SpeechRecognitionAdapter(
      (transcript) => this.#opts.onTranscript(transcript),
      (reason) => this.#opts.onNotice(reason, "warn"),
    );
  }

  get sttEngine(): SttEngine {
    return this.#sttEngine;
  }

  setSttEngine(engine: SttEngine): void {
    this.#sttEngine = engine;
  }

  get pttReleaseDelayMs(): number {
    return this.#pttReleaseDelayMs;
  }

  setPttReleaseDelayMs(delayMs: number): void {
    this.#pttReleaseDelayMs = normalizePttReleaseDelayMs(
      delayMs,
      this.#pttReleaseDelayMs,
    );
  }

  get isPttActive(): boolean {
    return this.#pttActive;
  }

  get isTtsActive(): boolean {
    return this.#tts.isSpeaking;
  }

  get hasRecording(): boolean {
    return this.#recorder.hasRecording;
  }

  get isSpeechRecognitionSupported(): boolean {
    return this.#stt.isSupported;
  }

  setVoiceModel(voiceModel: string): void {
    this.#voiceModel = voiceModel;
  }

  /** Unlock Web Audio & prime SpeechSynthesis inside user click handlers. */
  unlock(): void {
    this.#chime.unlock();
    this.#tts.prime();
  }

  /**
   * Pre-request microphone permission after initial page load so the browser
   * confirmation dialog does not interrupt the user's first PTT press.
   */
  requestMicrophonePermission(): Promise<boolean> {
    return this.#recorder.requestPermission();
  }

  playReadyChime(): void {
    this.#chime.play();
  }

  speak(text: string): void {
    this.#tts.speak(text, this.#voiceModel);
  }

  /**
   * Begin Push-to-Talk transmission (Space hold).
   * Blocked while pilot TTS is active (Req. 15).
   */
  startPtt(): boolean {
    if (this.#pttStopTimer !== undefined) {
      this.#clearPttStopTimer();
      if (this.#tts.isSpeaking) {
        this.#finalizeStopPtt();
        this.#opts.onNotice(
          "Radio busy — pilot transmitting (PTT locked)",
          "warn",
        );
        return false;
      }
      // PTT re-pressed during the release tail: keep recording seamlessly.
      return true;
    }
    if (this.#pttActive) return false;
    if (this.#tts.isSpeaking) {
      this.#opts.onNotice(
        "Radio busy — pilot transmitting (PTT locked)",
        "warn",
      );
      return false;
    }

    this.#pttActive = true;
    this.#pttUsedAiAudio = this.#sttEngine === "ai-audio";
    this.#opts.onPttStateChange(true);

    void this.#recorder.startRecording(() => this.#pttActive);

    if (this.#sttEngine === "ai-audio") {
      return true;
    }

    if (this.#stt.isSupported) {
      this.#stt.start(this.#voiceModel);
    } else if (!this.#notifiedSttUnsupported) {
      this.#notifiedSttUnsupported = true;
      this.#opts.onNotice(
        "Browser SpeechRecognition unavailable — recording audio (Keep/Play); use inline command input for clearances",
        "info",
      );
    }

    return true;
  }

  /**
   * End Push-to-Talk transmission (Space release).
   * Waits `pttReleaseDelayMs` before stopping microphone capture so trailing
   * syllables spoken as the operator releases the key are not clipped.
   */
  stopPtt(): void {
    if (!this.#pttActive || this.#pttStopTimer !== undefined) return;
    if (this.#pttReleaseDelayMs <= 0) {
      this.#finalizeStopPtt();
      return;
    }
    this.#pttStopTimer = globalThis.setTimeout(() => {
      this.#pttStopTimer = undefined;
      this.#finalizeStopPtt();
    }, this.#pttReleaseDelayMs);
  }

  #finalizeStopPtt(): void {
    if (!this.#pttActive) return;
    this.#pttActive = false;
    this.#opts.onPttStateChange(false);

    this.#recorder.stopRecording();
    if (!this.#pttUsedAiAudio && this.#stt.isSupported) {
      this.#stt.stop();
    }
  }

  #clearPttStopTimer(): void {
    if (this.#pttStopTimer !== undefined) {
      globalThis.clearTimeout(this.#pttStopTimer);
      this.#pttStopTimer = undefined;
    }
  }

  async #dispatchAiAudioBlob(blob: Blob): Promise<void> {
    if (!this.#opts.onAudioClip) return;
    if (blob.size < 256) {
      this.#opts.onNotice(
        "No speech detected — transmission not sent",
        "info",
      );
      return;
    }
    try {
      const { base64, durationSec, maxFrameRms } = await blobToWavBase64(blob);
      if (durationSec < 0.2 || maxFrameRms < MIN_SPEECH_FRAME_RMS) {
        this.#opts.onNotice(
          "No speech detected — transmission not sent",
          "info",
        );
        return;
      }
      this.#opts.onAudioClip(base64, "wav");
    } catch {
      this.#opts.onNotice(
        "Unable to encode microphone audio for AI transcription",
        "warn",
      );
    }
  }

  playLastRecording(): boolean {
    return this.#recorder.playLastRecording();
  }

  stopAll(): void {
    this.#clearPttStopTimer();
    if (this.#pttActive) {
      this.#pttActive = false;
      this.#pttUsedAiAudio = false;
      this.#opts.onPttStateChange(false);
      this.#recorder.stopRecording();
      this.#stt.abort();
    }
    this.#tts.cancelAll();
  }

  dispose(): void {
    this.stopAll();
    this.#recorder.dispose();
  }
}
