// shared/types.ts
function latLonDeg(lat, lon) {
  return {
    lat,
    lon
  };
}
function worldXY(x, y) {
  return {
    x,
    y
  };
}
function canvasIJ(i, j) {
  return {
    i,
    j
  };
}
function resolveThemeMode(preference, systemPrefersDark) {
  if (preference === "system") {
    return systemPrefersDark ? "dark" : "daylight";
  }
  return preference;
}
function nextThemePreference(current, systemPrefersDark) {
  if (current === "system") {
    return systemPrefersDark ? "daylight" : "dark";
  }
  if (current === "daylight") {
    return systemPrefersDark ? "dark" : "system";
  }
  return systemPrefersDark ? "system" : "daylight";
}
var DEFAULT_PTT_RELEASE_DELAY_MS = 100;
var MIN_PTT_RELEASE_DELAY_MS = 0;
var MAX_PTT_RELEASE_DELAY_MS = 2e3;
function normalizePttReleaseDelayMs(value, fallback = DEFAULT_PTT_RELEASE_DELAY_MS) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  const rounded = Math.round(value);
  return Math.max(MIN_PTT_RELEASE_DELAY_MS, Math.min(MAX_PTT_RELEASE_DELAY_MS, rounded));
}

// client/audio/conversation-tracker.ts
var DEFAULT_CONVERSATION_SETTLE_DELAY_MS = 800;
var DEFAULT_PENDING_RESPONSE_TIMEOUT_MS = 15e3;
function isInitialRadioContact(msg) {
  return msg.payload.commandSummary === "CHECK-IN";
}
var ConversationTracker = class {
  #settleDelayMs;
  #pendingResponseTimeoutMs;
  #onDeliverCheckin;
  #onDeferredCountChange;
  #enabled;
  #simRunning = false;
  #pttActive = false;
  #ttsActive = false;
  #pendingTimers = [];
  #deferred = [];
  #cooldownTimer;
  constructor(options) {
    this.#enabled = options.enabled;
    this.#settleDelayMs = Math.max(0, Math.round(options.settleDelayMs ?? DEFAULT_CONVERSATION_SETTLE_DELAY_MS));
    this.#pendingResponseTimeoutMs = Math.max(100, Math.round(options.pendingResponseTimeoutMs ?? DEFAULT_PENDING_RESPONSE_TIMEOUT_MS));
    this.#onDeliverCheckin = options.onDeliverCheckin;
    this.#onDeferredCountChange = options.onDeferredCountChange;
  }
  get enabled() {
    return this.#enabled;
  }
  get deferredCount() {
    return this.#deferred.length;
  }
  get isConversationActive() {
    return this.#pttActive || this.#ttsActive || this.#pendingTimers.length > 0;
  }
  get isChannelBusy() {
    return this.isConversationActive || this.#cooldownTimer !== void 0;
  }
  setEnabled(enabled) {
    if (this.#enabled === enabled) return;
    this.#enabled = enabled;
    if (!enabled) {
      this.#clearCooldownTimer();
      if (this.#simRunning && this.#deferred.length > 0) {
        this.#flushAllDeferred();
      }
    }
  }
  setSimRunning(running) {
    if (this.#simRunning === running) return;
    this.#simRunning = running;
    if (!running) {
      this.#clearCooldownTimer();
      return;
    }
    if (!this.#enabled && this.#deferred.length > 0) {
      this.#flushAllDeferred();
      return;
    }
    if (this.#enabled && this.#deferred.length > 0 && !this.isConversationActive) {
      this.#startCooldownTimer();
    }
  }
  setPttActive(active) {
    if (this.#pttActive === active) return;
    this.#pttActive = active;
    if (active) {
      this.#clearCooldownTimer();
    } else if (this.#enabled && !this.isConversationActive) {
      this.#startCooldownTimer();
    }
  }
  setTtsActive(active) {
    if (this.#ttsActive === active) return;
    this.#ttsActive = active;
    if (active) {
      this.#clearCooldownTimer();
    } else if (this.#enabled && !this.isConversationActive) {
      this.#startCooldownTimer();
    }
  }
  noteClearanceSent() {
    this.#clearCooldownTimer();
    const timer = globalThis.setTimeout(() => {
      const idx = this.#pendingTimers.indexOf(timer);
      if (idx !== -1) {
        this.#pendingTimers.splice(idx, 1);
      }
      if (this.#enabled && this.#simRunning && !this.isConversationActive && this.#deferred.length > 0) {
        this.#startCooldownTimer();
      }
    }, this.#pendingResponseTimeoutMs);
    this.#pendingTimers.push(timer);
  }
  /**
   * Process an incoming `voice:readback` message.
   * Returns `true` if the caller should display & speak it immediately, or
   * `false` if it is an initial radio contact postponed until the channel is clear.
   */
  handleReadback(msg) {
    if (isInitialRadioContact(msg)) {
      if (!this.#enabled) {
        return true;
      }
      if (this.#simRunning && !this.isChannelBusy && this.#deferred.length === 0) {
        return true;
      }
      this.#deferred.push(msg);
      this.#emitDeferredCount();
      if (this.#simRunning && !this.isChannelBusy) {
        this.#startCooldownTimer();
      }
      return false;
    }
    this.#consumeOnePendingResponse();
    if (msg.payload.accepted && msg.payload.callsign && msg.payload.commandSummary?.includes("IDENT") && this.#deferred.length > 0) {
      const cs = msg.payload.callsign.toUpperCase();
      const prevLen = this.#deferred.length;
      for (let i = this.#deferred.length - 1; i >= 0; i--) {
        if (this.#deferred[i].payload.callsign?.toUpperCase() === cs) {
          this.#deferred.splice(i, 1);
        }
      }
      if (this.#deferred.length !== prevLen) {
        this.#emitDeferredCount();
      }
    }
    if (this.#enabled && this.#simRunning && !this.isConversationActive && this.#deferred.length > 0) {
      this.#startCooldownTimer();
    }
    return true;
  }
  /** Clear queued check-ins & timers on exercise terminate / disconnect. */
  resetSession() {
    this.#simRunning = false;
    this.#pttActive = false;
    this.#ttsActive = false;
    this.#clearCooldownTimer();
    this.#clearPendingTimers();
    if (this.#deferred.length > 0) {
      this.#deferred.length = 0;
      this.#emitDeferredCount();
    }
  }
  dispose() {
    this.resetSession();
  }
  #consumeOnePendingResponse() {
    const oldest = this.#pendingTimers.shift();
    if (oldest !== void 0) {
      globalThis.clearTimeout(oldest);
    }
  }
  #startCooldownTimer() {
    this.#clearCooldownTimer();
    if (this.#settleDelayMs <= 0) {
      this.#onCooldownElapsed();
      return;
    }
    this.#cooldownTimer = globalThis.setTimeout(() => {
      this.#cooldownTimer = void 0;
      this.#onCooldownElapsed();
    }, this.#settleDelayMs);
  }
  #onCooldownElapsed() {
    if (!this.#enabled || !this.#simRunning || this.isConversationActive || this.#deferred.length === 0) {
      return;
    }
    const next = this.#deferred.shift();
    this.#emitDeferredCount();
    if (next) {
      this.#onDeliverCheckin(next);
    }
    if (this.#enabled && this.#simRunning && !this.isChannelBusy && this.#deferred.length > 0) {
      this.#startCooldownTimer();
    }
  }
  #flushAllDeferred() {
    if (this.#deferred.length === 0) return;
    const queued = this.#deferred.splice(0, this.#deferred.length);
    this.#emitDeferredCount();
    for (const msg of queued) {
      this.#onDeliverCheckin(msg);
    }
  }
  #clearCooldownTimer() {
    if (this.#cooldownTimer !== void 0) {
      globalThis.clearTimeout(this.#cooldownTimer);
      this.#cooldownTimer = void 0;
    }
  }
  #clearPendingTimers() {
    while (this.#pendingTimers.length > 0) {
      const t = this.#pendingTimers.pop();
      if (t !== void 0) {
        globalThis.clearTimeout(t);
      }
    }
  }
  #emitDeferredCount() {
    this.#onDeferredCountChange?.(this.#deferred.length);
  }
};

// client/audio/wav-encoder.ts
var TARGET_AUDIO_SAMPLE_RATE = 16e3;
var SPEECH_FRAME_WINDOW_MS = 50;
var MIN_SPEECH_FRAME_RMS = 0.01;
function computeMaxFrameRms(samples, sampleRate, windowMs = SPEECH_FRAME_WINDOW_MS) {
  if (samples.length === 0 || sampleRate <= 0) return 0;
  const windowSize = Math.max(1, Math.round(sampleRate * windowMs / 1e3));
  if (samples.length <= windowSize) {
    let sumSq2 = 0;
    for (let i = 0; i < samples.length; i++) {
      sumSq2 += samples[i] * samples[i];
    }
    return Math.sqrt(sumSq2 / samples.length);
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
function downsampleFloat32(input, inputSampleRate, targetSampleRate) {
  if (input.length === 0 || inputSampleRate <= 0 || targetSampleRate <= 0 || inputSampleRate === targetSampleRate) {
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
function encodePcm16MonoWav(samples, sampleRate) {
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
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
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
    const int16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    view.setInt16(offset, int16, true);
    offset += 2;
  }
  return new Uint8Array(buffer);
}
function writeAscii(view, offset, text) {
  for (let i = 0; i < text.length; i++) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}
function uint8ArrayToBase64(bytes) {
  const chunkSize = 32768;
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
async function blobToWavBase64(blob, targetSampleRate = TARGET_AUDIO_SAMPLE_RATE) {
  const arrayBuffer = await blob.arrayBuffer();
  const g = globalThis;
  const AudioCtx = g.AudioContext ?? g.webkitAudioContext;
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
    const resampled = downsampleFloat32(mono, decoded.sampleRate, targetSampleRate);
    const maxFrameRms = computeMaxFrameRms(resampled, targetSampleRate);
    const wavBytes = encodePcm16MonoWav(resampled, targetSampleRate);
    return {
      base64: uint8ArrayToBase64(wavBytes),
      durationSec: decoded.duration,
      maxFrameRms
    };
  } finally {
    void ctx.close().catch(() => {
    });
  }
}

// client/audio/sim-audio.ts
function getSpeechRecognitionCtor() {
  const g = globalThis;
  const ctor = g.SpeechRecognition ?? g.webkitSpeechRecognition;
  return typeof ctor === "function" ? ctor : null;
}
function getAudioContextCtor() {
  const g = globalThis;
  const ctor = g.AudioContext ?? g.webkitAudioContext;
  return typeof ctor === "function" ? ctor : null;
}
var ReadyChime = class {
  #ctx = null;
  unlock() {
    const Ctor = getAudioContextCtor();
    if (!Ctor) return;
    try {
      if (!this.#ctx) {
        this.#ctx = new Ctor();
      }
      if (this.#ctx.state === "suspended") {
        void this.#ctx.resume().catch(() => {
        });
      }
    } catch {
    }
  }
  play() {
    const Ctor = getAudioContextCtor();
    if (!Ctor) return;
    try {
      if (!this.#ctx) {
        this.#ctx = new Ctor();
      }
      if (this.#ctx.state === "suspended") {
        void this.#ctx.resume().catch(() => {
        });
      }
      const ctx = this.#ctx;
      const now = ctx.currentTime;
      this.#scheduleTone(ctx, 880, now, 0.09);
      this.#scheduleTone(ctx, 1174.66, now + 0.105, 0.14);
    } catch {
    }
  }
  #scheduleTone(ctx, freqHz, startTime, durationSec) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(freqHz, startTime);
    gain.gain.setValueAtTime(1e-4, startTime);
    gain.gain.exponentialRampToValueAtTime(0.14, startTime + 0.015);
    gain.gain.exponentialRampToValueAtTime(1e-4, startTime + durationSec);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(startTime);
    osc.stop(startTime + durationSec + 0.01);
  }
};
var SpeechSynthesisAdapter = class {
  #onStateChange;
  #queue = [];
  #speaking = false;
  #safetyTimer;
  constructor(onStateChange) {
    this.#onStateChange = onStateChange;
  }
  get isSupported() {
    return typeof globalThis.speechSynthesis !== "undefined" && typeof globalThis.SpeechSynthesisUtterance !== "undefined";
  }
  get isSpeaking() {
    return this.#speaking;
  }
  prime() {
    if (!this.isSupported) return;
    try {
      globalThis.speechSynthesis.getVoices();
    } catch {
    }
  }
  speak(text, lang) {
    const trimmed = text.trim();
    if (!trimmed || !this.isSupported) return;
    this.#queue.push({
      text: trimmed,
      lang
    });
    if (!this.#speaking) {
      this.#speakNext();
    }
  }
  cancelAll() {
    this.#queue.length = 0;
    this.#clearSafetyTimer();
    if (this.isSupported) {
      try {
        globalThis.speechSynthesis.cancel();
      } catch {
      }
    }
    if (this.#speaking) {
      this.#speaking = false;
      this.#onStateChange(false);
    }
  }
  #speakNext() {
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
      const timeoutMs = Math.max(4e3, item.text.length * 120 + 2500);
      this.#safetyTimer = globalThis.setTimeout(complete, timeoutMs);
      globalThis.speechSynthesis.speak(utterance);
    } catch {
      this.#speakNext();
    }
  }
  #pickVoice(lang) {
    try {
      const voices = globalThis.speechSynthesis.getVoices();
      if (!voices || voices.length === 0) return null;
      const lower = lang.toLowerCase();
      const exact = voices.find((v) => v.lang.toLowerCase() === lower);
      if (exact) return exact;
      const prefix = lower.split("-")[0];
      return voices.find((v) => v.lang.toLowerCase().startsWith(prefix)) ?? null;
    } catch {
      return null;
    }
  }
  #clearSafetyTimer() {
    if (this.#safetyTimer !== void 0) {
      globalThis.clearTimeout(this.#safetyTimer);
      this.#safetyTimer = void 0;
    }
  }
};
var MediaRecorderService = class {
  #onRecordingAvailable;
  #onClipRecorded;
  #stream = null;
  #acquirePromise = null;
  #recorder = null;
  #chunks = [];
  #lastClipUrl = null;
  #playbackAudio = null;
  #permissionDenied = false;
  constructor(onRecordingAvailable, onClipRecorded) {
    this.#onRecordingAvailable = onRecordingAvailable;
    this.#onClipRecorded = onClipRecorded;
  }
  get isSupported() {
    return typeof globalThis.navigator !== "undefined" && typeof globalThis.navigator.mediaDevices?.getUserMedia === "function" && typeof globalThis.MediaRecorder !== "undefined";
  }
  get hasRecording() {
    return this.#lastClipUrl !== null;
  }
  /**
   * Request and cache microphone access up front (e.g. right after page load)
   * so the browser permission dialog never interrupts the first PTT press.
   */
  requestPermission() {
    return this.#ensureStream().then((stream) => stream !== null);
  }
  #ensureStream() {
    if (!this.isSupported || this.#permissionDenied) {
      return Promise.resolve(null);
    }
    if (this.#stream) {
      return Promise.resolve(this.#stream);
    }
    if (this.#acquirePromise) {
      return this.#acquirePromise;
    }
    this.#acquirePromise = globalThis.navigator.mediaDevices.getUserMedia({
      audio: true
    }).then((stream) => {
      this.#stream = stream;
      return stream;
    }).catch(() => {
      this.#permissionDenied = true;
      return null;
    }).finally(() => {
      this.#acquirePromise = null;
    });
    return this.#acquirePromise;
  }
  async startRecording(isStillActive) {
    const stream = await this.#ensureStream();
    if (!stream || isStillActive && !isStillActive()) return false;
    try {
      this.#chunks = [];
      const recorder = new MediaRecorder(stream);
      this.#recorder = recorder;
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          this.#chunks.push(ev.data);
        }
      };
      recorder.onstop = () => {
        if (this.#chunks.length === 0) return;
        const mimeType = recorder.mimeType || "audio/webm";
        const blob = new Blob(this.#chunks, {
          type: mimeType
        });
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
  stopRecording() {
    const rec = this.#recorder;
    this.#recorder = null;
    if (rec && rec.state !== "inactive") {
      try {
        rec.stop();
      } catch {
      }
    }
  }
  playLastRecording() {
    if (!this.#lastClipUrl) return false;
    if (this.#playbackAudio) {
      this.#playbackAudio.pause();
      this.#playbackAudio = null;
    }
    const audio = new Audio(this.#lastClipUrl);
    this.#playbackAudio = audio;
    void audio.play().catch(() => {
    });
    return true;
  }
  dispose() {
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
};
var SpeechRecognitionAdapter = class {
  #onTranscript;
  #onError;
  #recognition = null;
  #finalTranscript = "";
  #interimTranscript = "";
  #dispatched = false;
  #stopFallbackTimer;
  constructor(onTranscript, onError) {
    this.#onTranscript = onTranscript;
    this.#onError = onError;
  }
  get isSupported() {
    return getSpeechRecognitionCtor() !== null;
  }
  start(lang) {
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
    rec.onresult = (ev) => {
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
    rec.onerror = (ev) => {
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
  stop() {
    const rec = this.#recognition;
    if (!rec) return;
    try {
      rec.stop();
    } catch {
      this.#flushTranscript();
      return;
    }
    this.#stopFallbackTimer = globalThis.setTimeout(() => {
      this.#flushTranscript();
    }, 600);
  }
  abort() {
    const rec = this.#recognition;
    this.#cleanup();
    if (rec) {
      try {
        rec.abort();
      } catch {
      }
    }
  }
  #flushTranscript() {
    if (this.#dispatched) return;
    this.#dispatched = true;
    this.#clearStopFallback();
    const combined = `${this.#finalTranscript} ${this.#interimTranscript}`.trim();
    this.#recognition = null;
    if (combined.length > 0) {
      this.#onTranscript(combined);
    }
  }
  #clearStopFallback() {
    if (this.#stopFallbackTimer !== void 0) {
      globalThis.clearTimeout(this.#stopFallbackTimer);
      this.#stopFallbackTimer = void 0;
    }
  }
  #cleanup() {
    this.#clearStopFallback();
    this.#recognition = null;
    this.#finalTranscript = "";
    this.#interimTranscript = "";
    this.#dispatched = false;
  }
};
var SimAudioFacade = class {
  #opts;
  #chime = new ReadyChime();
  #tts;
  #recorder;
  #stt;
  #voiceModel;
  #sttEngine;
  #pttReleaseDelayMs;
  #pttActive = false;
  #pttUsedAiAudio = false;
  #pttStopTimer;
  #notifiedSttUnsupported = false;
  constructor(options) {
    this.#opts = options;
    this.#voiceModel = options.voiceModel;
    this.#sttEngine = options.sttEngine ?? "browser";
    this.#pttReleaseDelayMs = normalizePttReleaseDelayMs(options.pttReleaseDelayMs, DEFAULT_PTT_RELEASE_DELAY_MS);
    this.#tts = new SpeechSynthesisAdapter((active) => {
      this.#opts.onTtsStateChange(active);
    });
    this.#recorder = new MediaRecorderService((available) => this.#opts.onRecordingAvailable(available), (blob) => {
      if (this.#pttUsedAiAudio) {
        this.#pttUsedAiAudio = false;
        void this.#dispatchAiAudioBlob(blob);
      }
    });
    this.#stt = new SpeechRecognitionAdapter((transcript) => this.#opts.onTranscript(transcript), (reason) => this.#opts.onNotice(reason, "warn"));
  }
  get sttEngine() {
    return this.#sttEngine;
  }
  setSttEngine(engine) {
    this.#sttEngine = engine;
  }
  get pttReleaseDelayMs() {
    return this.#pttReleaseDelayMs;
  }
  setPttReleaseDelayMs(delayMs) {
    this.#pttReleaseDelayMs = normalizePttReleaseDelayMs(delayMs, this.#pttReleaseDelayMs);
  }
  get isPttActive() {
    return this.#pttActive;
  }
  get isTtsActive() {
    return this.#tts.isSpeaking;
  }
  get hasRecording() {
    return this.#recorder.hasRecording;
  }
  get isSpeechRecognitionSupported() {
    return this.#stt.isSupported;
  }
  setVoiceModel(voiceModel) {
    this.#voiceModel = voiceModel;
  }
  /** Unlock Web Audio & prime SpeechSynthesis inside user click handlers. */
  unlock() {
    this.#chime.unlock();
    this.#tts.prime();
  }
  /**
   * Pre-request microphone permission after initial page load so the browser
   * confirmation dialog does not interrupt the user's first PTT press.
   */
  requestMicrophonePermission() {
    return this.#recorder.requestPermission();
  }
  playReadyChime() {
    this.#chime.play();
  }
  speak(text) {
    this.#tts.speak(text, this.#voiceModel);
  }
  /**
   * Begin Push-to-Talk transmission (Space hold).
   * Blocked while pilot TTS is active (Req. 15).
   */
  startPtt() {
    if (this.#pttStopTimer !== void 0) {
      this.#clearPttStopTimer();
      if (this.#tts.isSpeaking) {
        this.#finalizeStopPtt();
        this.#opts.onNotice("Radio busy \u2014 pilot transmitting (PTT locked)", "warn");
        return false;
      }
      return true;
    }
    if (this.#pttActive) return false;
    if (this.#tts.isSpeaking) {
      this.#opts.onNotice("Radio busy \u2014 pilot transmitting (PTT locked)", "warn");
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
      this.#opts.onNotice("Browser SpeechRecognition unavailable \u2014 recording audio (Keep/Play); use inline command input for clearances", "info");
    }
    return true;
  }
  /**
   * End Push-to-Talk transmission (Space release).
   * Waits `pttReleaseDelayMs` before stopping microphone capture so trailing
   * syllables spoken as the operator releases the key are not clipped.
   */
  stopPtt() {
    if (!this.#pttActive || this.#pttStopTimer !== void 0) return;
    if (this.#pttReleaseDelayMs <= 0) {
      this.#finalizeStopPtt();
      return;
    }
    this.#pttStopTimer = globalThis.setTimeout(() => {
      this.#pttStopTimer = void 0;
      this.#finalizeStopPtt();
    }, this.#pttReleaseDelayMs);
  }
  #finalizeStopPtt() {
    if (!this.#pttActive) return;
    this.#pttActive = false;
    this.#opts.onPttStateChange(false);
    this.#recorder.stopRecording();
    if (!this.#pttUsedAiAudio && this.#stt.isSupported) {
      this.#stt.stop();
    }
  }
  #clearPttStopTimer() {
    if (this.#pttStopTimer !== void 0) {
      globalThis.clearTimeout(this.#pttStopTimer);
      this.#pttStopTimer = void 0;
    }
  }
  async #dispatchAiAudioBlob(blob) {
    if (!this.#opts.onAudioClip) return;
    if (blob.size < 256) {
      this.#opts.onNotice("No speech detected \u2014 transmission not sent", "info");
      return;
    }
    try {
      const { base64, durationSec, maxFrameRms } = await blobToWavBase64(blob);
      if (durationSec < 0.2 || maxFrameRms < MIN_SPEECH_FRAME_RMS) {
        this.#opts.onNotice("No speech detected \u2014 transmission not sent", "info");
        return;
      }
      this.#opts.onAudioClip(base64, "wav");
    } catch {
      this.#opts.onNotice("Unable to encode microphone audio for AI transcription", "warn");
    }
  }
  playLastRecording() {
    return this.#recorder.playLastRecording();
  }
  stopAll() {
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
  dispose() {
    this.stopAll();
    this.#recorder.dispose();
  }
};

// client/config/config-store.ts
var CONFIG_STORAGE_KEY = "atc-radar:v1:config";
var DEFAULT_SERVER_DEFAULTS = {
  defaultExerciseId: "SEAM09_LANGEN_BASIC",
  defaultVoiceModel: "en-US",
  messageLineTimeoutMs: 6e3,
  radarTickIntervalMs: 1e3,
  pttReleaseDelayMs: DEFAULT_PTT_RELEASE_DELAY_MS
};
function getBrowserStorage() {
  try {
    if (typeof globalThis.localStorage !== "undefined") {
      return globalThis.localStorage;
    }
  } catch {
  }
  return null;
}
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function parseTheme(value, fallback) {
  return value === "system" || value === "dark" || value === "daylight" ? value : fallback;
}
function parseSttEngine(value, fallback) {
  return value === "browser" || value === "ai-audio" ? value : fallback;
}
function parseLevelBand(value, fallback) {
  if (!isRecord(value)) return fallback;
  const lowFL = Number(value.lowFL);
  const highFL = Number(value.highFL);
  if (Number.isFinite(lowFL) && Number.isFinite(highFL) && lowFL >= 0 && highFL <= 600 && lowFL <= highFL) {
    return {
      lowFL,
      highFL
    };
  }
  return fallback;
}
function parseViewport(value) {
  if (!isRecord(value)) return void 0;
  const centerX = Number(value.centerX);
  const centerY = Number(value.centerY);
  const scale = Number(value.scale);
  if (Number.isFinite(centerX) && Number.isFinite(centerY) && Number.isFinite(scale) && scale > 0) {
    return {
      centerX,
      centerY,
      scale
    };
  }
  return void 0;
}
function parseMapsConfig(value) {
  if (!isRecord(value)) return {};
  const result = {};
  for (const [mapId, entry] of Object.entries(value)) {
    if (!isRecord(entry)) continue;
    const rawLayers = Array.isArray(entry.visibleLayers) ? entry.visibleLayers.filter((l) => typeof l === "string") : void 0;
    const viewport = parseViewport(entry.viewport);
    result[mapId] = {
      ...rawLayers !== void 0 ? {
        visibleLayers: rawLayers
      } : {},
      ...viewport ? {
        viewport
      } : {}
    };
  }
  return result;
}
var ConfigStore = class {
  #storage;
  #defaults;
  #config;
  constructor(serverDefaults = DEFAULT_SERVER_DEFAULTS, storage = getBrowserStorage()) {
    this.#defaults = serverDefaults;
    this.#storage = storage;
    this.#config = this.#load();
  }
  get() {
    return this.#config;
  }
  update(patch) {
    this.#config = {
      ...this.#config,
      ...patch
    };
    this.#save();
    return this.#config;
  }
  getMapConfig(mapId) {
    return this.#config.maps[mapId];
  }
  setVisibleLayers(mapId, visibleLayers) {
    const prev = this.#config.maps[mapId];
    this.#config = {
      ...this.#config,
      maps: {
        ...this.#config.maps,
        [mapId]: {
          ...prev?.viewport ? {
            viewport: prev.viewport
          } : {},
          visibleLayers: [
            ...visibleLayers
          ]
        }
      }
    };
    this.#save();
  }
  setViewport(mapId, viewport) {
    const prev = this.#config.maps[mapId];
    this.#config = {
      ...this.#config,
      maps: {
        ...this.#config.maps,
        [mapId]: {
          ...prev?.visibleLayers !== void 0 ? {
            visibleLayers: [
              ...prev.visibleLayers
            ]
          } : {},
          viewport
        }
      }
    };
    this.#save();
  }
  reset() {
    try {
      this.#storage?.removeItem(CONFIG_STORAGE_KEY);
    } catch {
    }
    this.#config = this.#baseConfig();
    return this.#config;
  }
  #baseConfig() {
    return {
      lastExerciseId: this.#defaults.defaultExerciseId,
      voiceModel: this.#defaults.defaultVoiceModel,
      sttEngine: this.#defaults.aiBackend?.audioCapable ? "ai-audio" : "browser",
      advancedConversationTracking: false,
      radioChatOpen: false,
      theme: "system",
      showSpeedVector: true,
      showDescriptions: true,
      levelBand: {
        lowFL: 100,
        highFL: 350
      },
      maps: {}
    };
  }
  #load() {
    const base = this.#baseConfig();
    if (!this.#storage) return base;
    try {
      const raw = this.#storage.getItem(CONFIG_STORAGE_KEY);
      if (!raw) return base;
      const parsed = JSON.parse(raw);
      if (!isRecord(parsed)) return base;
      return {
        lastExerciseId: typeof parsed.lastExerciseId === "string" && parsed.lastExerciseId.length > 0 ? parsed.lastExerciseId : base.lastExerciseId,
        voiceModel: typeof parsed.voiceModel === "string" && parsed.voiceModel.length > 0 ? parsed.voiceModel : base.voiceModel,
        sttEngine: parseSttEngine(parsed.sttEngine, base.sttEngine),
        advancedConversationTracking: typeof parsed.advancedConversationTracking === "boolean" ? parsed.advancedConversationTracking : base.advancedConversationTracking,
        radioChatOpen: typeof parsed.radioChatOpen === "boolean" ? parsed.radioChatOpen : base.radioChatOpen,
        theme: parseTheme(parsed.theme, base.theme),
        showSpeedVector: typeof parsed.showSpeedVector === "boolean" ? parsed.showSpeedVector : base.showSpeedVector,
        showDescriptions: typeof parsed.showDescriptions === "boolean" ? parsed.showDescriptions : base.showDescriptions,
        levelBand: parseLevelBand(parsed.levelBand, base.levelBand),
        maps: parseMapsConfig(parsed.maps)
      };
    } catch {
      return base;
    }
  }
  #save() {
    if (!this.#storage) return;
    try {
      this.#storage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(this.#config));
    } catch {
    }
  }
};

