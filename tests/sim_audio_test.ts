import { assertEquals } from "@std/assert";
import { SimAudioFacade } from "../client/audio/sim-audio.ts";
import { DEFAULT_PTT_RELEASE_DELAY_MS } from "../shared/types.ts";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => globalThis.setTimeout(resolve, ms));
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
  }
}

interface MockAudioEnv {
  readonly recorderStarts: number[];
  readonly recorderStops: number[];
  readonly sttStarts: number[];
  readonly sttStops: number[];
  readonly sttAborts: number[];
}

async function withMockAudioGlobals(
  run: (env: MockAudioEnv) => Promise<void>,
): Promise<void> {
  const g = globalThis as Record<string, unknown>;
  const origMediaRecorder = g.MediaRecorder;
  const origSpeechRecognition = g.SpeechRecognition;
  const origNavigatorDesc = Object.getOwnPropertyDescriptor(
    globalThis,
    "navigator",
  );
  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;

  const env: MockAudioEnv = {
    recorderStarts: [],
    recorderStops: [],
    sttStarts: [],
    sttStops: [],
    sttAborts: [],
  };

  class FakeMediaRecorder {
    state: "inactive" | "recording" = "inactive";
    mimeType = "audio/webm";
    ondataavailable: ((ev: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;

    start(): void {
      this.state = "recording";
      env.recorderStarts.push(Date.now());
    }

    stop(): void {
      if (this.state === "inactive") return;
      this.state = "inactive";
      env.recorderStops.push(Date.now());
      this.ondataavailable?.({ data: new Blob([new Uint8Array(512)]) });
      this.onstop?.();
    }
  }

  class FakeSpeechRecognition {
    lang = "en-US";
    continuous = false;
    interimResults = false;
    maxAlternatives = 1;
    onresult:
      | ((ev: {
        resultIndex: number;
        results: {
          readonly length: number;
          readonly [index: number]: {
            readonly isFinal: boolean;
            readonly length: number;
            readonly [index: number]: { readonly transcript: string };
          };
        };
      }) => void)
      | null = null;
    onerror: ((ev: { error: string }) => void) | null = null;
    onend: (() => void) | null = null;

    start(): void {
      env.sttStarts.push(Date.now());
    }

    stop(): void {
      env.sttStops.push(Date.now());
      this.onresult?.({
        resultIndex: 0,
        results: {
          length: 1,
          0: {
            isFinal: true,
            length: 1,
            0: { transcript: "Air France three two four identified" },
          },
        },
      });
      this.onend?.();
    }

    abort(): void {
      env.sttAborts.push(Date.now());
    }
  }

  const fakeStream = {
    getTracks: () => [{ stop: () => {} }],
  };

  g.MediaRecorder = FakeMediaRecorder;
  g.SpeechRecognition = FakeSpeechRecognition;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: () => Promise.resolve(fakeStream),
      },
    },
  });
  URL.createObjectURL = () => "blob:mock-clip";
  URL.revokeObjectURL = () => {};

  try {
    await run(env);
  } finally {
    if (origMediaRecorder === undefined) {
      delete g.MediaRecorder;
    } else {
      g.MediaRecorder = origMediaRecorder;
    }
    if (origSpeechRecognition === undefined) {
      delete g.SpeechRecognition;
    } else {
      g.SpeechRecognition = origSpeechRecognition;
    }
    if (origNavigatorDesc) {
      Object.defineProperty(globalThis, "navigator", origNavigatorDesc);
    }
    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
  }
}