// shared/projection/dms.ts
var CoordinateParseError = class extends Error {
  input;
  constructor(message, input) {
    super(message);
    this.name = "CoordinateParseError";
    this.input = input;
  }
};
var SINGLE_DMS_RE = /^([NSEW])\s*(\d{1,3})\s+(\d{1,2})\s+(\d{1,2}(?:\.\d+)?)$/i;
var PAIR_DMS_RE = /^([NS]\s*\d{1,3}\s+\d{1,2}\s+\d{1,2}(?:\.\d+)?)\s+([EW]\s*\d{1,3}\s+\d{1,2}\s+\d{1,2}(?:\.\d+)?)$/i;
function parseDmsSingle(input, expectedAxis) {
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    throw new CoordinateParseError("Empty DMS coordinate string", input);
  }
  const match = SINGLE_DMS_RE.exec(trimmed);
  if (!match) {
    throw new CoordinateParseError(`Invalid DMS coordinate format: "${trimmed}"`, input);
  }
  const hemisphere = match[1].toUpperCase();
  const deg = Number(match[2]);
  const min = Number(match[3]);
  const sec = Number(match[4]);
  const axis = hemisphere === "N" || hemisphere === "S" ? "lat" : "lon";
  if (expectedAxis && axis !== expectedAxis) {
    throw new CoordinateParseError(`Expected ${expectedAxis} hemisphere but got "${hemisphere}" in "${trimmed}"`, input);
  }
  if (!Number.isInteger(deg) || !Number.isInteger(min) || !Number.isFinite(sec)) {
    throw new CoordinateParseError(`Non-numeric DMS component in "${trimmed}"`, input);
  }
  if (min < 0 || min >= 60) {
    throw new CoordinateParseError(`DMS minutes out of range [0, 60): ${min} in "${trimmed}"`, input);
  }
  if (sec < 0 || sec >= 60) {
    throw new CoordinateParseError(`DMS seconds out of range [0, 60): ${sec} in "${trimmed}"`, input);
  }
  const maxDeg = axis === "lat" ? 90 : 180;
  const magnitude = deg + min / 60 + sec / 3600;
  if (magnitude > maxDeg) {
    throw new CoordinateParseError(`DMS ${axis} magnitude ${magnitude.toFixed(6)} exceeds maximum ${maxDeg}\xB0 in "${trimmed}"`, input);
  }
  const sign = hemisphere === "S" || hemisphere === "W" ? -1 : 1;
  const signed = sign * magnitude;
  return {
    value: signed === 0 ? 0 : signed,
    axis
  };
}
function parseDmsLat(input) {
  return parseDmsSingle(input, "lat").value;
}
function parseDmsLon(input) {
  return parseDmsSingle(input, "lon").value;
}
function parseDmsPair(input) {
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    throw new CoordinateParseError("Empty DMS coordinate pair", input);
  }
  const match = PAIR_DMS_RE.exec(trimmed);
  if (!match) {
    throw new CoordinateParseError(`Invalid DMS coordinate pair format: "${trimmed}"`, input);
  }
  const lat = parseDmsLat(match[1]);
  const lon = parseDmsLon(match[2]);
  return latLonDeg(lat, lon);
}

// shared/projection/stereographic.ts
var WGS84_SEMI_MAJOR_AXIS_M = 6378137;
var NAUTICAL_MILE_METERS = 1852;
var DEG_TO_RAD = Math.PI / 180;
var RAD_TO_DEG = 180 / Math.PI;
var POLE_EPSILON = 1e-12;
var ANTIPODE_EPSILON = 1e-12;
function normalizeZero(n) {
  return n === 0 ? 0 : n;
}
function clampUnit(n) {
  if (n > 1) return 1;
  if (n < -1) return -1;
  return n;
}
function normalizeLonDeg(lonDeg) {
  let lon = ((lonDeg + 180) % 360 + 360) % 360 - 180;
  if (lon === -180 && lonDeg > 0) {
    lon = 180;
  }
  return normalizeZero(lon);
}
var StereographicProjection = class {
  #centerLatDeg;
  #centerLonDeg;
  #centerLatRad;
  #centerLonRad;
  #sinPhi1;
  #cosPhi1;
  #radius;
  #k0;
  constructor(options) {
    const radius = options.radius ?? WGS84_SEMI_MAJOR_AXIS_M;
    const scaleFactor = options.scaleFactor ?? 1;
    if (!Number.isFinite(options.centerLatDeg) || options.centerLatDeg < -90 || options.centerLatDeg > 90) {
      throw new RangeError(`Invalid centerLatDeg: ${options.centerLatDeg}`);
    }
    if (!Number.isFinite(options.centerLonDeg) || options.centerLonDeg < -180 || options.centerLonDeg > 180) {
      throw new RangeError(`Invalid centerLonDeg: ${options.centerLonDeg}`);
    }
    if (!Number.isFinite(radius) || radius <= 0) {
      throw new RangeError(`Invalid sphere radius: ${radius}`);
    }
    if (!Number.isFinite(scaleFactor) || scaleFactor <= 0) {
      throw new RangeError(`Invalid scaleFactor: ${scaleFactor}`);
    }
    this.#centerLatDeg = options.centerLatDeg;
    this.#centerLonDeg = options.centerLonDeg;
    this.#centerLatRad = options.centerLatDeg * DEG_TO_RAD;
    this.#centerLonRad = options.centerLonDeg * DEG_TO_RAD;
    this.#sinPhi1 = Math.sin(this.#centerLatRad);
    this.#cosPhi1 = Math.cos(this.#centerLatRad);
    this.#radius = radius;
    this.#k0 = scaleFactor;
  }
  get center() {
    return latLonDeg(this.#centerLatDeg, this.#centerLonDeg);
  }
  get radius() {
    return this.#radius;
  }
  get scaleFactor() {
    return this.#k0;
  }
  /**
   * Forward spherical stereographic projection: (lat, lon) -> (x, y).
   * Thesis Eqs. 1-3:
   *   k = 2*k0 / [1 + sin(phi1)*sin(phi) + cos(phi1)*cos(phi)*cos(lambda - lambda0)]
   *   x = R * k * cos(phi) * sin(lambda - lambda0)
   *   y = R * k * [cos(phi1)*sin(phi) - sin(phi1)*cos(phi)*cos(lambda - lambda0)]
   */
  toCartesian(latDeg, lonDeg) {
    const phi = latDeg * DEG_TO_RAD;
    const dLambda = (lonDeg - this.#centerLonDeg) * DEG_TO_RAD;
    const sinPhi = Math.sin(phi);
    const cosPhi = Math.cos(phi);
    const sinDL = Math.sin(dLambda);
    const cosDL = Math.cos(dLambda);
    const denom = 1 + this.#sinPhi1 * sinPhi + this.#cosPhi1 * cosPhi * cosDL;
    if (Math.abs(denom) < ANTIPODE_EPSILON) {
      throw new RangeError(`Coordinate (${latDeg}, ${lonDeg}) is antipodal to projection center (${this.#centerLatDeg}, ${this.#centerLonDeg})`);
    }
    const k = 2 * this.#k0 / denom;
    const x = this.#radius * k * cosPhi * sinDL;
    const y = this.#radius * k * (this.#cosPhi1 * sinPhi - this.#sinPhi1 * cosPhi * cosDL);
    return worldXY(normalizeZero(x), normalizeZero(y));
  }
  /** Convenience overload taking a LatLonDeg object. */
  project(geo) {
    return this.toCartesian(geo.lat, geo.lon);
  }
  /**
   * Inverse spherical stereographic projection: (x, y) -> (lat, lon) (Snyder 1987, p. 157).
   */
  toGeo(x, y) {
    const rho = Math.hypot(x, y);
    if (rho < POLE_EPSILON) {
      return this.center;
    }
    const c = 2 * Math.atan(rho / (2 * this.#radius * this.#k0));
    const sinC = Math.sin(c);
    const cosC = Math.cos(c);
    const sinPhi = clampUnit(cosC * this.#sinPhi1 + y * sinC * this.#cosPhi1 / rho);
    const phi = Math.asin(sinPhi);
    let lambda;
    if (Math.abs(this.#centerLatRad - Math.PI / 2) < POLE_EPSILON) {
      lambda = this.#centerLonRad + Math.atan2(x, -y);
    } else if (Math.abs(this.#centerLatRad + Math.PI / 2) < POLE_EPSILON) {
      lambda = this.#centerLonRad + Math.atan2(x, y);
    } else {
      lambda = this.#centerLonRad + Math.atan2(x * sinC, rho * this.#cosPhi1 * cosC - y * this.#sinPhi1 * sinC);
    }
    return latLonDeg(normalizeZero(phi * RAD_TO_DEG), normalizeLonDeg(lambda * RAD_TO_DEG));
  }
  /** Convenience overload taking a WorldXY object. */
  unproject(point) {
    return this.toGeo(point.x, point.y);
  }
};

// client/map/xml-map-parser.ts
var MapParseError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "MapParseError";
  }
};
var VALID_LINE_STYLES = /* @__PURE__ */ new Set([
  "solid",
  "dashed",
  "dotted"
]);
var VALID_NAVAID_TYPES = /* @__PURE__ */ new Set([
  "VOR",
  "NDB",
  "DME",
  "TACAN",
  "VORDME"
]);
function wrapDomElement(el) {
  const children = [];
  for (let i = 0; i < el.children.length; i++) {
    children.push(wrapDomElement(el.children[i]));
  }
  return {
    tagName: el.tagName,
    getAttribute: (name) => el.getAttribute(name),
    children
  };
}
var BrowserDomXmlAdapter = class {
  parse(xmlText) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlText, "application/xml");
    const parserError = doc.querySelector("parsererror");
    if (parserError) {
      throw new MapParseError(`XML parse error: ${parserError.textContent?.trim() || "malformed XML"}`);
    }
    if (!doc.documentElement) {
      throw new MapParseError("XML document has no root element");
    }
    return wrapDomElement(doc.documentElement);
  }
};
function decodeXmlEntities(raw) {
  return raw.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&apos;", "'").replaceAll("&amp;", "&");
}
function toXmlElementLike(node) {
  const children = node.children.map(toXmlElementLike);
  return {
    tagName: node.tagName,
    getAttribute: (name) => Object.prototype.hasOwnProperty.call(node.attrs, name) ? node.attrs[name] : null,
    children
  };
}
var MinimalXmlAdapter = class {
  parse(xmlText) {
    const src = xmlText;
    let pos = 0;
    const len = src.length;
    const skipWhitespace = () => {
      while (pos < len && /\s/.test(src[pos])) {
        pos++;
      }
    };
    const skipCommentsAndPi = () => {
      while (pos < len) {
        skipWhitespace();
        if (src.startsWith("<?", pos)) {
          const end = src.indexOf("?>", pos + 2);
          if (end === -1) {
            throw new MapParseError("Unterminated XML processing instruction");
          }
          pos = end + 2;
        } else if (src.startsWith("<!--", pos)) {
          const end = src.indexOf("-->", pos + 4);
          if (end === -1) {
            throw new MapParseError("Unterminated XML comment");
          }
          pos = end + 3;
        } else {
          break;
        }
      }
    };
    const readName = () => {
      const start = pos;
      while (pos < len && /[A-Za-z0-9_.:-]/.test(src[pos])) {
        pos++;
      }
      if (pos === start) {
        throw new MapParseError(`Expected XML identifier at offset ${pos}`);
      }
      return src.slice(start, pos);
    };
    const readAttrValue = () => {
      const quote = src[pos];
      if (quote !== '"' && quote !== "'") {
        throw new MapParseError(`Expected quoted attribute value at offset ${pos}`);
      }
      pos++;
      const start = pos;
      while (pos < len && src[pos] !== quote) {
        pos++;
      }
      if (pos >= len) {
        throw new MapParseError("Unterminated XML attribute value");
      }
      const value = src.slice(start, pos);
      pos++;
      return decodeXmlEntities(value);
    };
    const parseElement = () => {
      if (src[pos] !== "<") {
        throw new MapParseError(`Expected '<' at offset ${pos}`);
      }
      pos++;
      const tagName = readName();
      const attrs = {};
      while (pos < len) {
        skipWhitespace();
        if (src.startsWith("/>", pos)) {
          pos += 2;
          return {
            tagName,
            attrs,
            children: []
          };
        }
        if (src[pos] === ">") {
          pos++;
          break;
        }
        const attrName = readName();
        skipWhitespace();
        if (src[pos] !== "=") {
          throw new MapParseError(`Expected '=' after attribute "${attrName}" in <${tagName}>`);
        }
        pos++;
        skipWhitespace();
        attrs[attrName] = readAttrValue();
      }
      const children = [];
      while (pos < len) {
        skipCommentsAndPi();
        if (pos >= len) {
          throw new MapParseError(`Unclosed XML element <${tagName}>`);
        }
        if (src.startsWith("</", pos)) {
          pos += 2;
          const closeName = readName();
          skipWhitespace();
          if (src[pos] !== ">") {
            throw new MapParseError(`Expected '>' closing </${closeName}> at offset ${pos}`);
          }
          pos++;
          if (closeName !== tagName) {
            throw new MapParseError(`Mismatched closing tag </${closeName}> for <${tagName}>`);
          }
          return {
            tagName,
            attrs,
            children
          };
        }
        if (src[pos] === "<") {
          children.push(parseElement());
        } else {
          const nextTag = src.indexOf("<", pos);
          if (nextTag === -1) {
            throw new MapParseError(`Unclosed XML element <${tagName}>`);
          }
          pos = nextTag;
        }
      }
      throw new MapParseError(`Unclosed XML element <${tagName}>`);
    };
    skipCommentsAndPi();
    if (pos >= len || src[pos] !== "<") {
      throw new MapParseError("Empty or malformed XML document");
    }
    const root = parseElement();
    skipCommentsAndPi();
    if (pos < len) {
      throw new MapParseError(`Unexpected trailing content after </${root.tagName}>`);
    }
    return toXmlElementLike(root);
  }
};
function getDefaultXmlAdapter() {
  return typeof DOMParser !== "undefined" ? new BrowserDomXmlAdapter() : new MinimalXmlAdapter();
}
function requireAttr(el, name) {
  const value = el.getAttribute(name)?.trim();
  if (!value) {
    throw new MapParseError(`Missing required attribute "${name}" on <${el.tagName}>`);
  }
  return value;
}
function optionalAttr(el, name) {
  const value = el.getAttribute(name)?.trim();
  return value && value.length > 0 ? value : void 0;
}
function parseBooleanAttr(el, name, defaultValue) {
  const raw = el.getAttribute(name)?.trim().toLowerCase();
  if (raw === void 0 || raw === "") return defaultValue;
  if (raw === "true") return true;
  if (raw === "false") return false;
  throw new MapParseError(`Invalid boolean "${raw}" for attribute "${name}" on <${el.tagName}>`);
}
function parsePositiveNumberAttr(el, name) {
  const raw = requireAttr(el, name);
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new MapParseError(`Expected positive number for "${name}" on <${el.tagName}>, got "${raw}"`);
  }
  return value;
}
function parseFiniteNumberAttr(el, name) {
  const raw = requireAttr(el, name);
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    throw new MapParseError(`Expected finite number for "${name}" on <${el.tagName}>, got "${raw}"`);
  }
  return value;
}
function parseLineStyleAttr(el) {
  const raw = optionalAttr(el, "lineStyle") ?? "solid";
  if (!VALID_LINE_STYLES.has(raw)) {
    throw new MapParseError(`Invalid lineStyle "${raw}" on <${el.tagName}>`);
  }
  return raw;
}
function parseAxisCoord(raw, axis, context) {
  const asNum = Number(raw);
  if (raw.length > 0 && Number.isFinite(asNum)) {
    const limit = axis === "lat" ? 90 : 180;
    if (asNum < -limit || asNum > limit) {
      throw new MapParseError(`${context}: ${axis} out of range: ${raw}`);
    }
    return asNum;
  }
  try {
    return axis === "lat" ? parseDmsLat(raw) : parseDmsLon(raw);
  } catch (err) {
    if (err instanceof CoordinateParseError) {
      throw new MapParseError(`${context}: ${err.message}`);
    }
    throw err;
  }
}
function parseGeoPairAttr(el, attrName) {
  const raw = requireAttr(el, attrName);
  try {
    return parseDmsPair(raw);
  } catch (err) {
    if (err instanceof CoordinateParseError) {
      throw new MapParseError(`Invalid coordinate in <${el.tagName} ${attrName}="${raw}">: ${err.message}`);
    }
    throw err;
  }
}
function parsePointChildren(parent, projection, minPoints) {
  const points = [];
  for (const child of parent.children) {
    if (child.tagName !== "point") {
      throw new MapParseError(`Unexpected child <${child.tagName}> inside <${parent.tagName}>; expected <point>`);
    }
    const geo = parseGeoPairAttr(child, "pos");
    points.push(projection.project(geo));
  }
  if (points.length < minPoints) {
    throw new MapParseError(`<${parent.tagName} id="${optionalAttr(parent, "id") ?? ""}"> requires at least ${minPoints} <point> elements, found ${points.length}`);
  }
  return points;
}
function parseMapElement(el, projection) {
  const id = requireAttr(el, "id");
  const color = optionalAttr(el, "color");
  switch (el.tagName) {
    case "polygon": {
      const closed = parseBooleanAttr(el, "closed", true);
      const points = parsePointChildren(el, projection, closed ? 3 : 2);
      return {
        kind: "polygon",
        id,
        label: optionalAttr(el, "label"),
        color,
        lineStyle: parseLineStyleAttr(el),
        closed,
        points
      };
    }
    case "line": {
      const points = parsePointChildren(el, projection, 2);
      return {
        kind: "line",
        id,
        label: optionalAttr(el, "label"),
        color,
        lineStyle: parseLineStyleAttr(el),
        points
      };
    }
    case "fix": {
      const geo = parseGeoPairAttr(el, "pos");
      return {
        kind: "fix",
        id,
        name: optionalAttr(el, "name") ?? id,
        geo,
        pos: projection.project(geo),
        color
      };
    }
    case "airport": {
      const geo = parseGeoPairAttr(el, "pos");
      return {
        kind: "airport",
        id,
        name: optionalAttr(el, "name") ?? id,
        geo,
        pos: projection.project(geo),
        color
      };
    }
    case "runway": {
      const startGeo = parseGeoPairAttr(el, "startPos");
      const endGeo = parseGeoPairAttr(el, "endPos");
      return {
        kind: "runway",
        id,
        label: optionalAttr(el, "label") ?? id,
        start: projection.project(startGeo),
        end: projection.project(endGeo),
        color
      };
    }
    case "navaid": {
      const geo = parseGeoPairAttr(el, "pos");
      const rawType = requireAttr(el, "type").toUpperCase();
      if (!VALID_NAVAID_TYPES.has(rawType)) {
        throw new MapParseError(`Invalid navaid type "${rawType}" on <navaid id="${id}">`);
      }
      return {
        kind: "navaid",
        id,
        navaidType: rawType,
        name: optionalAttr(el, "name") ?? id,
        geo,
        pos: projection.project(geo),
        color
      };
    }
    case "circle": {
      const centerGeo = parseGeoPairAttr(el, "centerPos");
      const radiusNm = parsePositiveNumberAttr(el, "radiusNm");
      return {
        kind: "circle",
        id,
        label: optionalAttr(el, "label"),
        center: projection.project(centerGeo),
        radiusMeters: radiusNm * NAUTICAL_MILE_METERS,
        color,
        lineStyle: parseLineStyleAttr(el)
      };
    }
    case "arc": {
      const centerGeo = parseGeoPairAttr(el, "centerPos");
      const radiusNm = parsePositiveNumberAttr(el, "radiusNm");
      const startDeg = parseFiniteNumberAttr(el, "startDeg");
      const endDeg = parseFiniteNumberAttr(el, "endDeg");
      return {
        kind: "arc",
        id,
        label: optionalAttr(el, "label"),
        center: projection.project(centerGeo),
        radiusMeters: radiusNm * NAUTICAL_MILE_METERS,
        startDeg,
        endDeg,
        color,
        lineStyle: parseLineStyleAttr(el)
      };
    }
    default:
      throw new MapParseError(`Unknown map element <${el.tagName}> inside <layer>`);
  }
}
function parseRadarMapXml(xmlText, adapter = getDefaultXmlAdapter()) {
  const root = adapter.parse(xmlText);
  if (root.tagName !== "radarMap") {
    throw new MapParseError(`Expected root element <radarMap>, got <${root.tagName}>`);
  }
  const mapId = requireAttr(root, "id");
  const mapName = optionalAttr(root, "name") ?? mapId;
  const projEl = root.children.find((c) => c.tagName === "projection");
  if (!projEl) {
    throw new MapParseError("Missing <projection> element in <radarMap>");
  }
  const centerLat = parseAxisCoord(requireAttr(projEl, "centerLat"), "lat", "<projection centerLat>");
  const centerLon = parseAxisCoord(requireAttr(projEl, "centerLon"), "lon", "<projection centerLon>");
  const initialSpanMeters = parsePositiveNumberAttr(projEl, "initialSpanMeters");
  const projection = new StereographicProjection({
    centerLatDeg: centerLat,
    centerLonDeg: centerLon
  });
  const layersEl = root.children.find((c) => c.tagName === "layers");
  if (!layersEl) {
    throw new MapParseError("Missing <layers> element in <radarMap>");
  }
  const layers = [];
  const layersById = {};
  const fixesById = {};
  for (const layerEl of layersEl.children) {
    if (layerEl.tagName !== "layer") {
      throw new MapParseError(`Unexpected element <${layerEl.tagName}> inside <layers>; expected <layer>`);
    }
    const layerId = requireAttr(layerEl, "id");
    if (layersById[layerId]) {
      throw new MapParseError(`Duplicate layer id "${layerId}"`);
    }
    const layerName = optionalAttr(layerEl, "name") ?? layerId;
    const defaultVisible = parseBooleanAttr(layerEl, "defaultVisible", true);
    const elements = [];
    for (const child of layerEl.children) {
      const element = parseMapElement(child, projection);
      elements.push(element);
      if (element.kind === "fix") {
        fixesById[element.id.toUpperCase()] = element;
      }
    }
    const layer = {
      id: layerId,
      name: layerName,
      defaultVisible,
      elements
    };
    layers.push(layer);
    layersById[layerId] = layer;
  }
  const map = {
    id: mapId,
    name: mapName,
    projection: {
      center: latLonDeg(centerLat, centerLon),
      initialSpanMeters
    },
    layers,
    layersById,
    fixesById
  };
  return {
    map,
    projection
  };
}

// shared/protocol.ts
var PROTOCOL_VERSION = 1;
var ProtocolError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "ProtocolError";
  }
};
function createMessage(type, payload, timestamp = Date.now()) {
  return {
    version: PROTOCOL_VERSION,
    type,
    timestamp,
    payload
  };
}
function isRecord2(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function parseEnvelopeBase(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ProtocolError("Invalid JSON message");
  }
  if (!isRecord2(parsed)) {
    throw new ProtocolError("Protocol message must be a JSON object");
  }
  if (parsed.version !== PROTOCOL_VERSION) {
    throw new ProtocolError(`Unsupported protocol version: ${String(parsed.version)}`);
  }
  if (typeof parsed.type !== "string" || parsed.type.length === 0) {
    throw new ProtocolError("Missing or invalid message type");
  }
  if (typeof parsed.timestamp !== "number" || !Number.isFinite(parsed.timestamp)) {
    throw new ProtocolError("Missing or invalid message timestamp");
  }
  if (!isRecord2(parsed.payload)) {
    throw new ProtocolError("Message payload must be an object");
  }
  return {
    type: parsed.type,
    timestamp: parsed.timestamp,
    payload: parsed.payload
  };
}
function requireString(obj, field, allowEmpty = false) {
  const val = obj[field];
  if (typeof val !== "string" || !allowEmpty && val.trim().length === 0) {
    throw new ProtocolError(`Invalid string field "${field}"`);
  }
  return val;
}
function requireFiniteNumber(obj, field) {
  const val = obj[field];
  if (typeof val !== "number" || !Number.isFinite(val)) {
    throw new ProtocolError(`Invalid numeric field "${field}"`);
  }
  return val;
}
var VALID_SIM_STATES = /* @__PURE__ */ new Set([
  "disconnected",
  "connecting",
  "connected",
  "loading",
  "ready",
  "running",
  "paused",
  "terminated"
]);
var VALID_NOTICE_LEVELS = /* @__PURE__ */ new Set([
  "info",
  "warn",
  "error"
]);
function parseServerMessage(raw) {
  const { type, timestamp, payload } = parseEnvelopeBase(raw);
  switch (type) {
    case "session:welcome": {
      const sessionId = requireString(payload, "sessionId");
      if (!Array.isArray(payload.exercises)) {
        throw new ProtocolError('Invalid "exercises" array in session:welcome');
      }
      if (!isRecord2(payload.defaults)) {
        throw new ProtocolError('Invalid "defaults" object in session:welcome');
      }
      return createMessage("session:welcome", {
        sessionId,
        exercises: payload.exercises,
        defaults: payload.defaults
      }, timestamp);
    }
    case "sim:state": {
      const state = requireString(payload, "state");
      if (!VALID_SIM_STATES.has(state)) {
        throw new ProtocolError(`Invalid sim:state value: "${state}"`);
      }
      const exerciseId = payload.exerciseId === null ? null : requireString(payload, "exerciseId");
      const simTimeSec = requireFiniteNumber(payload, "simTimeSec");
      const speed = requireFiniteNumber(payload, "speed");
      const message = typeof payload.message === "string" ? payload.message : void 0;
      return createMessage("sim:state", {
        state,
        exerciseId,
        simTimeSec,
        speed,
        ...message !== void 0 ? {
          message
        } : {}
      }, timestamp);
    }
    case "radar:tracks": {
      const simTimeSec = requireFiniteNumber(payload, "simTimeSec");
      if (!Array.isArray(payload.aircraft)) {
        throw new ProtocolError('Invalid "aircraft" array in radar:tracks');
      }
      return createMessage("radar:tracks", {
        simTimeSec,
        aircraft: payload.aircraft
      }, timestamp);
    }
    case "voice:readback": {
      const callsign = payload.callsign === null ? null : requireString(payload, "callsign");
      if (typeof payload.accepted !== "boolean") {
        throw new ProtocolError('Invalid "accepted" boolean in voice:readback');
      }
      const pilotText = requireString(payload, "pilotText");
      const commandSummary = typeof payload.commandSummary === "string" ? payload.commandSummary : void 0;
      const transcript = typeof payload.transcript === "string" ? payload.transcript : void 0;
      return createMessage("voice:readback", {
        callsign,
        accepted: payload.accepted,
        pilotText,
        ...commandSummary !== void 0 ? {
          commandSummary
        } : {},
        ...transcript !== void 0 ? {
          transcript
        } : {}
      }, timestamp);
    }
    case "sim:notice": {
      const level = requireString(payload, "level");
      if (!VALID_NOTICE_LEVELS.has(level)) {
        throw new ProtocolError(`Invalid sim:notice level: "${level}"`);
      }
      const text = requireString(payload, "text");
      const displayOnCanvas = typeof payload.displayOnCanvas === "boolean" ? payload.displayOnCanvas : void 0;
      return createMessage("sim:notice", {
        level,
        text,
        ...displayOnCanvas !== void 0 ? {
          displayOnCanvas
        } : {}
      }, timestamp);
    }
    default:
      throw new ProtocolError(`Unknown server message type: "${type}"`);
  }
}

// client/net/ws-client.ts
var RadarWsClient = class {
  #handlers;
  #socket = null;
  constructor(handlers) {
    this.#handlers = handlers;
  }
  get isOpen() {
    return this.#socket !== null && this.#socket.readyState === WebSocket.OPEN;
  }
  connect(url) {
    this.disconnect();
    const targetUrl = url ?? this.#defaultWsUrl();
    const ws = new WebSocket(targetUrl);
    this.#socket = ws;
    ws.onmessage = (ev) => {
      if (this.#socket !== ws) return;
      if (typeof ev.data !== "string") return;
      try {
        const msg = parseServerMessage(ev.data);
        this.#handlers.onMessage(msg);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        this.#handlers.onError(`Protocol error: ${detail}`);
      }
    };
    ws.onerror = () => {
      if (this.#socket !== ws) return;
      this.#handlers.onError("WebSocket connection error");
    };
    ws.onclose = () => {
      if (this.#socket !== ws) return;
      this.#socket = null;
      this.#handlers.onClose();
    };
  }
  disconnect() {
    if (!this.#socket) return;
    const ws = this.#socket;
    this.#socket = null;
    ws.onmessage = null;
    ws.onerror = null;
    ws.onclose = null;
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      ws.close();
    }
  }
  send(msg) {
    if (!this.#socket || this.#socket.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.#socket.send(JSON.stringify(msg));
    return true;
  }
  loadExercise(exerciseId, voiceModel) {
    return this.send(createMessage("sim:load", {
      exerciseId,
      voiceModel
    }));
  }
  start() {
    return this.send(createMessage("sim:start", {}));
  }
  pause() {
    return this.send(createMessage("sim:pause", {}));
  }
  resume() {
    return this.send(createMessage("sim:resume", {}));
  }
  terminate() {
    return this.send(createMessage("sim:terminate", {}));
  }
  setSpeed(multiplier) {
    return this.send(createMessage("sim:speed", {
      multiplier
    }));
  }
  sendClearance(text, source, voiceModel) {
    return this.send(createMessage("voice:clearance", {
      text,
      source,
      voiceModel
    }));
  }
  sendAudioClearance(audioBase64, format, voiceModel) {
    return this.send(createMessage("voice:audio", {
      audioBase64,
      format,
      voiceModel
    }));
  }
  #defaultWsUrl() {
    const protocol = globalThis.location.protocol === "https:" ? "wss:" : "ws:";
    return `${protocol}//${globalThis.location.host}/ws`;
  }
};

// shared/geometry.ts
function clamp(value, min, max) {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}
function snapPixel(coord, dpr) {
  return dpr === 1 ? Math.floor(coord) - 0.5 : coord;
}
function rectCenter(rect) {
  return {
    x: rect.x + rect.width / 2,
    y: rect.y + rect.height / 2
  };
}
function isPointInRect(px, py, rect, padding = 0) {
  return px >= rect.x - padding && px <= rect.x + rect.width + padding && py >= rect.y - padding && py <= rect.y + rect.height + padding;
}
function worldBoundsContainPoint(bounds, x, y) {
  return x >= bounds.left && x <= bounds.right && y >= bounds.bottom && y <= bounds.top;
}
function worldBoundsIntersect(a, b) {
  return a.left <= b.right && a.right >= b.left && a.bottom <= b.top && a.top >= b.bottom;
}
function clipLeaderLine(headX, headY, labelRect) {
  if (labelRect.width <= 0 || labelRect.height <= 0) {
    return null;
  }
  if (isPointInRect(headX, headY, labelRect)) {
    return null;
  }
  const center = rectCenter(labelRect);
  const vx = center.x - headX;
  const vy = center.y - headY;
  const minX = labelRect.x;
  const maxX = labelRect.x + labelRect.width;
  const minY = labelRect.y;
  const maxY = labelRect.y + labelRect.height;
  let tEnter = 0;
  let tExit = 1;
  if (vx === 0) {
    if (headX < minX || headX > maxX) return null;
  } else {
    const t1 = (minX - headX) / vx;
    const t2 = (maxX - headX) / vx;
    const txMin = Math.min(t1, t2);
    const txMax = Math.max(t1, t2);
    if (txMin > tEnter) tEnter = txMin;
    if (txMax < tExit) tExit = txMax;
  }
  if (vy === 0) {
    if (headY < minY || headY > maxY) return null;
  } else {
    const t1 = (minY - headY) / vy;
    const t2 = (maxY - headY) / vy;
    const tyMin = Math.min(t1, t2);
    const tyMax = Math.max(t1, t2);
    if (tyMin > tEnter) tEnter = tyMin;
    if (tyMax < tExit) tExit = tyMax;
  }
  if (tEnter > tExit) {
    return null;
  }
  return {
    x1: headX,
    y1: headY,
    x2: headX + tEnter * vx,
    y2: headY + tEnter * vy
  };
}

// client/radar/dynamic-radar-renderer.ts
var DEFAULT_LABEL_OFFSET = {
  dx: 28,
  dy: -46
};
var DEG_TO_RAD2 = Math.PI / 180;
var LABEL_FONT = "11px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
var CLOCK_FONT = "600 13px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
var HUD_FONT = "600 10px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
var BANNER_FONT = "600 15px system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
var LINE_HEIGHT = 13;
var LABEL_PAD = 4;
var HEAD_HALF = 3;
function formatSimClock(simTimeSec) {
  const total = Math.max(0, Math.floor(simTimeSec));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor(total % 3600 / 60);
  const secs = total % 60;
  return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}
function formatAircraftLabelLines(ac) {
  const gsTens = String(Math.round(ac.groundSpeedKt / 10)).padStart(2, "0");
  const line1 = `${ac.callsign} ${gsTens}`;
  const fl = String(ac.flightLevel).padStart(3, "0");
  const trend = ac.verticalTrend === "climbing" ? "\u2191" : ac.verticalTrend === "descending" ? "\u2193" : "";
  const roc = trend && ac.verticalRateFpm > 0 ? ` ${Math.round(ac.verticalRateFpm / 100)}` : "";
  const line2 = `${fl}${trend}${roc}`;
  const dest = ac.destination || ac.sector;
  const line3 = `${ac.type} ${dest}`.trim();
  return [
    line1,
    line2,
    line3
  ];
}
var DynamicRadarRenderer = class {
  #ctx;
  #hitRegistry;
  #renderCount = 0;
  constructor(ctx, hitRegistry) {
    this.#ctx = ctx;
    this.#hitRegistry = hitRegistry;
  }
  get renderCount() {
    return this.#renderCount;
  }
  clear(viewport) {
    this.#hitRegistry.clear();
    this.#ctx.clearRect(0, 0, viewport.cssWidth, viewport.cssHeight);
  }
  render(viewport, state) {
    this.#renderCount++;
    const ctx = this.#ctx;
    ctx.clearRect(0, 0, viewport.cssWidth, viewport.cssHeight);
    this.#hitRegistry.clear();
    const { projection, aircraft, theme, dpr } = state;
    if (projection && aircraft.length > 0) {
      const sorted = this.#hitRegistry.sortForRender(aircraft);
      for (const ac of sorted) {
        this.#drawAircraft(ac, projection, viewport, state);
      }
    }
    const topInset = Math.max(0, state.hudTopInset ?? 0);
    const bottomInset = Math.max(0, state.hudBottomInset ?? 0);
    if (state.showClock) {
      this.#drawClock(viewport, state.simTimeSec, state.speed, theme, bottomInset);
    }
    this.#drawAudioIndicators(viewport, state.pttActive, state.ttsActive, theme, dpr, bottomInset);
    if (state.bannerText) {
      this.#drawBanner(viewport, state.bannerText, theme, topInset);
    }
  }
  #drawAircraft(ac, projection, viewport, state) {
    const ctx = this.#ctx;
    const { labelOffsets, hoveredCallsign, draggedCallsign, showSpeedVector, levelBand, theme, dpr } = state;
    const world = projection.toCartesian(ac.lat, ac.lon);
    const headPx = viewport.worldToCanvas(world);
    const hx = headPx.i;
    const hy = headPx.j;
    if (hx < -160 || hx > viewport.cssWidth + 160 || hy < -160 || hy > viewport.cssHeight + 160) {
      return;
    }
    const isHighlighted = ac.callsign === hoveredCallsign || ac.callsign === draggedCallsign;
    const inBand = ac.flightLevel >= levelBand.lowFL && ac.flightLevel <= levelBand.highFL;
    const color = isHighlighted ? theme.aircraftHovered : inBand ? theme.aircraftInBand : theme.aircraftDimmed;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = isHighlighted ? 1.5 : 1.1;
    for (let idx = 0; idx < ac.history.length; idx++) {
      const hpt = ac.history[idx];
      const hw = projection.toCartesian(hpt.lat, hpt.lon);
      const hpx = viewport.worldToCanvas(hw);
      const fade = Math.max(0.35, 1 - idx * 0.16);
      ctx.globalAlpha = fade;
      ctx.fillRect(snapPixel(hpx.i - 1.5, dpr), snapPixel(hpx.j - 1.5, dpr), 3, 3);
    }
    ctx.globalAlpha = 1;
    if (showSpeedVector && ac.groundSpeedKt > 0) {
      const dist1MinM = ac.groundSpeedKt * NAUTICAL_MILE_METERS / 60;
      const rad = ac.headingDeg * DEG_TO_RAD2;
      const tipPx = viewport.worldXYToCanvas(world.x + Math.sin(rad) * dist1MinM, world.y + Math.cos(rad) * dist1MinM);
      ctx.beginPath();
      ctx.moveTo(hx, hy);
      ctx.lineTo(tipPx.i, tipPx.j);
      ctx.stroke();
    }
    const sx = snapPixel(hx - HEAD_HALF, dpr);
    const sy = snapPixel(hy - HEAD_HALF, dpr);
    ctx.strokeRect(sx, sy, HEAD_HALF * 2, HEAD_HALF * 2);
    ctx.fillRect(hx - 1, hy - 1, 2, 2);
    ctx.font = LABEL_FONT;
    ctx.textBaseline = "top";
    ctx.textAlign = "left";
    const lines = formatAircraftLabelLines(ac);
    let maxTextWidth = 0;
    for (const line of lines) {
      const w = ctx.measureText(line).width;
      if (w > maxTextWidth) maxTextWidth = w;
    }
    const offset = labelOffsets.get(ac.callsign) ?? DEFAULT_LABEL_OFFSET;
    const labelRect = {
      x: Math.round(hx + offset.dx),
      y: Math.round(hy + offset.dy),
      width: Math.ceil(maxTextWidth) + LABEL_PAD * 2,
      height: lines.length * LINE_HEIGHT + LABEL_PAD * 2 - 2
    };
    const leader = clipLeaderLine(hx, hy, labelRect);
    if (leader) {
      ctx.beginPath();
      ctx.moveTo(leader.x1, leader.y1);
      ctx.lineTo(leader.x2, leader.y2);
      ctx.stroke();
    }
    if (isHighlighted) {
      ctx.save();
      ctx.fillStyle = theme.bannerBg;
      ctx.fillRect(labelRect.x, labelRect.y, labelRect.width, labelRect.height);
      ctx.strokeStyle = theme.aircraftHovered;
      ctx.lineWidth = 1;
      ctx.strokeRect(snapPixel(labelRect.x, dpr), snapPixel(labelRect.y, dpr), labelRect.width, labelRect.height);
      ctx.restore();
    }
    ctx.fillStyle = color;
    for (let i = 0; i < lines.length; i++) {
      ctx.fillText(lines[i], labelRect.x + LABEL_PAD, labelRect.y + LABEL_PAD + i * LINE_HEIGHT);
    }
    const headRect = {
      x: hx - HEAD_HALF - 2,
      y: hy - HEAD_HALF - 2,
      width: (HEAD_HALF + 2) * 2,
      height: (HEAD_HALF + 2) * 2
    };
    this.#hitRegistry.register({
      callsign: ac.callsign,
      labelRect,
      headRect
    });
    ctx.restore();
  }
  #drawClock(viewport, simTimeSec, speed, theme, bottomInset) {
    const ctx = this.#ctx;
    ctx.save();
    ctx.font = CLOCK_FONT;
    ctx.textBaseline = "bottom";
    ctx.textAlign = "left";
    ctx.fillStyle = theme.clockText;
    const suffix = speed > 1 ? `  [${speed}x]` : "";
    ctx.fillText(`${formatSimClock(simTimeSec)}${suffix}`, 14, viewport.cssHeight - bottomInset - 12);
    ctx.restore();
  }
  #drawAudioIndicators(viewport, pttActive, ttsActive, theme, dpr, bottomInset) {
    const ctx = this.#ctx;
    const size = 14;
    const y = viewport.cssHeight - bottomInset - size - 12;
    const ttsX = viewport.cssWidth - size - 14;
    const pttX = ttsX - size - 36;
    ctx.save();
    ctx.font = HUD_FONT;
    ctx.textBaseline = "middle";
    ctx.textAlign = "right";
    ctx.fillStyle = theme.clockText;
    ctx.fillText("PTT", pttX - 5, y + size / 2);
    ctx.fillStyle = pttActive ? theme.indicatorPtt : theme.indicatorIdle;
    ctx.fillRect(snapPixel(pttX, dpr), snapPixel(y, dpr), size, size);
    ctx.fillStyle = theme.clockText;
    ctx.fillText("TTS", ttsX - 5, y + size / 2);
    ctx.fillStyle = ttsActive ? theme.indicatorTts : theme.indicatorIdle;
    ctx.fillRect(snapPixel(ttsX, dpr), snapPixel(y, dpr), size, size);
    ctx.restore();
  }
  #drawBanner(viewport, text, theme, topInset) {
    const ctx = this.#ctx;
    ctx.save();
    ctx.font = BANNER_FONT;
    const metrics = ctx.measureText(text);
    const padX = 22;
    const boxW = Math.max(200, Math.ceil(metrics.width) + padX * 2);
    const boxH = 44;
    const x = Math.round((viewport.cssWidth - boxW) / 2);
    const y = Math.max(topInset + 18, Math.round(viewport.cssHeight * 0.14));
    ctx.fillStyle = theme.bannerBg;
    ctx.strokeStyle = theme.bannerBorder;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(x, y, boxW, boxH, 6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = theme.bannerText;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, x + boxW / 2, y + boxH / 2);
    ctx.restore();
  }
};