Deno.test("SimAudioFacade: defaults to 100ms PTT release delay before stopping recording & STT", async () => {
  await withMockAudioGlobals(async (env) => {
    const pttStates: boolean[] = [];
    const transcripts: string[] = [];
    let recordingAvailable = false;

    const audio = new SimAudioFacade({
      voiceModel: "en-US",
      sttEngine: "browser",
      onPttStateChange: (active) => pttStates.push(active),
      onTtsStateChange: () => {},
      onRecordingAvailable: (avail) => {
        recordingAvailable = avail;
      },
      onTranscript: (text) => transcripts.push(text),
      onNotice: () => {},
    });

    assertEquals(audio.pttReleaseDelayMs, DEFAULT_PTT_RELEASE_DELAY_MS);
    assertEquals(audio.pttReleaseDelayMs, 100);

    assertEquals(audio.startPtt(), true);
    await flushMicrotasks();
    assertEquals(env.recorderStarts.length, 1);
    assertEquals(env.sttStarts.length, 1);

    const releasedAt = Date.now();
    audio.stopPtt();

    // Still active immediately and mid-tail (< 100ms)
    assertEquals(audio.isPttActive, true);
    assertEquals(env.recorderStops.length, 0);
    assertEquals(env.sttStops.length, 0);

    await delay(40);
    assertEquals(audio.isPttActive, true);
    assertEquals(env.recorderStops.length, 0);
    assertEquals(env.sttStops.length, 0);

    // Stops cleanly after the 100ms release tail elapses
    await delay(90);
    assertEquals(audio.isPttActive, false);
    assertEquals(env.recorderStops.length, 1);
    assertEquals(env.sttStops.length, 1);
    assertEquals(env.recorderStops[0] - releasedAt >= 85, true);
    assertEquals(pttStates, [true, false]);
    assertEquals(recordingAvailable, true);
    assertEquals(transcripts, ["Air France three two four identified"]);

    audio.dispose();
  });
});

Deno.test("SimAudioFacade: supports 0ms immediate stop and runtime delay reconfiguration with clamping", async () => {
  await withMockAudioGlobals(async (env) => {
    const audio = new SimAudioFacade({
      voiceModel: "en-US",
      sttEngine: "browser",
      pttReleaseDelayMs: 0,
      onPttStateChange: () => {},
      onTtsStateChange: () => {},
      onRecordingAvailable: () => {},
      onTranscript: () => {},
      onNotice: () => {},
    });

    assertEquals(audio.pttReleaseDelayMs, 0);
    assertEquals(audio.startPtt(), true);
    await flushMicrotasks();

    // Synchronous stop when delay is 0ms
    audio.stopPtt();
    assertEquals(audio.isPttActive, false);
    assertEquals(env.recorderStops.length, 1);
    assertEquals(env.sttStops.length, 1);

    // Clamps out-of-range values
    audio.setPttReleaseDelayMs(-50);
    assertEquals(audio.pttReleaseDelayMs, 0);
    audio.setPttReleaseDelayMs(9999);
    assertEquals(audio.pttReleaseDelayMs, 2000);

    // Custom 40ms tail works after reconfiguration
    audio.setPttReleaseDelayMs(40);
    assertEquals(audio.pttReleaseDelayMs, 40);
    assertEquals(audio.startPtt(), true);
    await flushMicrotasks();
    audio.stopPtt();
    assertEquals(audio.isPttActive, true);
    assertEquals(env.recorderStops.length, 1);

    await delay(70);
    assertEquals(audio.isPttActive, false);
    assertEquals(env.recorderStops.length, 2);
    assertEquals(env.sttStops.length, 2);

    audio.dispose();
  });
});

Deno.test("SimAudioFacade: re-pressing PTT during release tail cancels pending stop seamlessly", async () => {
  await withMockAudioGlobals(async (env) => {
    const pttStates: boolean[] = [];

    const audio = new SimAudioFacade({
      voiceModel: "en-US",
      sttEngine: "browser",
      pttReleaseDelayMs: 60,
      onPttStateChange: (active) => pttStates.push(active),
      onTtsStateChange: () => {},
      onRecordingAvailable: () => {},
      onTranscript: () => {},
      onNotice: () => {},
    });

    assertEquals(audio.startPtt(), true);
    await flushMicrotasks();
    audio.stopPtt();

    // Re-press before the 60ms release tail finishes
    await delay(20);
    assertEquals(audio.startPtt(), true);
    assertEquals(env.recorderStarts.length, 1);
    assertEquals(env.sttStarts.length, 1);

    // Wait past the original 60ms timer — recording must still be active
    await delay(70);
    assertEquals(audio.isPttActive, true);
    assertEquals(env.recorderStops.length, 0);
    assertEquals(pttStates, [true]);

    // Final release stops after 60ms tail
    audio.stopPtt();
    await delay(90);
    assertEquals(audio.isPttActive, false);
    assertEquals(env.recorderStops.length, 1);
    assertEquals(env.sttStops.length, 1);
    assertEquals(pttStates, [true, false]);

    audio.dispose();
  });
});