// client/radar/hit-registry.ts
var HitRegistry = class {
  #entries = [];
  #zOrder = /* @__PURE__ */ new Map();
  #zCounter = 0;
  clear() {
    this.#entries = [];
  }
  register(entry) {
    this.#entries.push(entry);
  }
  getEntry(callsign) {
    for (let i = this.#entries.length - 1; i >= 0; i--) {
      if (this.#entries[i].callsign === callsign) {
        return this.#entries[i];
      }
    }
    return void 0;
  }
  /** Promote a callsign to the top of the draw & hit-test z-order. */
  bringToFront(callsign) {
    this.#zCounter++;
    this.#zOrder.set(callsign, this.#zCounter);
  }
  resetZOrder() {
    this.#zOrder.clear();
    this.#zCounter = 0;
  }
  /** Return a shallow copy of aircraft ordered bottom-to-top for rendering. */
  sortForRender(items) {
    return [
      ...items
    ].sort((a, b) => {
      const za = this.#zOrder.get(a.callsign) ?? 0;
      const zb = this.#zOrder.get(b.callsign) ?? 0;
      return za - zb;
    });
  }
  /** Find the top-most aircraft label or head symbol under canvas pixel `(i, j)`. */
  hitTest(i, j, padding = 4) {
    for (let idx = this.#entries.length - 1; idx >= 0; idx--) {
      const entry = this.#entries[idx];
      if (isPointInRect(i, j, entry.labelRect, padding)) {
        return {
          callsign: entry.callsign,
          part: "label",
          entry
        };
      }
      if (isPointInRect(i, j, entry.headRect, padding)) {
        return {
          callsign: entry.callsign,
          part: "head",
          entry
        };
      }
    }
    return null;
  }
};

// client/radar/interaction-controller.ts
var WHEEL_ZOOM_SENSITIVITY = 14e-4;
var RadarInteractionController = class {
  #opts;
  #mode = {
    kind: "idle"
  };
  #hoveredCallsign = null;
  constructor(options) {
    this.#opts = options;
    this.#bindEvents();
  }
  #bindEvents() {
    const { canvas, container } = this.#opts;
    canvas.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0) return;
      const { i, j } = this.#eventToCanvas(ev);
      const hit = this.#opts.hitRegistry.hitTest(i, j);
      if (hit && hit.part === "label") {
        this.#opts.hitRegistry.bringToFront(hit.callsign);
        const startOffset = this.#opts.getLabelOffset(hit.callsign) ?? DEFAULT_LABEL_OFFSET;
        this.#mode = {
          kind: "draggingLabel",
          pointerId: ev.pointerId,
          callsign: hit.callsign,
          startX: ev.clientX,
          startY: ev.clientY,
          startOffset
        };
        canvas.setPointerCapture(ev.pointerId);
        container.classList.add("is-dragging-label");
        this.#opts.onDragStart(hit.callsign);
        return;
      }
      this.#mode = {
        kind: "panning",
        pointerId: ev.pointerId,
        lastX: ev.clientX,
        lastY: ev.clientY
      };
      canvas.setPointerCapture(ev.pointerId);
      container.classList.add("is-panning");
    });
    canvas.addEventListener("pointermove", (ev) => {
      if (this.#mode.kind === "draggingLabel") {
        if (ev.pointerId !== this.#mode.pointerId) return;
        const dx = ev.clientX - this.#mode.startX;
        const dy = ev.clientY - this.#mode.startY;
        this.#opts.onLabelOffsetChange(this.#mode.callsign, {
          dx: Math.round(this.#mode.startOffset.dx + dx),
          dy: Math.round(this.#mode.startOffset.dy + dy)
        });
        return;
      }
      if (this.#mode.kind === "panning") {
        if (ev.pointerId !== this.#mode.pointerId) return;
        const dx = ev.clientX - this.#mode.lastX;
        const dy = ev.clientY - this.#mode.lastY;
        this.#mode.lastX = ev.clientX;
        this.#mode.lastY = ev.clientY;
        this.#opts.viewport.pan(dx, dy);
        this.#opts.onViewportChange();
        return;
      }
      const { i, j } = this.#eventToCanvas(ev);
      const hit = this.#opts.hitRegistry.hitTest(i, j);
      const nextHovered = hit ? hit.callsign : null;
      container.classList.toggle("is-hovering-label", hit?.part === "label");
      if (nextHovered !== this.#hoveredCallsign) {
        this.#hoveredCallsign = nextHovered;
        this.#opts.onHoverChange(nextHovered);
      }
    });
    const endPointer = (ev) => {
      if (this.#mode.kind === "idle") return;
      if (ev.pointerId !== this.#mode.pointerId) return;
      const wasDragging = this.#mode.kind === "draggingLabel";
      this.#mode = {
        kind: "idle"
      };
      if (canvas.hasPointerCapture(ev.pointerId)) {
        canvas.releasePointerCapture(ev.pointerId);
      }
      container.classList.remove("is-panning", "is-dragging-label");
      if (wasDragging) {
        this.#opts.onDragEnd();
      }
    };
    canvas.addEventListener("pointerup", endPointer);
    canvas.addEventListener("pointercancel", endPointer);
    canvas.addEventListener("pointerleave", () => {
      if (this.#mode.kind !== "idle") return;
      container.classList.remove("is-hovering-label");
      if (this.#hoveredCallsign !== null) {
        this.#hoveredCallsign = null;
        this.#opts.onHoverChange(null);
      }
    });
    canvas.addEventListener("wheel", (ev) => {
      ev.preventDefault();
      const { i, j } = this.#eventToCanvas(ev);
      const clampedDelta = Math.max(-240, Math.min(240, ev.deltaY));
      const factor = Math.exp(-clampedDelta * WHEEL_ZOOM_SENSITIVITY);
      this.#opts.viewport.zoomAt(i, j, factor);
      this.#opts.onViewportChange();
    }, {
      passive: false
    });
  }
  #eventToCanvas(ev) {
    const rect = this.#opts.canvas.getBoundingClientRect();
    return {
      i: ev.clientX - rect.left,
      j: ev.clientY - rect.top
    };
  }
};

// client/radar/themes.ts
var DARK_THEME = {
  mode: "dark",
  canvasBg: "#07223d",
  mapLine: "#2d587c",
  sectorPolygon: "#4f7744",
  fixSymbol: "#6ea0c8",
  airportSymbol: "#7aa2c4",
  runway: "#a0b8d0",
  navaidSymbol: "#8fa8c8",
  airspaceRing: "#6a8a5e",
  mapLabel: "#7ea1be",
  aircraftInBand: "#4ec3ff",
  aircraftDimmed: "rgba(78, 195, 255, 0.35)",
  aircraftHovered: "#ffd166",
  clockText: "#c8d8e8",
  bannerBg: "rgba(7, 34, 61, 0.9)",
  bannerBorder: "#4ec3ff",
  bannerText: "#e6f1ff",
  indicatorIdle: "#3b5268",
  indicatorPtt: "#e63946",
  indicatorTts: "#2ec4b6"
};
var DAYLIGHT_THEME = {
  mode: "daylight",
  canvasBg: "#eaf1f8",
  mapLine: "#9ab3ca",
  sectorPolygon: "#548257",
  fixSymbol: "#446e92",
  airportSymbol: "#335c81",
  runway: "#334e68",
  navaidSymbol: "#496d8d",
  airspaceRing: "#5a8460",
  mapLabel: "#4a6580",
  aircraftInBand: "#0369a1",
  aircraftDimmed: "rgba(3, 105, 161, 0.32)",
  aircraftHovered: "#d97706",
  clockText: "#0f2942",
  bannerBg: "rgba(234, 241, 248, 0.94)",
  bannerBorder: "#0284c7",
  bannerText: "#0d2238",
  indicatorIdle: "#9db3c8",
  indicatorPtt: "#dc2626",
  indicatorTts: "#16a34a"
};
function getRadarTheme(mode) {
  return mode === "daylight" ? DAYLIGHT_THEME : DARK_THEME;
}
function resolveMapColor(theme, xmlColor, themeFallback) {
  if (theme.mode === "daylight") {
    return themeFallback;
  }
  return xmlColor ?? themeFallback;
}

// client/radar/static-map-renderer.ts
var DEG_TO_RAD3 = Math.PI / 180;
var LABEL_FONT2 = "10px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
function applyLineStyle(ctx, style) {
  if (style === "dashed") {
    ctx.setLineDash([
      6,
      4
    ]);
  } else if (style === "dotted") {
    ctx.setLineDash([
      2,
      4
    ]);
  } else {
    ctx.setLineDash([]);
  }
}
function polylineBounds(points) {
  let left = Infinity;
  let right = -Infinity;
  let bottom = Infinity;
  let top = -Infinity;
  for (const p of points) {
    if (p.x < left) left = p.x;
    if (p.x > right) right = p.x;
    if (p.y < bottom) bottom = p.y;
    if (p.y > top) top = p.y;
  }
  return {
    left,
    right,
    bottom,
    top
  };
}
var StaticMapRenderer = class {
  #ctx;
  #renderCount = 0;
  constructor(ctx) {
    this.#ctx = ctx;
  }
  get renderCount() {
    return this.#renderCount;
  }
  clear(viewport, theme) {
    const ctx = this.#ctx;
    ctx.save();
    ctx.setLineDash([]);
    ctx.fillStyle = theme.canvasBg;
    ctx.fillRect(0, 0, viewport.cssWidth, viewport.cssHeight);
    ctx.restore();
  }
  render(viewport, state) {
    this.#renderCount++;
    const ctx = this.#ctx;
    const { map, visibleLayers, theme, showDescriptions, dpr } = state;
    ctx.save();
    ctx.setLineDash([]);
    ctx.fillStyle = theme.canvasBg;
    ctx.fillRect(0, 0, viewport.cssWidth, viewport.cssHeight);
    if (!map) {
      ctx.restore();
      return;
    }
    const visibleBounds = viewport.getVisibleWorldBounds(48);
    ctx.font = LABEL_FONT2;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    for (const layer of map.layers) {
      if (!visibleLayers.has(layer.id)) continue;
      for (const element of layer.elements) {
        this.#drawElement(element, viewport, visibleBounds, theme, showDescriptions, dpr);
      }
    }
    ctx.restore();
  }
  #drawElement(el, viewport, bounds, theme, showDescriptions, dpr) {
    switch (el.kind) {
      case "polygon":
        this.#drawPolygon(el, viewport, bounds, theme, showDescriptions);
        break;
      case "line":
        this.#drawLine(el, viewport, bounds, theme, showDescriptions);
        break;
      case "circle":
        this.#drawCircle(el, viewport, bounds, theme, showDescriptions);
        break;
      case "arc":
        this.#drawArc(el, viewport, bounds, theme, showDescriptions);
        break;
      case "runway":
        this.#drawRunway(el, viewport, bounds, theme, showDescriptions);
        break;
      case "airport":
        this.#drawAirport(el, viewport, bounds, theme, showDescriptions, dpr);
        break;
      case "navaid":
        this.#drawNavaid(el, viewport, bounds, theme, showDescriptions, dpr);
        break;
      case "fix":
        this.#drawFix(el, viewport, bounds, theme, showDescriptions, dpr);
        break;
    }
  }
  #drawPolygon(el, viewport, bounds, theme, showDescriptions) {
    if (!worldBoundsIntersect(polylineBounds(el.points), bounds)) return;
    const ctx = this.#ctx;
    ctx.save();
    ctx.strokeStyle = resolveMapColor(theme, el.color, theme.sectorPolygon);
    ctx.lineWidth = 1.25;
    applyLineStyle(ctx, el.lineStyle);
    ctx.beginPath();
    let sumI = 0;
    let sumJ = 0;
    for (let idx = 0; idx < el.points.length; idx++) {
      const px = viewport.worldToCanvas(el.points[idx]);
      sumI += px.i;
      sumJ += px.j;
      if (idx === 0) {
        ctx.moveTo(px.i, px.j);
      } else {
        ctx.lineTo(px.i, px.j);
      }
    }
    if (el.closed) {
      ctx.closePath();
    }
    ctx.stroke();
    if (showDescriptions && el.label) {
      ctx.setLineDash([]);
      ctx.fillStyle = theme.mapLabel;
      ctx.textAlign = "center";
      ctx.fillText(el.label, sumI / el.points.length, sumJ / el.points.length);
    }
    ctx.restore();
  }
  #drawLine(el, viewport, bounds, theme, showDescriptions) {
    if (!worldBoundsIntersect(polylineBounds(el.points), bounds)) return;
    const ctx = this.#ctx;
    ctx.save();
    ctx.strokeStyle = resolveMapColor(theme, el.color, theme.mapLine);
    ctx.lineWidth = 1;
    applyLineStyle(ctx, el.lineStyle);
    ctx.beginPath();
    for (let idx = 0; idx < el.points.length; idx++) {
      const px = viewport.worldToCanvas(el.points[idx]);
      if (idx === 0) {
        ctx.moveTo(px.i, px.j);
      } else {
        ctx.lineTo(px.i, px.j);
      }
    }
    ctx.stroke();
    if (showDescriptions && el.label && el.points.length >= 2) {
      const midIdx = Math.floor(el.points.length / 2);
      const a = viewport.worldToCanvas(el.points[midIdx - 1]);
      const b = viewport.worldToCanvas(el.points[midIdx]);
      ctx.setLineDash([]);
      ctx.fillStyle = theme.mapLabel;
      ctx.textAlign = "center";
      ctx.fillText(el.label, (a.i + b.i) / 2, (a.j + b.j) / 2 - 6);
    }
    ctx.restore();
  }
  #drawCircle(el, viewport, bounds, theme, showDescriptions) {
    const circleBounds = {
      left: el.center.x - el.radiusMeters,
      right: el.center.x + el.radiusMeters,
      bottom: el.center.y - el.radiusMeters,
      top: el.center.y + el.radiusMeters
    };
    if (!worldBoundsIntersect(circleBounds, bounds)) return;
    const centerPx = viewport.worldToCanvas(el.center);
    const radiusPx = viewport.metersToPixels(el.radiusMeters);
    if (radiusPx < 1) return;
    const ctx = this.#ctx;
    ctx.save();
    ctx.strokeStyle = resolveMapColor(theme, el.color, theme.airspaceRing);
    ctx.lineWidth = 1;
    applyLineStyle(ctx, el.lineStyle);
    ctx.beginPath();
    ctx.arc(centerPx.i, centerPx.j, radiusPx, 0, Math.PI * 2);
    ctx.stroke();
    if (showDescriptions && el.label) {
      ctx.setLineDash([]);
      ctx.fillStyle = theme.mapLabel;
      ctx.textAlign = "center";
      ctx.fillText(el.label, centerPx.i, centerPx.j - radiusPx - 6);
    }
    ctx.restore();
  }
  #drawArc(el, viewport, bounds, theme, showDescriptions) {
    const arcBounds = {
      left: el.center.x - el.radiusMeters,
      right: el.center.x + el.radiusMeters,
      bottom: el.center.y - el.radiusMeters,
      top: el.center.y + el.radiusMeters
    };
    if (!worldBoundsIntersect(arcBounds, bounds)) return;
    const centerPx = viewport.worldToCanvas(el.center);
    const radiusPx = viewport.metersToPixels(el.radiusMeters);
    if (radiusPx < 1) return;
    const startRad = (el.startDeg - 90) * DEG_TO_RAD3;
    const endRad = (el.endDeg - 90) * DEG_TO_RAD3;
    const ctx = this.#ctx;
    ctx.save();
    ctx.strokeStyle = resolveMapColor(theme, el.color, theme.airspaceRing);
    ctx.lineWidth = 1.25;
    applyLineStyle(ctx, el.lineStyle);
    ctx.beginPath();
    ctx.arc(centerPx.i, centerPx.j, radiusPx, startRad, endRad, false);
    ctx.stroke();
    if (showDescriptions && el.label) {
      const midRad = (startRad + endRad) / 2;
      const lx = centerPx.i + Math.cos(midRad) * (radiusPx + 10);
      const ly = centerPx.j + Math.sin(midRad) * (radiusPx + 10);
      ctx.setLineDash([]);
      ctx.fillStyle = theme.mapLabel;
      ctx.textAlign = "center";
      ctx.fillText(el.label, lx, ly);
    }
    ctx.restore();
  }
  #drawRunway(el, viewport, bounds, theme, showDescriptions) {
    if (!worldBoundsIntersect(polylineBounds([
      el.start,
      el.end
    ]), bounds)) {
      return;
    }
    const p1 = viewport.worldToCanvas(el.start);
    const p2 = viewport.worldToCanvas(el.end);
    const dx = p2.i - p1.i;
    const dy = p2.j - p1.j;
    const len = Math.hypot(dx, dy);
    const ctx = this.#ctx;
    ctx.save();
    const color = resolveMapColor(theme, el.color, theme.runway);
    if (len >= 4) {
      const ux = dx / len;
      const uy = dy / len;
      const extPx = Math.min(48, Math.max(12, len * 1.4));
      ctx.strokeStyle = theme.mapLine;
      ctx.lineWidth = 1;
      ctx.setLineDash([
        4,
        4
      ]);
      ctx.beginPath();
      ctx.moveTo(p1.i - ux * extPx, p1.j - uy * extPx);
      ctx.lineTo(p1.i, p1.j);
      ctx.moveTo(p2.i, p2.j);
      ctx.lineTo(p2.i + ux * extPx, p2.j + uy * extPx);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(p1.i, p1.j);
    ctx.lineTo(p2.i, p2.j);
    ctx.stroke();
    if (showDescriptions && el.label && len >= 18) {
      ctx.fillStyle = theme.mapLabel;
      ctx.textAlign = "center";
      ctx.fillText(el.label, (p1.i + p2.i) / 2, (p1.j + p2.j) / 2 - 8);
    }
    ctx.restore();
  }
  #drawAirport(el, viewport, bounds, theme, showDescriptions, dpr) {
    if (!worldBoundsContainPoint(bounds, el.pos.x, el.pos.y)) return;
    const px = viewport.worldToCanvas(el.pos);
    const x = snapPixel(px.i, dpr);
    const y = snapPixel(px.j, dpr);
    const ctx = this.#ctx;
    ctx.save();
    ctx.setLineDash([]);
    ctx.strokeStyle = resolveMapColor(theme, el.color, theme.airportSymbol);
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.arc(x, y, 4.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x - 7, y);
    ctx.lineTo(x + 7, y);
    ctx.moveTo(x, y - 7);
    ctx.lineTo(x, y + 7);
    ctx.stroke();
    if (showDescriptions) {
      ctx.fillStyle = theme.mapLabel;
      ctx.textAlign = "left";
      ctx.fillText(el.id, px.i + 9, px.j - 1);
    }
    ctx.restore();
  }
  #drawNavaid(el, viewport, bounds, theme, showDescriptions, dpr) {
    if (!worldBoundsContainPoint(bounds, el.pos.x, el.pos.y)) return;
    const px = viewport.worldToCanvas(el.pos);
    const x = snapPixel(px.i, dpr);
    const y = snapPixel(px.j, dpr);
    const ctx = this.#ctx;
    ctx.save();
    ctx.setLineDash([]);
    const color = resolveMapColor(theme, el.color, theme.navaidSymbol);
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 1;
    if (el.navaidType === "NDB") {
      ctx.setLineDash([
        2,
        2
      ]);
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(x, y, 1.5, 0, Math.PI * 2);
      ctx.fill();
    } else {
      const r = 5;
      ctx.beginPath();
      for (let side = 0; side < 6; side++) {
        const angle = side * 60 * DEG_TO_RAD3;
        const vx = x + Math.cos(angle) * r;
        const vy = y + Math.sin(angle) * r;
        if (side === 0) ctx.moveTo(vx, vy);
        else ctx.lineTo(vx, vy);
      }
      ctx.closePath();
      ctx.stroke();
      if (el.navaidType === "VORDME" || el.navaidType === "DME") {
        ctx.strokeRect(x - 6, y - 5, 12, 10);
      }
      ctx.beginPath();
      ctx.arc(x, y, 1.3, 0, Math.PI * 2);
      ctx.fill();
    }
    if (showDescriptions) {
      ctx.fillStyle = theme.mapLabel;
      ctx.textAlign = "left";
      ctx.fillText(el.id, px.i + 9, px.j);
    }
    ctx.restore();
  }
  #drawFix(el, viewport, bounds, theme, showDescriptions, dpr) {
    if (!worldBoundsContainPoint(bounds, el.pos.x, el.pos.y)) return;
    const px = viewport.worldToCanvas(el.pos);
    const x = snapPixel(px.i, dpr);
    const y = snapPixel(px.j, dpr);
    const ctx = this.#ctx;
    ctx.save();
    ctx.setLineDash([]);
    ctx.strokeStyle = resolveMapColor(theme, el.color, theme.fixSymbol);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, y - 4);
    ctx.lineTo(x + 3.8, y + 3);
    ctx.lineTo(x - 3.8, y + 3);
    ctx.closePath();
    ctx.stroke();
    if (showDescriptions) {
      ctx.fillStyle = theme.mapLabel;
      ctx.textAlign = "left";
      ctx.fillText(el.id, px.i + 6, px.j + 1);
    }
    ctx.restore();
  }
};

// client/radar/viewport.ts
var DEFAULT_MIN_SCALE = 1e-5;
var DEFAULT_MAX_SCALE = 0.5;
var RadarViewport = class {
  #cssWidth;
  #cssHeight;
  #scale;
  #offsetI;
  #offsetJ;
  #minScale;
  #maxScale;
  constructor(options) {
    if (options.cssWidth <= 0 || options.cssHeight <= 0) {
      throw new RangeError(`Viewport dimensions must be positive: ${options.cssWidth}x${options.cssHeight}`);
    }
    this.#cssWidth = options.cssWidth;
    this.#cssHeight = options.cssHeight;
    this.#minScale = options.minScale ?? DEFAULT_MIN_SCALE;
    this.#maxScale = options.maxScale ?? DEFAULT_MAX_SCALE;
    this.#scale = clamp(25e-4, this.#minScale, this.#maxScale);
    this.#offsetI = this.#cssWidth / 2;
    this.#offsetJ = this.#cssHeight / 2;
  }
  get cssWidth() {
    return this.#cssWidth;
  }
  get cssHeight() {
    return this.#cssHeight;
  }
  get scale() {
    return this.#scale;
  }
  get offsetI() {
    return this.#offsetI;
  }
  get offsetJ() {
    return this.#offsetJ;
  }
  /**
   * Fit the viewport to a world-space clipping window while preserving a 1:1 aspect ratio
   * (Thesis Ch. 3.2, Eqs. 4-10).
   */
  fitToWindow(window) {
    if (window.width <= 0 || window.height <= 0) {
      throw new RangeError(`Clipping window dimensions must be positive: ${window.width}x${window.height}`);
    }
    const sx = this.#cssWidth / window.width;
    const sy = this.#cssHeight / window.height;
    this.#scale = clamp(Math.min(sx, sy), this.#minScale, this.#maxScale);
    this.#centerOnWorld(window.centerX, window.centerY);
  }
  /** Center the viewport on a square span in world meters (convenience for XML initialSpanMeters). */
  fitToSpan(spanMeters, centerX = 0, centerY = 0) {
    this.fitToWindow({
      width: spanMeters,
      height: spanMeters,
      centerX,
      centerY
    });
  }
  /** Restore a persisted viewport snapshot (center world coordinates + scale). */
  restoreSnapshot(snapshot) {
    this.#scale = clamp(snapshot.scale, this.#minScale, this.#maxScale);
    this.#centerOnWorld(snapshot.centerX, snapshot.centerY);
  }
  /** Export a serializable snapshot of the current world center and scale. */
  getSnapshot() {
    const center = this.getWorldCenter();
    return {
      centerX: center.x,
      centerY: center.y,
      scale: this.#scale
    };
  }
  /** Return the world coordinate currently at the center of the canvas. */
  getWorldCenter() {
    return this.canvasIJToWorld(this.#cssWidth / 2, this.#cssHeight / 2);
  }
  /**
   * Resize the viewport while keeping the current world center and zoom scale fixed.
   */
  resize(cssWidth, cssHeight) {
    if (cssWidth <= 0 || cssHeight <= 0) {
      return;
    }
    const center = this.getWorldCenter();
    this.#cssWidth = cssWidth;
    this.#cssHeight = cssHeight;
    this.#centerOnWorld(center.x, center.y);
  }
  /** Forward transform: world meters (x, y) -> canvas CSS pixels (i, j). */
  worldToCanvas(world) {
    return this.worldXYToCanvas(world.x, world.y);
  }
  /** Allocation-light forward transform using scalar world coordinates. */
  worldXYToCanvas(x, y) {
    return canvasIJ(x * this.#scale + this.#offsetI, -y * this.#scale + this.#offsetJ);
  }
  /** Inverse transform: canvas CSS pixels (i, j) -> world meters (x, y). */
  canvasToWorld(canvas) {
    return this.canvasIJToWorld(canvas.i, canvas.j);
  }
  /** Allocation-light inverse transform using scalar canvas coordinates. */
  canvasIJToWorld(i, j) {
    return worldXY((i - this.#offsetI) / this.#scale, -(j - this.#offsetJ) / this.#scale);
  }
  /** Pan the viewport by a pointer drag delta in CSS pixels (Req. 11). */
  pan(deltaI, deltaJ) {
    this.#offsetI += deltaI;
    this.#offsetJ += deltaJ;
  }
  /**
   * Zoom multiplicatively around canvas pixel `(anchorI, anchorJ)` so the world point
   * under the cursor stays stationary (Req. 12).
   */
  zoomAt(anchorI, anchorJ, factor) {
    if (!Number.isFinite(factor) || factor <= 0) {
      return;
    }
    const before = this.canvasIJToWorld(anchorI, anchorJ);
    this.#scale = clamp(this.#scale * factor, this.#minScale, this.#maxScale);
    this.#offsetI = anchorI - before.x * this.#scale;
    this.#offsetJ = anchorJ + before.y * this.#scale;
  }
  /** Compute the currently visible world bounding box, optionally expanded by a pixel margin. */
  getVisibleWorldBounds(marginPx = 0) {
    const topLeft = this.canvasIJToWorld(-marginPx, -marginPx);
    const bottomRight = this.canvasIJToWorld(this.#cssWidth + marginPx, this.#cssHeight + marginPx);
    return {
      left: topLeft.x,
      right: bottomRight.x,
      bottom: bottomRight.y,
      top: topLeft.y
    };
  }
  /** Fast culling check for whether a world coordinate lies inside the viewport (+ margin). */
  isWorldPointVisible(x, y, marginPx = 40) {
    return worldBoundsContainPoint(this.getVisibleWorldBounds(marginPx), x, y);
  }
  /** Convert a world distance in meters to CSS pixels at the current zoom scale. */
  metersToPixels(meters) {
    return meters * this.#scale;
  }
  /** Convert a CSS pixel distance to world meters at the current zoom scale. */
  pixelsToMeters(pixels) {
    return pixels / this.#scale;
  }
  #centerOnWorld(centerX, centerY) {
    this.#offsetI = this.#cssWidth / 2 - centerX * this.#scale;
    this.#offsetJ = this.#cssHeight / 2 + centerY * this.#scale;
  }
};

// client/supervisor/fsm.ts
function transitionSupervisorState(current, event) {
  switch (event.type) {
    case "CONNECT_CLICK":
      return current === "disconnected" ? "connecting" : current;
    case "WS_WELCOME":
      return current === "connecting" ? "connected" : current;
    case "WS_ERROR":
    case "WS_CLOSE":
    case "DISCONNECT_CLICK":
      return "disconnected";
    case "SELECT_EXERCISE":
      if (current === "ready" || current === "terminated") {
        return "connected";
      }
      return current;
    case "LOAD_CLICK":
      if (current === "connected" || current === "terminated" || current === "ready") {
        return "loading";
      }
      return current;
    case "SERVER_LOAD_ERROR":
      return current === "loading" ? "connected" : current;
    case "SERVER_STATE":
      if (current === "disconnected") return "disconnected";
      return event.state;
  }
}
function deriveControlStates(state, ctx) {
  const isConnectedOrTerminated = state === "connected" || state === "terminated";
  const isReady = state === "ready";
  const isRunning = state === "running";
  const isPaused = state === "paused";
  const isActiveExercise = isReady || isRunning || isPaused;
  return {
    exerciseSelectEnabled: isConnectedOrTerminated || isReady,
    voiceSelectEnabled: isConnectedOrTerminated || isReady,
    loadEnabled: isConnectedOrTerminated && ctx.hasSelectedExercise,
    runEnabled: isReady || isPaused,
    runLabel: isPaused ? "Resume" : "Run",
    speedEnabled: isActiveExercise,
    pauseEnabled: isRunning,
    terminateEnabled: isActiveExercise,
    connectEnabled: true,
    connectLabel: state === "disconnected" ? "Connect" : "Disconnect",
    fullscreenEnabled: isActiveExercise,
    playbackEnabled: ctx.hasStoredRecording && (isConnectedOrTerminated || isActiveExercise),
    commandInputEnabled: isRunning
  };
}

// client/supervisor/supervisor-ui.ts
var SupervisorUi = class {
  #refs;
  #callbacks;
  #currentState = "disconnected";
  constructor(refs, callbacks) {
    this.#refs = refs;
    this.#callbacks = callbacks;
    this.#bindEvents();
  }
  get selectedExerciseId() {
    return this.#refs.exerciseSelect.value;
  }
  get selectedVoiceModel() {
    return this.#refs.voiceSelect.value;
  }
  setExercises(exercises, selectedId) {
    const sel = this.#refs.exerciseSelect;
    sel.replaceChildren();
    if (exercises.length === 0) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "No exercises";
      sel.appendChild(opt);
      return "";
    }
    for (const ex of exercises) {
      const opt = document.createElement("option");
      opt.value = ex.id;
      opt.textContent = ex.kind === "adsb-live" ? `${ex.name} [LIVE ADS-B]` : ex.kind === "adsb-replay" ? `${ex.name} [ADS-B]` : ex.name;
      opt.title = ex.description;
      sel.appendChild(opt);
    }
    const match = selectedId && exercises.some((e) => e.id === selectedId) ? selectedId : exercises[0].id;
    sel.value = match;
    this.#syncExerciseTitle();
    return match;
  }
  clearExercises() {
    const sel = this.#refs.exerciseSelect;
    sel.replaceChildren();
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "Disconnected";
    sel.appendChild(opt);
    sel.title = "";
  }
  #syncExerciseTitle() {
    const sel = this.#refs.exerciseSelect;
    const selected = sel.selectedOptions[0];
    if (!selected) {
      sel.title = "";
      return;
    }
    const label = selected.textContent ?? "";
    const desc = selected.title;
    sel.title = desc ? `${label} \u2014 ${desc}` : label;
  }
  setVoiceModel(voiceModel) {
    const sel = this.#refs.voiceSelect;
    for (let i = 0; i < sel.options.length; i++) {
      if (sel.options[i].value === voiceModel) {
        sel.value = voiceModel;
        return;
      }
    }
  }
  setSpeed(multiplier) {
    this.#refs.speedSelect.value = String(multiplier);
  }
  render(state, ctx) {
    this.#currentState = state;
    const controls = deriveControlStates(state, ctx);
    this.#refs.exerciseSelect.disabled = !controls.exerciseSelectEnabled;
    this.#refs.voiceSelect.disabled = !controls.voiceSelectEnabled;
    this.#refs.loadBtn.disabled = !controls.loadEnabled;
    this.#refs.runBtn.disabled = !controls.runEnabled;
    this.#refs.runBtn.textContent = controls.runLabel;
    this.#refs.speedSelect.disabled = !controls.speedEnabled;
    this.#refs.pauseBtn.disabled = !controls.pauseEnabled;
    this.#refs.terminateBtn.disabled = !controls.terminateEnabled;
    this.#refs.connectBtn.disabled = !controls.connectEnabled;
    this.#refs.connectBtn.textContent = controls.connectLabel;
    this.#refs.fullscreenBtn.disabled = !controls.fullscreenEnabled;
    this.#refs.playbackBtn.disabled = !controls.playbackEnabled;
  }
  #bindEvents() {
    this.#refs.connectBtn.addEventListener("click", () => {
      if (this.#currentState === "disconnected") {
        this.#callbacks.onConnect();
      } else {
        this.#callbacks.onDisconnect();
      }
    });
    this.#refs.exerciseSelect.addEventListener("change", () => {
      this.#syncExerciseTitle();
      this.#callbacks.onSelectExercise(this.#refs.exerciseSelect.value);
      this.#refs.exerciseSelect.blur();
    });
    this.#refs.voiceSelect.addEventListener("change", () => {
      this.#callbacks.onSelectVoice(this.#refs.voiceSelect.value);
      this.#refs.voiceSelect.blur();
    });
    this.#refs.loadBtn.addEventListener("click", () => {
      this.#callbacks.onLoad();
    });
    this.#refs.runBtn.addEventListener("click", () => {
      this.#callbacks.onRunOrResume();
    });
    this.#refs.speedSelect.addEventListener("change", () => {
      const mult = Number(this.#refs.speedSelect.value);
      if (Number.isFinite(mult)) {
        this.#callbacks.onSpeedChange(mult);
      }
      this.#refs.speedSelect.blur();
    });
    this.#refs.pauseBtn.addEventListener("click", () => {
      this.#callbacks.onPause();
    });
    this.#refs.terminateBtn.addEventListener("click", () => {
      this.#callbacks.onTerminate();
    });
    this.#refs.fullscreenBtn.addEventListener("click", () => {
      this.#callbacks.onFullscreen();
      this.#refs.fullscreenBtn.blur();
    });
    document.addEventListener("fullscreenchange", () => {
      this.#refs.fullscreenBtn.textContent = document.fullscreenElement ? "Exit Fullscreen" : "Fullscreen";
    });
    this.#refs.playbackBtn.addEventListener("click", () => {
      this.#callbacks.onPlayback();
      this.#refs.playbackBtn.blur();
    });
  }
};

// client/ui/cheat-sheet.ts
var CheatSheetPanel = class {
  #panel;
  #container;
  #toggleBtn;
  #closeBtn;
  #dragHandle;
  #getInsets;
  #open = false;
  #hasCustomPos = false;
  #dragging = false;
  #pointerId = null;
  #dragOffsetX = 0;
  #dragOffsetY = 0;
  constructor(panel, container, toggleBtn, closeBtn, dragHandle, getInsets = () => ({
    top: 0,
    bottom: 0
  })) {
    this.#panel = panel;
    this.#container = container;
    this.#toggleBtn = toggleBtn;
    this.#closeBtn = closeBtn;
    this.#dragHandle = dragHandle;
    this.#getInsets = getInsets;
    this.#bindEvents();
    this.#syncUi();
  }
  get isOpen() {
    return this.#open;
  }
  toggle() {
    this.setOpen(!this.#open);
    return this.#open;
  }
  setOpen(open) {
    if (this.#open === open) return;
    this.#open = open;
    this.#syncUi();
    if (open) {
      this.clampIntoBounds();
    }
  }
  /** Re-clamp a dragged panel inside the safe area between floating bars. */
  clampIntoBounds() {
    if (!this.#open || !this.#hasCustomPos) return;
    const containerRect = this.#container.getBoundingClientRect();
    const panelRect = this.#panel.getBoundingClientRect();
    const insets = this.#getInsets();
    const minLeft = 8;
    const maxLeft = Math.max(minLeft, containerRect.width - panelRect.width - 8);
    const minTop = insets.top + 8;
    const maxTop = Math.max(minTop, containerRect.height - insets.bottom - panelRect.height - 8);
    const curLeft = panelRect.left - containerRect.left;
    const curTop = panelRect.top - containerRect.top;
    this.#panel.style.left = `${Math.round(Math.max(minLeft, Math.min(maxLeft, curLeft)))}px`;
    this.#panel.style.top = `${Math.round(Math.max(minTop, Math.min(maxTop, curTop)))}px`;
    this.#panel.style.right = "auto";
  }
  #syncUi() {
    this.#panel.hidden = !this.#open;
    this.#toggleBtn.setAttribute("aria-pressed", String(this.#open));
    this.#toggleBtn.classList.toggle("is-active", this.#open);
  }
  #bindEvents() {
    this.#toggleBtn.addEventListener("click", () => {
      this.toggle();
    });
    this.#closeBtn.addEventListener("click", () => {
      this.setOpen(false);
    });
    const stopPropagation = (ev) => {
      ev.stopPropagation();
    };
    this.#panel.addEventListener("pointerdown", stopPropagation);
    this.#panel.addEventListener("wheel", stopPropagation);
    this.#panel.addEventListener("dblclick", stopPropagation);
    this.#dragHandle.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0) return;
      if (ev.target instanceof HTMLElement && ev.target.closest("button") !== null) {
        return;
      }
      ev.preventDefault();
      ev.stopPropagation();
      const panelRect = this.#panel.getBoundingClientRect();
      this.#dragging = true;
      this.#pointerId = ev.pointerId;
      this.#dragOffsetX = ev.clientX - panelRect.left;
      this.#dragOffsetY = ev.clientY - panelRect.top;
      this.#dragHandle.setPointerCapture(ev.pointerId);
      this.#panel.classList.add("is-dragging");
    });
    this.#dragHandle.addEventListener("pointermove", (ev) => {
      if (!this.#dragging || ev.pointerId !== this.#pointerId) return;
      const containerRect = this.#container.getBoundingClientRect();
      const panelWidth = this.#panel.offsetWidth;
      const panelHeight = this.#panel.offsetHeight;
      const insets = this.#getInsets();
      const rawLeft = ev.clientX - containerRect.left - this.#dragOffsetX;
      const rawTop = ev.clientY - containerRect.top - this.#dragOffsetY;
      const maxLeft = Math.max(8, containerRect.width - panelWidth - 8);
      const minTop = insets.top + 8;
      const maxTop = Math.max(minTop, containerRect.height - insets.bottom - panelHeight - 8);
      const clampedLeft = Math.max(8, Math.min(maxLeft, rawLeft));
      const clampedTop = Math.max(minTop, Math.min(maxTop, rawTop));
      this.#hasCustomPos = true;
      this.#panel.style.left = `${Math.round(clampedLeft)}px`;
      this.#panel.style.top = `${Math.round(clampedTop)}px`;
      this.#panel.style.right = "auto";
    });
    const endDrag = (ev) => {
      if (!this.#dragging || ev.pointerId !== this.#pointerId) return;
      this.#dragging = false;
      this.#pointerId = null;
      this.#panel.classList.remove("is-dragging");
      try {
        this.#dragHandle.releasePointerCapture(ev.pointerId);
      } catch {
      }
    };
    this.#dragHandle.addEventListener("pointerup", endDrag);
    this.#dragHandle.addEventListener("pointercancel", endDrag);
  }
};