Deno.test("SimAudioFacade: stopAll cancels pending release delay timer and stops immediately", async () => {
  await withMockAudioGlobals(async (env) => {
    const pttStates: boolean[] = [];

    const audio = new SimAudioFacade({
      voiceModel: "en-US",
      sttEngine: "browser",
      pttReleaseDelayMs: 500,
      onPttStateChange: (active) => pttStates.push(active),
      onTtsStateChange: () => {},
      onRecordingAvailable: () => {},
      onTranscript: () => {},
      onNotice: () => {},
    });

    assertEquals(audio.startPtt(), true);
    await flushMicrotasks();
    audio.stopPtt();
    assertEquals(audio.isPttActive, true);

    // Immediate shutdown (e.g. pause / terminate / disconnect)
    audio.stopAll();
    assertEquals(audio.isPttActive, false);
    assertEquals(env.recorderStops.length, 1);
    assertEquals(env.sttAborts.length, 1);
    assertEquals(pttStates, [true, false]);

    audio.dispose();
  });
});

Deno.test("SimAudioFacade: client silence gate drops silent AI Audio clips with a notice and forwards speech clips", async () => {
  await withMockAudioGlobals(async () => {
    const g = globalThis as Record<string, unknown>;
    const origAudioContext = g.AudioContext;

    // Control decoded PCM samples returned by mock AudioContext
    let nextPcm = new Float32Array(16_000); // 1s silence
    class FakeAudioContext {
      decodeAudioData(): Promise<{
        numberOfChannels: number;
        length: number;
        sampleRate: number;
        duration: number;
        getChannelData: (ch: number) => Float32Array;
      }> {
        const buf = nextPcm;
        return Promise.resolve({
          numberOfChannels: 1,
          length: buf.length,
          sampleRate: 16_000,
          duration: buf.length / 16_000,
          getChannelData: () => buf,
        });
      }
      close(): Promise<void> {
        return Promise.resolve();
      }
    }
    g.AudioContext = FakeAudioContext;

    try {
      const clips: string[] = [];
      const notices: { text: string; level: string }[] = [];

      const audio = new SimAudioFacade({
        voiceModel: "en-US",
        sttEngine: "ai-audio",
        pttReleaseDelayMs: 0,
        onPttStateChange: () => {},
        onTtsStateChange: () => {},
        onRecordingAvailable: () => {},
        onTranscript: () => {},
        onAudioClip: (b64) => clips.push(b64),
        onNotice: (text, level) => notices.push({ text, level }),
      });

      // 1. Silent clip -> dropped locally with brief notice, nothing sent to backend
      assertEquals(audio.startPtt(), true);
      await flushMicrotasks();
      audio.stopPtt();
      await delay(15);

      assertEquals(clips.length, 0);
      assertEquals(notices.length, 1);
      assertEquals(
        notices[0].text,
        "No speech detected — transmission not sent",
      );

      // 2. Spoken clip -> passes silence gate and invokes onAudioClip
      nextPcm = new Float32Array(16_000);
      for (let i = 2000; i < 6000; i++) {
        nextPcm[i] = Math.sin((2 * Math.PI * 440 * i) / 16_000) * 0.15;
      }
      assertEquals(audio.startPtt(), true);
      await flushMicrotasks();
      audio.stopPtt();
      await delay(15);

      assertEquals(clips.length, 1);
      assertEquals(notices.length, 1);

      audio.dispose();
    } finally {
      if (origAudioContext === undefined) {
        delete g.AudioContext;
      } else {
        g.AudioContext = origAudioContext;
      }
    }
  });
});