// client/ui/fps-meter.ts
var FpsCounter = class {
  #windowMs;
  #windowStartMs = null;
  #frames = 0;
  #redraws = 0;
  constructor(windowMs = 500) {
    this.#windowMs = Math.max(100, windowMs);
  }
  /** Record a display frame timestamp; returns a fresh sample once `windowMs` elapses. */
  recordFrame(nowMs) {
    if (this.#windowStartMs === null) {
      this.#windowStartMs = nowMs;
      this.#frames = 0;
      this.#redraws = 0;
      return null;
    }
    if (nowMs < this.#windowStartMs) {
      this.#windowStartMs = nowMs;
      this.#frames = 0;
      this.#redraws = 0;
      return null;
    }
    this.#frames += 1;
    const elapsedMs = nowMs - this.#windowStartMs;
    if (elapsedMs < this.#windowMs) {
      return null;
    }
    const fps = Math.round(this.#frames * 1e3 / elapsedMs);
    const redrawsPerSec = Math.round(this.#redraws * 1e3 / elapsedMs);
    this.#windowStartMs = nowMs;
    this.#frames = 0;
    this.#redraws = 0;
    return {
      fps,
      redrawsPerSec
    };
  }
  /** Record an event-driven radar canvas redraw within the active sampling window. */
  recordRedraw() {
    this.#redraws += 1;
  }
  /** Reset counters (e.g. when returning from a hidden background tab). */
  reset() {
    this.#windowStartMs = null;
    this.#frames = 0;
    this.#redraws = 0;
  }
};
var FpsMeter = class {
  #badgeEl;
  #textEl;
  #counter;
  #rafId = null;
  #running = false;
  #onVisibilityChange;
  constructor(badgeEl, textEl, windowMs = 500) {
    this.#badgeEl = badgeEl;
    this.#textEl = textEl;
    this.#counter = new FpsCounter(windowMs);
    this.#onVisibilityChange = () => {
      if (document.hidden) {
        this.#stopLoop();
        this.#counter.reset();
      } else if (this.#running) {
        this.#counter.reset();
        this.#startLoop();
      }
    };
  }
  start() {
    if (this.#running) return;
    this.#running = true;
    document.addEventListener("visibilitychange", this.#onVisibilityChange);
    if (!document.hidden) {
      this.#startLoop();
    }
  }
  notifyRadarRedraw() {
    this.#counter.recordRedraw();
  }
  dispose() {
    if (!this.#running) return;
    this.#running = false;
    document.removeEventListener("visibilitychange", this.#onVisibilityChange);
    this.#stopLoop();
    this.#counter.reset();
  }
  #startLoop() {
    if (this.#rafId !== null) return;
    const tick = (nowMs) => {
      this.#rafId = null;
      if (!this.#running || document.hidden) return;
      const sample = this.#counter.recordFrame(nowMs);
      if (sample) {
        this.#renderSample(sample);
      }
      this.#rafId = globalThis.requestAnimationFrame(tick);
    };
    this.#rafId = globalThis.requestAnimationFrame(tick);
  }
  #stopLoop() {
    if (this.#rafId !== null) {
      globalThis.cancelAnimationFrame(this.#rafId);
      this.#rafId = null;
    }
  }
  #renderSample(sample) {
    this.#textEl.textContent = `${sample.fps} FPS`;
    this.#badgeEl.title = `Display frame rate: ${sample.fps} FPS \xB7 Radar redraws: ${sample.redrawsPerSec}/s`;
    this.#badgeEl.classList.toggle("is-warn", sample.fps >= 25 && sample.fps < 45);
    this.#badgeEl.classList.toggle("is-low", sample.fps < 25);
  }
};

// client/ui/layer-panel.ts
var LayerPanel = class {
  #panel;
  #container;
  #toggleBtn;
  #countBadge;
  #closeBtn;
  #allBtn;
  #defaultsBtn;
  #dragHandle;
  #listContainer;
  #footerStatus;
  #onToggle;
  #onBulkChange;
  #getInsets;
  #layers = [];
  #buttons = /* @__PURE__ */ new Map();
  #visibleLayers = /* @__PURE__ */ new Set();
  #open = false;
  #hasCustomPos = false;
  #dragging = false;
  #pointerId = null;
  #dragOffsetX = 0;
  #dragOffsetY = 0;
  constructor(options) {
    this.#panel = options.panel;
    this.#container = options.container;
    this.#toggleBtn = options.toggleBtn;
    this.#countBadge = options.countBadge;
    this.#closeBtn = options.closeBtn;
    this.#allBtn = options.allBtn;
    this.#defaultsBtn = options.defaultsBtn;
    this.#dragHandle = options.dragHandle;
    this.#listContainer = options.listContainer;
    this.#footerStatus = options.footerStatus;
    this.#onToggle = options.onToggle;
    this.#onBulkChange = options.onBulkChange;
    this.#getInsets = options.getInsets ?? (() => ({
      top: 0,
      bottom: 0
    }));
    this.#bindEvents();
    this.#renderEmpty();
    this.#syncUi();
  }
  get isOpen() {
    return this.#open;
  }
  toggle() {
    this.setOpen(!this.#open);
    return this.#open;
  }
  setOpen(open) {
    if (this.#open === open) return;
    this.#open = open;
    this.#syncUi();
    if (open) {
      this.clampIntoBounds();
    }
  }
  /** Re-clamp a dragged panel inside the safe area between floating bars. */
  clampIntoBounds() {
    if (!this.#open || !this.#hasCustomPos) return;
    const containerRect = this.#container.getBoundingClientRect();
    const panelRect = this.#panel.getBoundingClientRect();
    const insets = this.#getInsets();
    const minLeft = 8;
    const maxLeft = Math.max(minLeft, containerRect.width - panelRect.width - 8);
    const minTop = insets.top + 8;
    const maxTop = Math.max(minTop, containerRect.height - insets.bottom - panelRect.height - 8);
    const curLeft = panelRect.left - containerRect.left;
    const curTop = panelRect.top - containerRect.top;
    this.#panel.style.left = `${Math.round(Math.max(minLeft, Math.min(maxLeft, curLeft)))}px`;
    this.#panel.style.top = `${Math.round(Math.max(minTop, Math.min(maxTop, curTop)))}px`;
    this.#panel.style.right = "auto";
    this.#panel.style.bottom = "auto";
  }
  setLayers(layers, visibleLayers) {
    this.#layers = layers;
    this.#visibleLayers = new Set(visibleLayers);
    this.#buttons.clear();
    this.#listContainer.replaceChildren();
    if (layers.length === 0) {
      this.#renderEmpty();
      return;
    }
    for (const layer of layers) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "layer-item";
      btn.dataset.layerId = layer.id;
      btn.title = `${layer.name} (${layer.id}) \u2014 ${layer.elements.length} ${layer.elements.length === 1 ? "element" : "elements"}`;
      const check = document.createElement("span");
      check.className = "layer-item__check";
      check.setAttribute("aria-hidden", "true");
      const name = document.createElement("span");
      name.className = "layer-item__name";
      name.textContent = layer.name;
      const meta = document.createElement("span");
      meta.className = "layer-item__meta";
      meta.textContent = String(layer.elements.length);
      btn.append(check, name, meta);
      const isActive = this.#visibleLayers.has(layer.id);
      this.#applyItemState(btn, isActive);
      btn.addEventListener("click", () => {
        const nextVisible = !this.#visibleLayers.has(layer.id);
        if (nextVisible) {
          this.#visibleLayers.add(layer.id);
        } else {
          this.#visibleLayers.delete(layer.id);
        }
        this.#applyItemState(btn, nextVisible);
        this.#syncCounts();
        btn.blur();
        this.#onToggle(layer.id, nextVisible);
      });
      this.#buttons.set(layer.id, btn);
      this.#listContainer.appendChild(btn);
    }
    this.#syncCounts();
    if (this.#open) {
      this.clampIntoBounds();
    }
  }
  updateVisible(visibleLayers) {
    this.#visibleLayers = new Set(visibleLayers);
    for (const [layerId, btn] of this.#buttons) {
      this.#applyItemState(btn, this.#visibleLayers.has(layerId));
    }
    this.#syncCounts();
  }
  clear() {
    this.#layers = [];
    this.#buttons.clear();
    this.#visibleLayers.clear();
    this.#renderEmpty();
  }
  #renderEmpty() {
    this.#listContainer.replaceChildren();
    const empty = document.createElement("div");
    empty.className = "layers-empty";
    empty.textContent = "Connect to load sector map layers.";
    this.#listContainer.appendChild(empty);
    this.#syncCounts();
  }
  #applyItemState(btn, active) {
    btn.setAttribute("aria-pressed", active ? "true" : "false");
    btn.classList.toggle("is-active", active);
  }
  #syncCounts() {
    const total = this.#layers.length;
    const active = this.#layers.filter((l) => this.#visibleLayers.has(l.id)).length;
    const hasLayers = total > 0;
    this.#allBtn.disabled = !hasLayers || active === total;
    this.#defaultsBtn.disabled = !hasLayers;
    if (!hasLayers) {
      this.#countBadge.hidden = true;
      this.#countBadge.textContent = "";
      this.#footerStatus.textContent = "No map loaded";
    } else {
      this.#countBadge.hidden = false;
      this.#countBadge.textContent = `${active}/${total}`;
      this.#footerStatus.textContent = `${active} of ${total} active \xB7 Press D for map labels`;
    }
  }
  #syncUi() {
    this.#panel.hidden = !this.#open;
    this.#toggleBtn.setAttribute("aria-pressed", String(this.#open));
    this.#toggleBtn.classList.toggle("is-active", this.#open);
  }
  #bindEvents() {
    this.#toggleBtn.addEventListener("click", () => {
      this.toggle();
      this.#toggleBtn.blur();
    });
    this.#closeBtn.addEventListener("click", () => {
      this.setOpen(false);
      this.#closeBtn.blur();
    });
    this.#allBtn.addEventListener("click", () => {
      if (this.#layers.length === 0) return;
      const next = new Set(this.#layers.map((l) => l.id));
      this.updateVisible(next);
      this.#allBtn.blur();
      this.#onBulkChange(next);
    });
    this.#defaultsBtn.addEventListener("click", () => {
      if (this.#layers.length === 0) return;
      const next = new Set(this.#layers.filter((l) => l.defaultVisible).map((l) => l.id));
      this.updateVisible(next);
      this.#defaultsBtn.blur();
      this.#onBulkChange(next);
    });
    const stopPropagation = (ev) => {
      ev.stopPropagation();
    };
    this.#panel.addEventListener("pointerdown", stopPropagation);
    this.#panel.addEventListener("wheel", stopPropagation);
    this.#panel.addEventListener("dblclick", stopPropagation);
    this.#dragHandle.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0) return;
      if (ev.target instanceof HTMLElement && ev.target.closest("button") !== null) {
        return;
      }
      ev.preventDefault();
      ev.stopPropagation();
      const panelRect = this.#panel.getBoundingClientRect();
      this.#dragging = true;
      this.#pointerId = ev.pointerId;
      this.#dragOffsetX = ev.clientX - panelRect.left;
      this.#dragOffsetY = ev.clientY - panelRect.top;
      this.#dragHandle.setPointerCapture(ev.pointerId);
      this.#panel.classList.add("is-dragging");
    });
    this.#dragHandle.addEventListener("pointermove", (ev) => {
      if (!this.#dragging || ev.pointerId !== this.#pointerId) return;
      const containerRect = this.#container.getBoundingClientRect();
      const panelWidth = this.#panel.offsetWidth;
      const panelHeight = this.#panel.offsetHeight;
      const insets = this.#getInsets();
      const rawLeft = ev.clientX - containerRect.left - this.#dragOffsetX;
      const rawTop = ev.clientY - containerRect.top - this.#dragOffsetY;
      const maxLeft = Math.max(8, containerRect.width - panelWidth - 8);
      const minTop = insets.top + 8;
      const maxTop = Math.max(minTop, containerRect.height - insets.bottom - panelHeight - 8);
      const clampedLeft = Math.max(8, Math.min(maxLeft, rawLeft));
      const clampedTop = Math.max(minTop, Math.min(maxTop, rawTop));
      this.#hasCustomPos = true;
      this.#panel.style.left = `${Math.round(clampedLeft)}px`;
      this.#panel.style.top = `${Math.round(clampedTop)}px`;
      this.#panel.style.right = "auto";
      this.#panel.style.bottom = "auto";
    });
    const endDrag = (ev) => {
      if (!this.#dragging || ev.pointerId !== this.#pointerId) return;
      this.#dragging = false;
      this.#pointerId = null;
      this.#panel.classList.remove("is-dragging");
      try {
        this.#dragHandle.releasePointerCapture(ev.pointerId);
      } catch {
      }
    };
    this.#dragHandle.addEventListener("pointerup", endDrag);
    this.#dragHandle.addEventListener("pointercancel", endDrag);
  }
};

// client/ui/level-bands.ts
var LEVEL_BAND_MIN_FL = 0;
var LEVEL_BAND_MAX_FL = 600;
var LEVEL_BAND_STEP_FL = 5;
function snapFl(fl) {
  const clamped = clamp(fl, LEVEL_BAND_MIN_FL, LEVEL_BAND_MAX_FL);
  return Math.round(clamped / LEVEL_BAND_STEP_FL) * LEVEL_BAND_STEP_FL;
}
function formatFl(fl) {
  return `FL${String(Math.round(fl)).padStart(3, "0")}`;
}
var LevelBandSlider = class {
  #trackEl;
  #readoutEl;
  #onChange;
  #railEl;
  #activeFillEl;
  #lowThumbEl;
  #highThumbEl;
  #band;
  constructor(trackEl, readoutEl, initialBand, onChange) {
    this.#trackEl = trackEl;
    this.#readoutEl = readoutEl;
    this.#onChange = onChange;
    this.#band = {
      lowFL: snapFl(initialBand.lowFL),
      highFL: Math.max(snapFl(initialBand.lowFL), snapFl(initialBand.highFL))
    };
    this.#trackEl.replaceChildren();
    this.#railEl = document.createElement("div");
    this.#railEl.className = "lb-rail";
    this.#activeFillEl = document.createElement("div");
    this.#activeFillEl.className = "lb-fill";
    this.#railEl.appendChild(this.#activeFillEl);
    for (let fl = 0; fl <= 600; fl += 100) {
      const tick = document.createElement("span");
      tick.className = "lb-tick";
      tick.style.left = `${fl / LEVEL_BAND_MAX_FL * 100}%`;
      this.#railEl.appendChild(tick);
    }
    this.#lowThumbEl = this.#createThumb("low", "Lower flight level bound");
    this.#highThumbEl = this.#createThumb("high", "Upper flight level bound");
    this.#trackEl.append(this.#railEl, this.#lowThumbEl, this.#highThumbEl);
    this.#bindRailClick();
    this.#render();
  }
  getBand() {
    return this.#band;
  }
  setBand(band, emit = false) {
    const low = snapFl(band.lowFL);
    const high = Math.max(low, snapFl(band.highFL));
    if (low === this.#band.lowFL && high === this.#band.highFL) return;
    this.#band = {
      lowFL: low,
      highFL: high
    };
    this.#render();
    if (emit) {
      this.#onChange(this.#band);
    }
  }
  #createThumb(which, ariaLabel) {
    const thumb = document.createElement("button");
    thumb.type = "button";
    thumb.className = `lb-thumb lb-thumb--${which}`;
    thumb.setAttribute("role", "slider");
    thumb.setAttribute("aria-label", ariaLabel);
    thumb.setAttribute("aria-valuemin", String(LEVEL_BAND_MIN_FL));
    thumb.setAttribute("aria-valuemax", String(LEVEL_BAND_MAX_FL));
    let draggingPointerId = null;
    thumb.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0) return;
      ev.stopPropagation();
      draggingPointerId = ev.pointerId;
      thumb.setPointerCapture(ev.pointerId);
      thumb.classList.add("is-dragging");
    });
    thumb.addEventListener("pointermove", (ev) => {
      if (draggingPointerId !== ev.pointerId) return;
      const fl = this.#clientXToFl(ev.clientX);
      this.#updateThumb(which, fl);
    });
    const endDrag = (ev) => {
      if (draggingPointerId !== ev.pointerId) return;
      draggingPointerId = null;
      if (thumb.hasPointerCapture(ev.pointerId)) {
        thumb.releasePointerCapture(ev.pointerId);
      }
      thumb.classList.remove("is-dragging");
    };
    thumb.addEventListener("pointerup", endDrag);
    thumb.addEventListener("pointercancel", endDrag);
    thumb.addEventListener("keydown", (ev) => {
      let delta = 0;
      if (ev.key === "ArrowLeft" || ev.key === "ArrowDown") {
        delta = -LEVEL_BAND_STEP_FL;
      } else if (ev.key === "ArrowRight" || ev.key === "ArrowUp") {
        delta = LEVEL_BAND_STEP_FL;
      } else {
        return;
      }
      ev.preventDefault();
      ev.stopPropagation();
      const current = which === "low" ? this.#band.lowFL : this.#band.highFL;
      this.#updateThumb(which, current + delta);
    });
    return thumb;
  }
  #bindRailClick() {
    this.#trackEl.addEventListener("pointerdown", (ev) => {
      if (ev.target === this.#lowThumbEl || ev.target === this.#highThumbEl) {
        return;
      }
      const fl = this.#clientXToFl(ev.clientX);
      const distLow = Math.abs(fl - this.#band.lowFL);
      const distHigh = Math.abs(fl - this.#band.highFL);
      this.#updateThumb(distLow <= distHigh ? "low" : "high", fl);
    });
  }
  #clientXToFl(clientX) {
    const rect = this.#railEl.getBoundingClientRect();
    if (rect.width <= 0) return this.#band.lowFL;
    const ratio = clamp((clientX - rect.left) / rect.width, 0, 1);
    return snapFl(ratio * LEVEL_BAND_MAX_FL);
  }
  #updateThumb(which, targetFl) {
    const snapped = snapFl(targetFl);
    let nextLow = this.#band.lowFL;
    let nextHigh = this.#band.highFL;
    if (which === "low") {
      nextLow = Math.min(snapped, nextHigh);
    } else {
      nextHigh = Math.max(snapped, nextLow);
    }
    if (nextLow === this.#band.lowFL && nextHigh === this.#band.highFL) return;
    this.#band = {
      lowFL: nextLow,
      highFL: nextHigh
    };
    this.#render();
    this.#onChange(this.#band);
  }
  #render() {
    const lowPct = this.#band.lowFL / LEVEL_BAND_MAX_FL * 100;
    const highPct = this.#band.highFL / LEVEL_BAND_MAX_FL * 100;
    this.#activeFillEl.style.left = `${lowPct}%`;
    this.#activeFillEl.style.width = `${Math.max(0, highPct - lowPct)}%`;
    this.#lowThumbEl.style.left = `${lowPct}%`;
    this.#lowThumbEl.setAttribute("aria-valuenow", String(this.#band.lowFL));
    this.#lowThumbEl.title = `Low: ${formatFl(this.#band.lowFL)}`;
    this.#highThumbEl.style.left = `${highPct}%`;
    this.#highThumbEl.setAttribute("aria-valuenow", String(this.#band.highFL));
    this.#highThumbEl.title = `High: ${formatFl(this.#band.highFL)}`;
    this.#readoutEl.textContent = `${formatFl(this.#band.lowFL)} \u2013 ${formatFl(this.#band.highFL)}`;
  }
};

// client/ui/message-line.ts
var MessageLine = class {
  #opts;
  #clearTimer;
  constructor(options) {
    this.#opts = options;
    this.#bindForm();
  }
  show(text, severity = "info", sticky = false) {
    if (this.#clearTimer !== void 0) {
      globalThis.clearTimeout(this.#clearTimer);
      this.#clearTimer = void 0;
    }
    const el = this.#opts.messageEl;
    el.textContent = text;
    el.className = `message-line message-line--${severity}`;
    if (!sticky && text.length > 0 && this.#opts.timeoutMs > 0) {
      this.#clearTimer = globalThis.setTimeout(() => {
        el.textContent = "";
        el.className = "message-line";
        this.#clearTimer = void 0;
      }, this.#opts.timeoutMs);
    }
  }
  clear() {
    if (this.#clearTimer !== void 0) {
      globalThis.clearTimeout(this.#clearTimer);
      this.#clearTimer = void 0;
    }
    this.#opts.messageEl.textContent = "";
    this.#opts.messageEl.className = "message-line";
  }
  setCommandEnabled(enabled) {
    this.#opts.inputEl.disabled = !enabled;
    this.#opts.submitBtn.disabled = !enabled;
    if (!enabled) {
      this.#opts.inputEl.blur();
    }
  }
  #bindForm() {
    this.#opts.formEl.addEventListener("submit", (ev) => {
      ev.preventDefault();
      const raw = this.#opts.inputEl.value.trim();
      if (!raw) {
        this.#opts.inputEl.blur();
        return;
      }
      this.#opts.inputEl.value = "";
      this.#opts.inputEl.blur();
      this.#opts.onSubmitCommand(raw);
    });
    this.#opts.inputEl.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        this.#opts.inputEl.blur();
      }
    });
  }
};

// client/ui/radio-chat.ts
var CALLSIGN_COLOR_SLOTS = 6;
function callsignColorSlot(callsign) {
  let hash = 0;
  for (let i = 0; i < callsign.length; i++) {
    hash = hash * 31 + callsign.charCodeAt(i) >>> 0;
  }
  return hash % CALLSIGN_COLOR_SLOTS;
}
var RadioChatStore = class {
  #nextId = 1;
  #entries = [];
  #pendingControllerIds = [];
  #untaggedControllerIds = [];
  #callsignOrder = [];
  #filterCallsign = null;
  get entries() {
    return this.#entries;
  }
  get filterCallsign() {
    return this.#filterCallsign;
  }
  setFilterCallsign(callsign) {
    if (callsign === null) {
      this.#filterCallsign = null;
      return;
    }
    const upper = callsign.trim().toUpperCase();
    this.#filterCallsign = this.#callsignOrder.includes(upper) ? upper : null;
  }
  getCallsigns() {
    return this.#callsignOrder;
  }
  getVisibleEntries(filterCallsign = this.#filterCallsign) {
    if (!filterCallsign) {
      return this.#entries;
    }
    const target = filterCallsign.toUpperCase();
    return this.#entries.filter((entry) => {
      if (entry.kind === "system") return true;
      if (entry.kind === "controller") {
        return entry.pending || entry.callsign === target;
      }
      return entry.callsign === target;
    });
  }
  addControllerMessage(text, simTimeSec, callsign = null) {
    const normalizedCs = callsign ? callsign.trim().toUpperCase() : null;
    if (normalizedCs) {
      this.#registerCallsign(normalizedCs);
    }
    const entry = {
      id: this.#nextId++,
      kind: "controller",
      text: text.trim(),
      pending: false,
      callsign: normalizedCs,
      simTimeSec
    };
    this.#entries.push(entry);
    if (!normalizedCs) {
      this.#untaggedControllerIds.push(entry.id);
    }
    return entry;
  }
  addPendingControllerMessage(simTimeSec) {
    const entry = {
      id: this.#nextId++,
      kind: "controller",
      text: "Transcribing\u2026",
      pending: true,
      callsign: null,
      simTimeSec
    };
    this.#entries.push(entry);
    this.#pendingControllerIds.push(entry.id);
    return entry;
  }
  /**
   * Record a delivered `voice:readback` from the server.
   * - For non-`CHECK-IN` replies: resolves any oldest pending AI Audio bubble
   *   in-place with the verbatim `transcript` + `callsign`, or back-fills
   *   `callsign` onto the oldest untagged text/Browser-STT controller bubble.
   * - Always appends the left-aligned aircraft bubble.
   */
  recordVoiceReadback(payload, simTimeSec) {
    const normalizedCs = payload.callsign ? payload.callsign.trim().toUpperCase() : null;
    if (normalizedCs) {
      this.#registerCallsign(normalizedCs);
    }
    const isCheckin = payload.commandSummary === "CHECK-IN";
    if (!isCheckin) {
      if (this.#pendingControllerIds.length > 0) {
        const pendingId = this.#pendingControllerIds.shift();
        const pendingEntry = this.#entries.find((e) => e.kind === "controller" && e.id === pendingId);
        if (pendingEntry) {
          pendingEntry.text = payload.transcript?.trim() || "(unintelligible audio)";
          pendingEntry.pending = false;
          pendingEntry.callsign = normalizedCs;
        }
      } else if (this.#untaggedControllerIds.length > 0) {
        const untaggedId = this.#untaggedControllerIds.shift();
        const ctrlEntry = this.#entries.find((e) => e.kind === "controller" && e.id === untaggedId);
        if (ctrlEntry && normalizedCs) {
          ctrlEntry.callsign = normalizedCs;
        }
      }
    }
    const aircraftEntry = {
      id: this.#nextId++,
      kind: "aircraft",
      callsign: normalizedCs,
      text: payload.pilotText,
      accepted: payload.accepted,
      ...payload.commandSummary !== void 0 ? {
        commandSummary: payload.commandSummary
      } : {},
      simTimeSec
    };
    this.#entries.push(aircraftEntry);
    return aircraftEntry;
  }
  addSystemEvent(text, simTimeSec) {
    const entry = {
      id: this.#nextId++,
      kind: "system",
      text,
      simTimeSec
    };
    this.#entries.push(entry);
    return entry;
  }
  /** Remove unresolved `"Transcribing…"` bubbles (e.g. on terminate/disconnect). */
  cancelPending() {
    if (this.#pendingControllerIds.length === 0) return false;
    const pendingSet = new Set(this.#pendingControllerIds);
    this.#pendingControllerIds.length = 0;
    for (let i = this.#entries.length - 1; i >= 0; i--) {
      if (pendingSet.has(this.#entries[i].id)) {
        this.#entries.splice(i, 1);
      }
    }
    return true;
  }
  clear() {
    this.#entries.length = 0;
    this.#pendingControllerIds.length = 0;
    this.#untaggedControllerIds.length = 0;
    this.#callsignOrder.length = 0;
    this.#filterCallsign = null;
  }
  #registerCallsign(callsign) {
    if (!this.#callsignOrder.includes(callsign)) {
      this.#callsignOrder.push(callsign);
    }
  }
};
var RadioChatPanel = class {
  #opts;
  #store = new RadioChatStore();
  #open;
  #hasCustomPos = false;
  #unreadCount = 0;
  #dragging = false;
  #pointerId = null;
  #dragOffsetX = 0;
  #dragOffsetY = 0;
  constructor(options) {
    this.#opts = options;
    this.#open = options.initialOpen ?? false;
    this.#bindEvents();
    this.#syncOpenUi();
    this.#render();
  }
  get isOpen() {
    return this.#open;
  }
  get store() {
    return this.#store;
  }
  toggle() {
    this.setOpen(!this.#open);
    return this.#open;
  }
  setOpen(open) {
    if (this.#open === open) return;
    this.#open = open;
    if (open) {
      this.#unreadCount = 0;
    }
    this.#syncOpenUi();
    if (open) {
      this.clampIntoBounds();
      this.#scrollToBottom();
    }
    this.#opts.onOpenChange?.(open);
  }
  /** Re-clamp a dragged panel inside the safe area between floating bars. */
  clampIntoBounds() {
    if (!this.#open || !this.#hasCustomPos) return;
    const containerRect = this.#opts.container.getBoundingClientRect();
    const panelRect = this.#opts.panel.getBoundingClientRect();
    const insets = this.#opts.getInsets?.() ?? {
      top: 0,
      bottom: 0
    };
    const minLeft = 8;
    const maxLeft = Math.max(minLeft, containerRect.width - panelRect.width - 8);
    const minTop = insets.top + 8;
    const maxTop = Math.max(minTop, containerRect.height - insets.bottom - panelRect.height - 8);
    const curLeft = panelRect.left - containerRect.left;
    const curTop = panelRect.top - containerRect.top;
    this.#opts.panel.style.left = `${Math.round(Math.max(minLeft, Math.min(maxLeft, curLeft)))}px`;
    this.#opts.panel.style.top = `${Math.round(Math.max(minTop, Math.min(maxTop, curTop)))}px`;
    this.#opts.panel.style.right = "auto";
  }
  addControllerMessage(text, simTimeSec, callsign = null) {
    this.#store.addControllerMessage(text, simTimeSec, callsign);
    this.#renderAndScroll();
  }
  addPendingControllerMessage(simTimeSec) {
    this.#store.addPendingControllerMessage(simTimeSec);
    this.#renderAndScroll();
  }
  recordVoiceReadback(payload, simTimeSec) {
    this.#store.recordVoiceReadback(payload, simTimeSec);
    if (!this.#open) {
      this.#unreadCount += 1;
      this.#syncUnreadBadge();
    }
    this.#renderAndScroll();
  }
  addSystemEvent(text, simTimeSec) {
    this.#store.addSystemEvent(text, simTimeSec);
    this.#renderAndScroll();
  }
  cancelPending() {
    if (this.#store.cancelPending()) {
      this.#render();
    }
  }
  clear() {
    this.#store.clear();
    this.#unreadCount = 0;
    this.#syncUnreadBadge();
    this.#render();
  }
  #syncOpenUi() {
    this.#opts.panel.hidden = !this.#open;
    this.#opts.toggleBtn.setAttribute("aria-pressed", String(this.#open));
    this.#opts.toggleBtn.classList.toggle("is-active", this.#open);
    this.#syncUnreadBadge();
  }
  #syncUnreadBadge() {
    if (!this.#open && this.#unreadCount > 0) {
      this.#opts.unreadBadge.textContent = this.#unreadCount > 99 ? "99+" : String(this.#unreadCount);
      this.#opts.unreadBadge.hidden = false;
    } else {
      this.#opts.unreadBadge.textContent = "";
      this.#opts.unreadBadge.hidden = true;
    }
  }
  #renderAndScroll() {
    const list = this.#opts.messageList;
    const isNearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    this.#render();
    if (isNearBottom) {
      this.#scrollToBottom();
    }
  }
  #scrollToBottom() {
    const list = this.#opts.messageList;
    list.scrollTop = list.scrollHeight;
  }
  #render() {
    this.#renderFilterChips();
    this.#renderMessages();
  }
  #renderFilterChips() {
    const bar = this.#opts.filterBar;
    const callsigns = this.#store.getCallsigns();
    const active = this.#store.filterCallsign;
    bar.textContent = "";
    const makeChip = (label, value) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "rchat-chip";
      const isSelected = active === value;
      btn.classList.toggle("is-active", isSelected);
      btn.setAttribute("aria-pressed", String(isSelected));
      if (value !== null) {
        btn.dataset.colorSlot = String(callsignColorSlot(value));
      }
      btn.textContent = label;
      btn.addEventListener("click", () => {
        this.#store.setFilterCallsign(value);
        this.#render();
        this.#scrollToBottom();
        btn.blur();
      });
      return btn;
    };
    bar.appendChild(makeChip("All", null));
    for (const cs of callsigns) {
      bar.appendChild(makeChip(cs, cs));
    }
  }
  #renderMessages() {
    const list = this.#opts.messageList;
    const visible = this.#store.getVisibleEntries();
    list.textContent = "";
    if (visible.length === 0) {
      const empty = document.createElement("div");
      empty.className = "rchat-empty";
      empty.textContent = this.#store.filterCallsign ? `No transmissions for ${this.#store.filterCallsign} yet.` : "No radio transmissions yet. Hold Space (PTT) or wait for aircraft check-ins.";
      list.appendChild(empty);
      return;
    }
    for (const entry of visible) {
      if (entry.kind === "system") {
        const divider = document.createElement("div");
        divider.className = "rchat-system";
        const pill = document.createElement("span");
        pill.className = "rchat-system-pill";
        pill.textContent = `${entry.text} \xB7 ${formatSimClock(entry.simTimeSec)}`;
        divider.appendChild(pill);
        list.appendChild(divider);
        continue;
      }
      if (entry.kind === "controller") {
        const row2 = document.createElement("div");
        row2.className = "rchat-row rchat-row--controller";
        const bubble2 = document.createElement("div");
        bubble2.className = entry.pending ? "rchat-bubble rchat-bubble--controller is-pending" : "rchat-bubble rchat-bubble--controller";
        const meta2 = document.createElement("div");
        meta2.className = "rchat-meta";
        const sender2 = document.createElement("span");
        sender2.className = "rchat-sender rchat-sender--atc";
        sender2.textContent = entry.callsign ? `ATC \u2192 ${entry.callsign}` : "ATC";
        const time2 = document.createElement("span");
        time2.className = "rchat-time";
        time2.textContent = formatSimClock(entry.simTimeSec);
        meta2.append(sender2, time2);
        const body2 = document.createElement("div");
        body2.className = "rchat-text";
        body2.textContent = entry.text;
        bubble2.append(meta2, body2);
        row2.appendChild(bubble2);
        list.appendChild(row2);
        continue;
      }
      const row = document.createElement("div");
      row.className = "rchat-row rchat-row--aircraft";
      const bubble = document.createElement("div");
      bubble.className = entry.accepted ? "rchat-bubble rchat-bubble--aircraft" : "rchat-bubble rchat-bubble--aircraft is-rejected";
      const meta = document.createElement("div");
      meta.className = "rchat-meta";
      const sender = document.createElement("span");
      sender.className = "rchat-sender";
      if (entry.callsign) {
        sender.textContent = entry.callsign;
        sender.dataset.colorSlot = String(callsignColorSlot(entry.callsign));
      } else {
        sender.textContent = "Station";
      }
      meta.appendChild(sender);
      if (entry.commandSummary || !entry.accepted) {
        const tag = document.createElement("span");
        const isCheckin = entry.commandSummary === "CHECK-IN";
        tag.className = !entry.accepted ? "rchat-tag rchat-tag--warn" : isCheckin ? "rchat-tag rchat-tag--checkin" : "rchat-tag rchat-tag--ok";
        tag.textContent = entry.commandSummary ?? "SAY AGAIN";
        meta.appendChild(tag);
      }
      const time = document.createElement("span");
      time.className = "rchat-time";
      time.textContent = formatSimClock(entry.simTimeSec);
      meta.appendChild(time);
      const body = document.createElement("div");
      body.className = "rchat-text";
      body.textContent = entry.text;
      bubble.append(meta, body);
      row.appendChild(bubble);
      list.appendChild(row);
    }
  }
  #bindEvents() {
    this.#opts.toggleBtn.addEventListener("click", () => {
      this.toggle();
      this.#opts.toggleBtn.blur();
    });
    this.#opts.closeBtn.addEventListener("click", () => {
      this.setOpen(false);
    });
    this.#opts.clearBtn.addEventListener("click", () => {
      this.clear();
      this.#opts.clearBtn.blur();
    });
    const stopPropagation = (ev) => {
      ev.stopPropagation();
    };
    this.#opts.panel.addEventListener("pointerdown", stopPropagation);
    this.#opts.panel.addEventListener("wheel", stopPropagation);
    this.#opts.panel.addEventListener("dblclick", stopPropagation);
    this.#opts.dragHandle.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0) return;
      if (ev.target instanceof HTMLElement && ev.target.closest("button") !== null) {
        return;
      }
      ev.preventDefault();
      ev.stopPropagation();
      const panelRect = this.#opts.panel.getBoundingClientRect();
      this.#dragging = true;
      this.#pointerId = ev.pointerId;
      this.#dragOffsetX = ev.clientX - panelRect.left;
      this.#dragOffsetY = ev.clientY - panelRect.top;
      this.#opts.dragHandle.setPointerCapture(ev.pointerId);
      this.#opts.panel.classList.add("is-dragging");
    });
    this.#opts.dragHandle.addEventListener("pointermove", (ev) => {
      if (!this.#dragging || ev.pointerId !== this.#pointerId) return;
      const containerRect = this.#opts.container.getBoundingClientRect();
      const panelWidth = this.#opts.panel.offsetWidth;
      const panelHeight = this.#opts.panel.offsetHeight;
      const insets = this.#opts.getInsets?.() ?? {
        top: 0,
        bottom: 0
      };
      const rawLeft = ev.clientX - containerRect.left - this.#dragOffsetX;
      const rawTop = ev.clientY - containerRect.top - this.#dragOffsetY;
      const maxLeft = Math.max(8, containerRect.width - panelWidth - 8);
      const minTop = insets.top + 8;
      const maxTop = Math.max(minTop, containerRect.height - insets.bottom - panelHeight - 8);
      const clampedLeft = Math.max(8, Math.min(maxLeft, rawLeft));
      const clampedTop = Math.max(minTop, Math.min(maxTop, rawTop));
      this.#hasCustomPos = true;
      this.#opts.panel.style.left = `${Math.round(clampedLeft)}px`;
      this.#opts.panel.style.top = `${Math.round(clampedTop)}px`;
      this.#opts.panel.style.right = "auto";
    });
    const endDrag = (ev) => {
      if (!this.#dragging || ev.pointerId !== this.#pointerId) return;
      this.#dragging = false;
      this.#pointerId = null;
      this.#opts.panel.classList.remove("is-dragging");
      try {
        this.#opts.dragHandle.releasePointerCapture(ev.pointerId);
      } catch {
      }
    };
    this.#opts.dragHandle.addEventListener("pointerup", endDrag);
    this.#opts.dragHandle.addEventListener("pointercancel", endDrag);
  }
};

// client/main.ts
function requireElement(id) {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing required DOM element #${id}`);
  }
  return el;
}
function isEditableElement(target) {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}
async function fetchServerDefaults() {
  try {
    const res = await fetch("/api/config");
    if (!res.ok) return DEFAULT_SERVER_DEFAULTS;
    const data = await res.json();
    return {
      defaultExerciseId: data.defaultExerciseId ?? DEFAULT_SERVER_DEFAULTS.defaultExerciseId,
      defaultVoiceModel: data.defaultVoiceModel ?? DEFAULT_SERVER_DEFAULTS.defaultVoiceModel,
      messageLineTimeoutMs: data.messageLineTimeoutMs ?? DEFAULT_SERVER_DEFAULTS.messageLineTimeoutMs,
      radarTickIntervalMs: data.radarTickIntervalMs ?? DEFAULT_SERVER_DEFAULTS.radarTickIntervalMs,
      pttReleaseDelayMs: normalizePttReleaseDelayMs(data.pttReleaseDelayMs, DEFAULT_SERVER_DEFAULTS.pttReleaseDelayMs),
      ...data.aiBackend ? {
        aiBackend: data.aiBackend
      } : {}
    };
  } catch {
    return DEFAULT_SERVER_DEFAULTS;
  }
}
async function fetchMapXml(mapId) {
  const res = await fetch(`/api/maps/${encodeURIComponent(mapId)}`);
  if (!res.ok) {
    throw new Error(`Failed to fetch map "${mapId}" (HTTP ${res.status})`);
  }
  return await res.text();
}
async function bootstrap() {
  const appShell = requireElement("app-shell");
  const topChrome = requireElement("top-chrome");
  const bottomChrome = requireElement("bottom-chrome");
  const radarContainer = requireElement("radar-container");
  const mapCanvas = requireElement("map-canvas");
  const radarCanvas = requireElement("radar-canvas");
  const mapCtxRaw = mapCanvas.getContext("2d");
  const radarCtxRaw = radarCanvas.getContext("2d");
  if (!mapCtxRaw || !radarCtxRaw) {
    throw new Error("2D canvas context unavailable");
  }
  const mapCtx = mapCtxRaw;
  const radarCtx = radarCtxRaw;
  const defaults = await fetchServerDefaults();
  const configStore = new ConfigStore(defaults);
  let simState = "disconnected";
  let exercises = [];
  let selectedExerciseId = "";
  let currentMap = null;
  let currentProjection = null;
  let visibleLayers = /* @__PURE__ */ new Set();
  let aircraft = [];
  const labelOffsets = /* @__PURE__ */ new Map();
  let hoveredCallsign = null;
  let draggedCallsign = null;
  let simTimeSec = 0;
  let simSpeed = 1;
  let bannerText = "Connecting to ATC server...";
  let pttActive = false;
  let ttsActive = false;
  let hasStoredRecording = false;
  let hudTopInset = 0;
  let hudBottomInset = 0;
  let dpr = globalThis.devicePixelRatio || 1;
  let saveViewportTimer;
  const initialRect = radarContainer.getBoundingClientRect();
  const viewport = new RadarViewport({
    cssWidth: Math.max(1, initialRect.width || 960),
    cssHeight: Math.max(1, initialRect.height || 600)
  });
  const hitRegistry = new HitRegistry();
  const staticRenderer = new StaticMapRenderer(mapCtx);
  const dynamicRenderer = new DynamicRadarRenderer(radarCtx, hitRegistry);
  const fpsMeter = new FpsMeter(requireElement("fps-badge"), requireElement("fps-badge-text"));
  globalThis.__radarDebug = {
    getStaticRenderCount: () => staticRenderer.renderCount,
    getDynamicRenderCount: () => dynamicRenderer.renderCount
  };
  const themeBtn = requireElement("btn-theme");
  const darkMediaQuery = typeof globalThis.matchMedia === "function" ? globalThis.matchMedia("(prefers-color-scheme: dark)") : null;
  let systemPrefersDark = darkMediaQuery ? darkMediaQuery.matches : true;
  function getEffectiveTheme() {
    return resolveThemeMode(configStore.get().theme, systemPrefersDark);
  }
  function syncThemeUi() {
    const pref = configStore.get().theme;
    const effective = getEffectiveTheme();
    document.documentElement.dataset.theme = effective;
    const isManual = pref !== "system";
    themeBtn.setAttribute("aria-pressed", String(isManual));
    themeBtn.classList.toggle("is-active", isManual);
    if (pref === "system") {
      const sysLabel = effective === "daylight" ? "Light" : "Dark";
      themeBtn.textContent = "\u25D0 Auto";
      themeBtn.title = `Theme: Auto (following system ${sysLabel} mode) \u2014 Click to override manually (I)`;
    } else if (pref === "daylight") {
      themeBtn.textContent = "\u2600 Light";
      themeBtn.title = "Theme: Light (manual override) \u2014 Click to switch or return to Auto (I)";
    } else {
      themeBtn.textContent = "\u263E Dark";
      themeBtn.title = "Theme: Dark (manual override) \u2014 Click to switch or return to Auto (I)";
    }
  }
  themeBtn.addEventListener("click", () => {
    const nextPref = nextThemePreference(configStore.get().theme, systemPrefersDark);
    configStore.update({
      theme: nextPref
    });
    syncThemeUi();
    redrawAll();
    themeBtn.blur();
    const effective = getEffectiveTheme();
    const label = nextPref === "system" ? `Auto (${effective === "daylight" ? "Light" : "Dark"})` : effective === "daylight" ? "Light (manual override)" : "Dark (manual override)";
    messageLine.show(`Display theme: ${label}`, "info");
  });
  darkMediaQuery?.addEventListener("change", (ev) => {
    systemPrefersDark = ev.matches;
    syncThemeUi();
    if (configStore.get().theme === "system") {
      redrawAll();
    }
  });
  function redrawStatic() {
    const cfg = configStore.get();
    staticRenderer.render(viewport, {
      map: currentMap,
      visibleLayers,
      theme: getRadarTheme(getEffectiveTheme()),
      showDescriptions: cfg.showDescriptions,
      dpr
    });
    fpsMeter.notifyRadarRedraw();
  }
  function redrawDynamic() {
    const cfg = configStore.get();
    const showClock = simState === "ready" || simState === "running" || simState === "paused";
    dynamicRenderer.render(viewport, {
      projection: currentProjection,
      aircraft,
      labelOffsets,
      hoveredCallsign,
      draggedCallsign,
      showSpeedVector: cfg.showSpeedVector,
      levelBand: cfg.levelBand,
      theme: getRadarTheme(getEffectiveTheme()),
      dpr,
      showClock,
      simTimeSec,
      speed: simSpeed,
      pttActive,
      ttsActive,
      bannerText,
      hudTopInset,
      hudBottomInset
    });
    fpsMeter.notifyRadarRedraw();
  }
  function syncChromeInsets(redraw = true) {
    const isMax = appShell.classList.contains("is-maximized");
    hudTopInset = isMax ? 0 : Math.ceil(topChrome.getBoundingClientRect().height);
    hudBottomInset = isMax ? 0 : Math.ceil(bottomChrome.getBoundingClientRect().height);
    document.documentElement.style.setProperty("--chrome-top-inset", `${hudTopInset}px`);
    document.documentElement.style.setProperty("--chrome-bottom-inset", `${hudBottomInset}px`);
    cheatSheet?.clampIntoBounds();
    radioChat?.clampIntoBounds();
    layerPanel?.clampIntoBounds();
    if (redraw) {
      redrawDynamic();
    }
  }
  function redrawAll() {
    redrawStatic();
    redrawDynamic();
  }
  function scheduleViewportSave() {
    if (!currentMap) return;
    const mapId = currentMap.id;
    if (saveViewportTimer !== void 0) {
      globalThis.clearTimeout(saveViewportTimer);
    }
    saveViewportTimer = globalThis.setTimeout(() => {
      configStore.setViewport(mapId, viewport.getSnapshot());
    }, 200);
  }
  function syncCanvasSize() {
    const rect = radarContainer.getBoundingClientRect();
    const width = Math.max(1, Math.round(rect.width));
    const height = Math.max(1, Math.round(rect.height));
    dpr = globalThis.devicePixelRatio || 1;
    for (const [canvas, ctx] of [
      [
        mapCanvas,
        mapCtx
      ],
      [
        radarCanvas,
        radarCtx
      ]
    ]) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    viewport.resize(width, height);
    redrawAll();
  }
  const messageLine = new MessageLine({
    messageEl: requireElement("message-line"),
    formEl: requireElement("command-form"),
    inputEl: requireElement("command-input"),
    submitBtn: requireElement("command-send"),
    timeoutMs: defaults.messageLineTimeoutMs,
    onSubmitCommand: (text) => {
      if (!wsClient.isOpen) return;
      messageLine.show(`ATC: ${text}`, "info");
      if (wsClient.sendClearance(text, "text", supervisorUi.selectedVoiceModel)) {
        conversationTracker.noteClearanceSent();
        radioChat.addControllerMessage(text, simTimeSec);
      }
    }
  });
  const sttSelect = requireElement("stt-select");
  const convTrackingBtn = requireElement("btn-conv-tracking");
  const convDeferredBadge = requireElement("conv-deferred-badge");
  const aiStatusBadge = requireElement("ai-status-badge");
  const aiStatusText = requireElement("ai-status-text");
  let aiBackend = defaults.aiBackend ?? {
    available: false,
    audioCapable: false,
    model: null,
    mode: "deterministic",
    strictIcao: false
  };
  function resolveEffectiveSttEngine(preferred) {
    if (preferred === "ai-audio" && aiBackend.audioCapable) {
      return "ai-audio";
    }
    return "browser";
  }
  let activeSttEngine = resolveEffectiveSttEngine(configStore.get().sttEngine);
  function syncAiAndSttUi() {
    activeSttEngine = resolveEffectiveSttEngine(configStore.get().sttEngine);
    simAudio.setSttEngine(activeSttEngine);
    const aiOption = sttSelect.querySelector('option[value="ai-audio"]');
    if (aiOption) {
      aiOption.disabled = !aiBackend.audioCapable;
      aiOption.textContent = aiBackend.audioCapable && aiBackend.model ? `AI Audio (${aiBackend.model})` : "AI Audio (unavailable)";
    }
    sttSelect.value = activeSttEngine;
    const sttLabel = activeSttEngine === "ai-audio" ? "AI Audio" : "Browser STT";
    aiStatusBadge.classList.toggle("is-ai-active", aiBackend.available);
    aiStatusBadge.classList.toggle("is-deterministic", !aiBackend.available);
    if (aiBackend.available && aiBackend.model) {
      const parts = [
        aiBackend.model,
        sttLabel,
        aiBackend.mode,
        ...aiBackend.strictIcao ? [
          "strict ICAO"
        ] : []
      ];
      aiStatusText.textContent = parts.join(" \xB7 ");
      aiStatusBadge.title = `Local Ollama model: ${aiBackend.model} | STT: ${sttLabel} | NLU mode: ${aiBackend.mode} | ICAO strictness: ${aiBackend.strictIcao ? "strict" : "standard"}`;
    } else {
      aiStatusText.textContent = `Deterministic \xB7 ${sttLabel}`;
      aiStatusBadge.title = `Local Ollama NLU inactive \u2014 using deterministic ICAO parser | STT: ${sttLabel}`;
    }
  }
  sttSelect.addEventListener("change", () => {
    const chosen = sttSelect.value === "ai-audio" ? "ai-audio" : "browser";
    const effective = resolveEffectiveSttEngine(chosen);
    configStore.update({
      sttEngine: effective
    });
    syncAiAndSttUi();
    messageLine.show(effective === "ai-audio" ? `PTT STT switched to AI Audio (${aiBackend.model ?? "Ollama"})` : "PTT STT switched to Browser SpeechRecognition", "info");
  });
  function deliverVoiceReadback(msg) {
    const prefix = msg.payload.callsign ? `[${msg.payload.callsign}] ` : "";
    const heard = msg.payload.transcript ? `"${msg.payload.transcript}" \u2192 ` : "";
    messageLine.show(`${heard}${prefix}${msg.payload.pilotText}`, msg.payload.accepted ? "pilot" : "warn");
    radioChat.recordVoiceReadback(msg.payload, simTimeSec);
    simAudio.speak(msg.payload.pilotText);
  }
  function syncConvTrackingUi(deferredCount) {
    const enabled = configStore.get().advancedConversationTracking;
    convTrackingBtn.setAttribute("aria-checked", String(enabled));
    if (deferredCount > 0) {
      convDeferredBadge.textContent = `${deferredCount} held`;
      convDeferredBadge.hidden = false;
    } else {
      convDeferredBadge.textContent = "";
      convDeferredBadge.hidden = true;
    }
  }
  const conversationTracker = new ConversationTracker({
    enabled: configStore.get().advancedConversationTracking,
    onDeliverCheckin: (msg) => {
      deliverVoiceReadback(msg);
    },
    onDeferredCountChange: (count) => {
      syncConvTrackingUi(count);
    }
  });
  syncConvTrackingUi(0);
  convTrackingBtn.addEventListener("click", () => {
    const next = !configStore.get().advancedConversationTracking;
    configStore.update({
      advancedConversationTracking: next
    });
    conversationTracker.setEnabled(next);
    syncConvTrackingUi(conversationTracker.deferredCount);
    convTrackingBtn.blur();
    messageLine.show(`Advanced client side conversation tracking: ${next ? "ON" : "OFF"}`, "info");
  });
  const simAudio = new SimAudioFacade({
    voiceModel: configStore.get().voiceModel,
    sttEngine: activeSttEngine,
    pttReleaseDelayMs: defaults.pttReleaseDelayMs,
    onPttStateChange: (active) => {
      pttActive = active;
      conversationTracker.setPttActive(active);
      redrawDynamic();
    },
    onTtsStateChange: (active) => {
      ttsActive = active;
      conversationTracker.setTtsActive(active);
      redrawDynamic();
    },
    onRecordingAvailable: (available) => {
      hasStoredRecording = available;
      syncSupervisorUi();
    },
    onTranscript: (transcript) => {
      if (simState !== "running" || !wsClient.isOpen) return;
      messageLine.show(`ATC (Voice): ${transcript}`, "info");
      if (wsClient.sendClearance(transcript, "speech", supervisorUi.selectedVoiceModel)) {
        conversationTracker.noteClearanceSent();
        radioChat.addControllerMessage(transcript, simTimeSec);
      }
    },
    onAudioClip: (audioBase64, format) => {
      if (simState !== "running" || !wsClient.isOpen) return;
      messageLine.show(`ATC (${aiBackend.model ?? "AI Audio"}): Transcribing\u2026`, "info");
      if (wsClient.sendAudioClearance(audioBase64, format, supervisorUi.selectedVoiceModel)) {
        conversationTracker.noteClearanceSent();
        radioChat.addPendingControllerMessage(simTimeSec);
      }
    },
    onNotice: (text, level) => {
      messageLine.show(text, level);
    }
  });
  const levelBands = new LevelBandSlider(requireElement("level-bands-track"), requireElement("level-bands-readout"), configStore.get().levelBand, (band) => {
    configStore.update({
      levelBand: band
    });
    redrawDynamic();
  });
  const getSafeInsets = () => ({
    top: hudTopInset,
    bottom: hudBottomInset
  });
  const cheatSheet = new CheatSheetPanel(requireElement("cheatsheet-panel"), radarContainer, requireElement("btn-cheatsheet"), requireElement("cheatsheet-close"), requireElement("cheatsheet-header"), getSafeInsets);
  const radioChat = new RadioChatPanel({
    panel: requireElement("radio-chat-panel"),
    container: radarContainer,
    toggleBtn: requireElement("btn-radio-chat"),
    unreadBadge: requireElement("radio-chat-unread"),
    clearBtn: requireElement("radio-chat-clear"),
    closeBtn: requireElement("radio-chat-close"),
    dragHandle: requireElement("radio-chat-header"),
    filterBar: requireElement("radio-chat-filters"),
    messageList: requireElement("radio-chat-messages"),
    initialOpen: configStore.get().radioChatOpen,
    onOpenChange: (open) => {
      configStore.update({
        radioChatOpen: open
      });
    },
    getInsets: getSafeInsets
  });
  const layerPanel = new LayerPanel({
    panel: requireElement("layers-panel"),
    container: radarContainer,
    toggleBtn: requireElement("btn-layers"),
    countBadge: requireElement("layers-count"),
    closeBtn: requireElement("layers-close"),
    allBtn: requireElement("layers-all"),
    defaultsBtn: requireElement("layers-defaults"),
    dragHandle: requireElement("layers-header"),
    listContainer: requireElement("layers-list"),
    footerStatus: requireElement("layers-footer"),
    onToggle: (layerId, visible) => {
      if (visible) {
        visibleLayers.add(layerId);
      } else {
        visibleLayers.delete(layerId);
      }
      if (currentMap) {
        configStore.setVisibleLayers(currentMap.id, [
          ...visibleLayers
        ]);
      }
      redrawStatic();
    },
    onBulkChange: (nextVisible) => {
      visibleLayers = new Set(nextVisible);
      if (currentMap) {
        configStore.setVisibleLayers(currentMap.id, [
          ...visibleLayers
        ]);
      }
      redrawStatic();
    },
    getInsets: getSafeInsets
  });
  function syncSupervisorUi() {
    const ctx = {
      hasSelectedExercise: selectedExerciseId.length > 0,
      hasStoredRecording
    };
    supervisorUi.render(simState, ctx);
    const derived = deriveControlStates(simState, ctx);
    messageLine.setCommandEnabled(derived.commandInputEnabled);
  }
  function clearDynamicState() {
    aircraft = [];
    labelOffsets.clear();
    hitRegistry.resetZOrder();
    hoveredCallsign = null;
    draggedCallsign = null;
    simTimeSec = 0;
  }
  async function loadMapForExercise(exerciseId) {
    const ex = exercises.find((e) => e.id === exerciseId);
    if (!ex) return;
    if (currentMap?.id === ex.mapId) {
      redrawStatic();
      return;
    }
    try {
      const xmlText = await fetchMapXml(ex.mapId);
      const parsed = parseRadarMapXml(xmlText);
      currentMap = parsed.map;
      currentProjection = parsed.projection;
      const savedMapCfg = configStore.getMapConfig(currentMap.id);
      if (savedMapCfg?.visibleLayers !== void 0) {
        visibleLayers = new Set(savedMapCfg.visibleLayers.filter((id) => Boolean(currentMap?.layersById[id])));
      } else {
        visibleLayers = new Set(currentMap.layers.filter((l) => l.defaultVisible).map((l) => l.id));
      }
      if (savedMapCfg?.viewport) {
        viewport.restoreSnapshot(savedMapCfg.viewport);
      } else {
        viewport.fitToSpan(currentMap.projection.initialSpanMeters);
      }
      layerPanel.setLayers(currentMap.layers, visibleLayers);
      redrawAll();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      messageLine.show(`Map load error: ${msg}`, "error", true);
    }
  }
  function handleDisconnectCleanup(notice) {
    conversationTracker.resetSession();
    radioChat.clear();
    simAudio.dispose();
    simState = "disconnected";
    exercises = [];
    selectedExerciseId = "";
    currentMap = null;
    currentProjection = null;
    visibleLayers.clear();
    clearDynamicState();
    simSpeed = 1;
    bannerText = "Disconnected \u2014 Click Connect to start";
    supervisorUi.clearExercises();
    supervisorUi.setSpeed(1);
    layerPanel.clear();
    syncSupervisorUi();
    redrawAll();
    if (notice) {
      messageLine.show(notice, "warn");
    } else {
      messageLine.show("Disconnected from simulation server", "info");
    }
  }
  function handleServerMessage(msg) {
    switch (msg.type) {
      case "session:welcome": {
        simState = transitionSupervisorState(simState, {
          type: "WS_WELCOME"
        });
        if (msg.payload.defaults.aiBackend) {
          aiBackend = msg.payload.defaults.aiBackend;
          syncAiAndSttUi();
        }
        exercises = msg.payload.exercises;
        const preferred = configStore.get().lastExerciseId || msg.payload.defaults.defaultExerciseId;
        selectedExerciseId = supervisorUi.setExercises(exercises, preferred);
        supervisorUi.setVoiceModel(configStore.get().voiceModel);
        bannerText = null;
        syncSupervisorUi();
        const selected = exercises.find((e) => e.id === selectedExerciseId);
        if (selected) {
          configStore.update({
            lastExerciseId: selected.id
          });
          levelBands.setBand(selected.defaultLevelBand, false);
          configStore.update({
            levelBand: selected.defaultLevelBand
          });
          void loadMapForExercise(selected.id);
        }
        messageLine.show("Connected \u2014 Select exercise and click Load", "info");
        break;
      }
      case "sim:state": {
        const prevState = simState;
        const nextState = transitionSupervisorState(simState, {
          type: "SERVER_STATE",
          state: msg.payload.state
        });
        simState = nextState;
        simTimeSec = msg.payload.simTimeSec;
        simSpeed = msg.payload.speed;
        supervisorUi.setSpeed(simSpeed);
        if (simState === "loading") {
          conversationTracker.resetSession();
          radioChat.clear();
          bannerText = msg.payload.message ?? "Loading exercise...";
        } else if (simState === "ready") {
          conversationTracker.setSimRunning(false);
          bannerText = msg.payload.message ?? "Exercise loaded \u2014 ready";
          messageLine.show(bannerText, "info");
          if (prevState === "loading") {
            simAudio.playReadyChime();
          }
        } else if (simState === "running") {
          conversationTracker.setSimRunning(true);
          if (prevState === "ready") {
            radioChat.addSystemEvent("Exercise started", simTimeSec);
          } else if (prevState === "paused") {
            radioChat.addSystemEvent("Simulation resumed", simTimeSec);
          }
          bannerText = null;
        } else if (simState === "paused") {
          conversationTracker.setSimRunning(false);
          radioChat.cancelPending();
          radioChat.addSystemEvent("Simulation paused", simTimeSec);
          simAudio.stopAll();
          bannerText = "PAUSED";
          messageLine.show("Simulation paused", "warn");
        } else if (simState === "terminated") {
          conversationTracker.resetSession();
          radioChat.cancelPending();
          radioChat.addSystemEvent("Exercise terminated", simTimeSec);
          simAudio.stopAll();
          clearDynamicState();
          bannerText = null;
          messageLine.show("Exercise terminated", "info");
        } else if (simState === "connected") {
          conversationTracker.resetSession();
          bannerText = null;
        }
        syncSupervisorUi();
        redrawDynamic();
        break;
      }
      case "radar:tracks": {
        simTimeSec = msg.payload.simTimeSec;
        aircraft = msg.payload.aircraft;
        redrawDynamic();
        break;
      }
      case "voice:readback": {
        if (conversationTracker.handleReadback(msg)) {
          deliverVoiceReadback(msg);
        }
        break;
      }
      case "sim:notice": {
        if (msg.payload.level === "error" && simState === "loading") {
          simState = transitionSupervisorState(simState, {
            type: "SERVER_LOAD_ERROR"
          });
          bannerText = null;
          syncSupervisorUi();
          redrawDynamic();
        }
        messageLine.show(msg.payload.text, msg.payload.level);
        break;
      }
    }
  }
  const wsClient = new RadarWsClient({
    onMessage: handleServerMessage,
    onClose: () => {
      if (simState !== "disconnected") {
        handleDisconnectCleanup("Connection to simulation server closed");
      }
    },
    onError: (errMsg) => {
      messageLine.show(errMsg, "error");
      if (simState === "connecting") {
        handleDisconnectCleanup("Unable to connect to simulation server");
      }
    }
  });
  function connectToServer(fromUserGesture) {
    if (simState !== "disconnected") return;
    if (fromUserGesture) {
      simAudio.unlock();
    }
    simState = transitionSupervisorState(simState, {
      type: "CONNECT_CLICK"
    });
    bannerText = "Connecting to ATC server...";
    syncSupervisorUi();
    redrawDynamic();
    messageLine.show("Connecting to ATC Simulation Server\u2026", "info", true);
    wsClient.connect();
  }
  const supervisorUi = new SupervisorUi({
    exerciseSelect: requireElement("exercise-select"),
    voiceSelect: requireElement("voice-select"),
    loadBtn: requireElement("btn-load"),
    runBtn: requireElement("btn-run"),
    speedSelect: requireElement("speed-select"),
    pauseBtn: requireElement("btn-pause"),
    terminateBtn: requireElement("btn-terminate"),
    connectBtn: requireElement("btn-connect"),
    fullscreenBtn: requireElement("btn-fullscreen"),
    playbackBtn: requireElement("btn-playback")
  }, {
    onConnect: () => {
      connectToServer(true);
    },
    onDisconnect: () => {
      wsClient.disconnect();
      handleDisconnectCleanup();
    },
    onSelectExercise: (exerciseId) => {
      selectedExerciseId = exerciseId;
      simState = transitionSupervisorState(simState, {
        type: "SELECT_EXERCISE"
      });
      if (simState === "connected") {
        bannerText = null;
      }
      const ex = exercises.find((e) => e.id === exerciseId);
      if (ex) {
        configStore.update({
          lastExerciseId: ex.id,
          levelBand: ex.defaultLevelBand
        });
        levelBands.setBand(ex.defaultLevelBand, false);
        void loadMapForExercise(ex.id);
      }
      syncSupervisorUi();
      redrawDynamic();
    },
    onSelectVoice: (voiceModel) => {
      configStore.update({
        voiceModel
      });
      simAudio.setVoiceModel(voiceModel);
    },
    onLoad: () => {
      if (!selectedExerciseId) return;
      simAudio.unlock();
      simState = transitionSupervisorState(simState, {
        type: "LOAD_CLICK"
      });
      bannerText = "Loading exercise...";
      syncSupervisorUi();
      redrawDynamic();
      wsClient.loadExercise(selectedExerciseId, supervisorUi.selectedVoiceModel);
    },
    onRunOrResume: () => {
      simAudio.unlock();
      if (simState === "paused") {
        wsClient.resume();
      } else if (simState === "ready") {
        wsClient.start();
      }
    },
    onSpeedChange: (multiplier) => {
      simSpeed = multiplier;
      wsClient.setSpeed(multiplier);
    },
    onPause: () => {
      wsClient.pause();
    },
    onTerminate: () => {
      wsClient.terminate();
    },
    onFullscreen: () => {
      if (!document.fullscreenElement) {
        void document.documentElement.requestFullscreen?.().catch(() => {
        });
      } else {
        void document.exitFullscreen?.().catch(() => {
        });
      }
    },
    onPlayback: () => {
      if (simAudio.playLastRecording()) {
        messageLine.show("Replaying last PTT voice recording", "info");
      } else {
        messageLine.show("No voice recording stored yet", "info");
      }
    }
  });
  new RadarInteractionController({
    canvas: radarCanvas,
    container: radarContainer,
    viewport,
    hitRegistry,
    getLabelOffset: (cs) => labelOffsets.get(cs) ?? DEFAULT_LABEL_OFFSET,
    onHoverChange: (cs) => {
      hoveredCallsign = cs;
      redrawDynamic();
    },
    onDragStart: (cs) => {
      draggedCallsign = cs;
      redrawDynamic();
    },
    onLabelOffsetChange: (cs, offset) => {
      labelOffsets.set(cs, offset);
      redrawDynamic();
    },
    onDragEnd: () => {
      draggedCallsign = null;
      redrawDynamic();
    },
    onViewportChange: () => {
      redrawAll();
      scheduleViewportSave();
    }
  });
  globalThis.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      if (cheatSheet.isOpen || radioChat.isOpen || layerPanel.isOpen) {
        if (cheatSheet.isOpen) cheatSheet.setOpen(false);
        if (radioChat.isOpen) radioChat.setOpen(false);
        if (layerPanel.isOpen) layerPanel.setOpen(false);
        return;
      }
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      if (appShell.classList.contains("is-maximized")) {
        appShell.classList.remove("is-maximized");
        syncChromeInsets();
      }
      return;
    }
    if (isEditableElement(ev.target) || ev.ctrlKey || ev.metaKey || ev.altKey) {
      return;
    }
    if (ev.code === "Space") {
      if (simState === "running") {
        ev.preventDefault();
        if (!ev.repeat) {
          simAudio.startPtt();
        }
      }
      return;
    }
    const key = ev.key.toLowerCase();
    if (key === "h" || ev.key === "?") {
      cheatSheet.toggle();
    } else if (key === "c") {
      radioChat.toggle();
    } else if (key === "l") {
      layerPanel.toggle();
    } else if (key === "i") {
      const nextTheme = getEffectiveTheme() === "dark" ? "daylight" : "dark";
      configStore.update({
        theme: nextTheme
      });
      syncThemeUi();
      redrawAll();
      messageLine.show(`Display theme: ${nextTheme === "daylight" ? "Light (manual override)" : "Dark (manual override)"}`, "info");
    } else if (key === "d") {
      const nextDesc = !configStore.get().showDescriptions;
      configStore.update({
        showDescriptions: nextDesc
      });
      redrawStatic();
      messageLine.show(`Map descriptions: ${nextDesc ? "ON" : "OFF"}`, "info");
    } else if (key === "s") {
      const nextVec = !configStore.get().showSpeedVector;
      configStore.update({
        showSpeedVector: nextVec
      });
      redrawDynamic();
      messageLine.show(`Speed vectors: ${nextVec ? "ON" : "OFF"}`, "info");
    } else if (key === "m") {
      appShell.classList.toggle("is-maximized");
      syncChromeInsets();
    }
  });
  globalThis.addEventListener("keyup", (ev) => {
    if (ev.code === "Space" && !isEditableElement(ev.target)) {
      if (simState === "running") {
        ev.preventDefault();
      }
      simAudio.stopPtt();
    }
  });
  globalThis.addEventListener("blur", () => {
    simAudio.stopPtt();
  });
  globalThis.addEventListener("beforeunload", () => {
    fpsMeter.dispose();
    conversationTracker.dispose();
    simAudio.dispose();
  });
  syncThemeUi();
  supervisorUi.setVoiceModel(configStore.get().voiceModel);
  syncAiAndSttUi();
  syncSupervisorUi();
  syncChromeInsets(false);
  syncCanvasSize();
  fpsMeter.start();
  const resizeObserver = new ResizeObserver(() => {
    syncChromeInsets(false);
    syncCanvasSize();
  });
  resizeObserver.observe(radarContainer);
  resizeObserver.observe(topChrome);
  resizeObserver.observe(bottomChrome);
  connectToServer(false);
  const requestMicPermission = () => {
    void simAudio.requestMicrophonePermission();
  };
  if (document.readyState === "complete") {
    requestMicPermission();
  } else {
    globalThis.addEventListener("load", requestMicPermission, {
      once: true
    });
  }
}
void bootstrap();
//# sourceMappingURL=client.js.map
