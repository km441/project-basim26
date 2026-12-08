import { assertEquals, assertMatch } from "@std/assert";
import {
  computeMaxFrameRms,
  downsampleFloat32,
  encodePcm16MonoWav,
  MIN_SPEECH_FRAME_RMS,
  uint8ArrayToBase64,
} from "../client/audio/wav-encoder.ts";
import {
  buildSystemPrompt,
  type ClearanceParseContext,
  OllamaClearanceNlu,
  type OllamaNluConfig,
  probeOllamaAvailability,
  validateOllamaClearanceJson,
} from "../server/ai/ollama-nlu.ts";
import { ExerciseLoader } from "../server/sim/exercise-loader.ts";
import {
  type ClearanceLogEntry,
  SimulationSession,
} from "../server/sim/session.ts";
import { createMessage, type ServerMessage } from "../shared/protocol.ts";
import type { AircraftState, MapFixElement } from "../shared/types.ts";

const SAMPLE_AIRCRAFT: readonly AircraftState[] = [
  {
    callsign: "AFR324",
    spokenCallsign: "Air France three two four",
    type: "A320",
    destination: "EDDF",
    sector: "S1",
    lat: 50.0,
    lon: 8.5,
    headingDeg: 115,
    targetHeadingDeg: 115,
    groundSpeedKt: 320,
    targetSpeedKt: 320,
    flightLevel: 240,
    targetFlightLevel: 240,
    verticalRateFpm: 0,
    verticalTrend: "level",
    directFix: "PSA",
    history: [],
  },
  {
    callsign: "DLH15X",
    spokenCallsign: "Lufthansa one five x-ray",
    type: "B738",
    destination: "EDDM",
    sector: "S1",
    lat: 50.2,
    lon: 8.9,
    headingDeg: 270,
    targetHeadingDeg: 270,
    groundSpeedKt: 340,
    targetSpeedKt: 340,
    flightLevel: 260,
    targetFlightLevel: 260,
    verticalRateFpm: 0,
    verticalTrend: "level",
    directFix: "KNG",
    history: [],
  },
];

const SAMPLE_FIXES: readonly MapFixElement[] = [
  {
    kind: "fix",
    id: "PSA",
    name: "SPESSART",
    geo: { lat: 49.8622, lon: 9.3483 },
    pos: { x: 0, y: 0 },
  },
  {
    kind: "fix",
    id: "KNG",
    name: "KOENIG",
    geo: { lat: 49.7086, lon: 9.0139 },
    pos: { x: 0, y: 0 },
  },
];

const BASE_CTX: ClearanceParseContext = {
  text: "Air France 3 24 direct special climb to 80",
  source: "speech",
  aircraft: SAMPLE_AIRCRAFT,
  fixes: SAMPLE_FIXES,
};

const ENABLED_CONFIG: OllamaNluConfig = {
  enabled: true,
  host: "http://127.0.0.1:11434",
  model: "gemma4:e4b",
  mode: "hybrid",
  timeoutMs: 2000,
  strictIcao: false,
};

Deno.test("Ollama NLU validator: accepts valid structured JSON, normalizes feet & fix names, and preserves pseudo-pilot rejections", () => {
  const fullCompoundCtx: ClearanceParseContext = {
    ...BASE_CTX,
    text:
      "Air France 324 direct Spessart climb flight level 280 turn right heading 090 reduce speed 250",
  };
  const outcome = validateOllamaClearanceJson(
    JSON.stringify({
      recognized: true,
      callsign: "afr324",
      targetFlightLevel: 28000,
      targetHeadingDeg: 90,
      turnDirection: "right",
      directFix: "Spessart",
      targetSpeedKt: 250,
      pilotReply: null,
    }),
    fullCompoundCtx,
  );

  assertEquals(outcome?.engine, "ollama");
  assertEquals(outcome?.command, {
    callsign: "AFR324",
    targetFlightLevel: 280,
    altitudeAction: "climb",
    targetHeadingDeg: 90,
    turnDirection: "right",
    directFix: "PSA",
    targetSpeedKt: 250,
  });
  // Accepted commands defer pilot readback text to KinematicExerciseSource
  assertEquals(outcome?.pilotText, undefined);

  // Standalone radar identification ("<callsign> identified")
  const identOutcome = validateOllamaClearanceJson(
    JSON.stringify({
      recognized: true,
      callsign: "DLH15X",
      identified: true,
      pilotReply: null,
    }),
    { ...BASE_CTX, text: "Lufthansa one five x-ray identified" },
  );
  assertEquals(identOutcome?.command, { callsign: "DLH15X", identified: true });

  // Radio / comm check ("<callsign> radio check")
  const radioOutcome = validateOllamaClearanceJson(
    JSON.stringify({
      recognized: true,
      callsign: "AFR324",
      radioCheck: true,
      pilotReply: null,
    }),
    { ...BASE_CTX, text: "Air France three two four radio check" },
  );
  assertEquals(radioOutcome?.command, { callsign: "AFR324", radioCheck: true });

  // VC-11: Unidentified aircraft rejects premature control clearance & strips hallucinated DCT during ident
  const unidentCtx: ClearanceParseContext = {
    ...BASE_CTX,
    text: "Lufthansa one five x-ray identified",
    aircraft: SAMPLE_AIRCRAFT.map((a) => ({ ...a, identified: false })),
  };
  const hallucinatedDctOnIdent = validateOllamaClearanceJson(
    JSON.stringify({
      recognized: true,
      callsign: "DLH15X",
      identified: true,
      directFix: "PSA",
      pilotReply: null,
    }),
    unidentCtx,
  );
  assertEquals(hallucinatedDctOnIdent?.command, {
    callsign: "DLH15X",
    identified: true,
  });

  const prematureClearance = validateOllamaClearanceJson(
    JSON.stringify({
      recognized: true,
      callsign: "AFR324",
      targetFlightLevel: 280,
      pilotReply: null,
    }),
    {
      ...unidentCtx,
      text: "Air France three two four climb flight level two eight zero",
    },
  );
  assertEquals(prematureClearance?.command, null);
  assertEquals(prematureClearance?.rejectedCallsign, "AFR324");
  assertEquals(
    prematureClearance?.pilotText,
    "Air France three two four, confirm identified?",
  );

  // Pseudo-pilot rejection keeps matched callsign and sanitized ICAO query
  const rejected = validateOllamaClearanceJson(
    JSON.stringify({
      recognized: false,
      callsign: "afr324",
      pilotReply:
        '  "Negative, we are at flight level two four zero, confirm descend flight level one eight zero, Air France three two four?"  ',
    }),
    BASE_CTX,
  );
  assertEquals(rejected?.command, null);
  assertEquals(rejected?.rejectedCallsign, "AFR324");
  assertEquals(
    rejected?.pilotText,
    "Negative, we are at flight level two four zero, confirm descend flight level one eight zero, Air France three two four?",
  );
});

Deno.test("Ollama NLU validator: rejects hallucinated callsigns, unknown fixes, and out-of-range values", () => {
  // Unknown callsign must be rejected
  const badCs = validateOllamaClearanceJson(
    JSON.stringify({
      recognized: true,
      callsign: "UAL999",
      targetFlightLevel: 280,
    }),
    BASE_CTX,
  );
  assertEquals(badCs?.command, null);

  // Unknown fix + out-of-range speed leaves zero valid instructions -> rejected
  const badFields = validateOllamaClearanceJson(
    JSON.stringify({
      recognized: true,
      callsign: "AFR324",
      directFix: "NONEXISTENT",
      targetSpeedKt: 950,
      targetFlightLevel: 999,
      targetHeadingDeg: 720,
    }),
    BASE_CTX,
  );
  assertEquals(badFields?.command, null);

  // Malformed JSON returns null
  assertEquals(validateOllamaClearanceJson("{not-json", BASE_CTX), null);
});

Deno.test("Ollama NLU anti-hallucination guardrails: Guard A (empty audio transcript) & Guard B (keep grounded fields, strip ungrounded)", () => {
  // Guard A: Audio mode rejects recognized=true when transcript is empty or too short
  const emptyAudio = validateOllamaClearanceJson(
    JSON.stringify({
      transcript: "",
      recognized: true,
      callsign: "AFR324",
      targetFlightLevel: 280,
      pilotReply: null,
    }),
    {
      aircraft: SAMPLE_AIRCRAFT,
      fixes: SAMPLE_FIXES,
      requireTranscript: true,
    },
  );
  assertEquals(emptyAudio?.command, null);
  assertEquals(
    emptyAudio?.pilotText,
    "Station calling Langen Radar, say again",
  );

  // Guard B (1b partial call): bare callsign + hesitant filler with hallucinated FL -> say again
  const hesitantAudio = validateOllamaClearanceJson(
    JSON.stringify({
      transcript: "Air France three two four, uh",
      recognized: true,
      callsign: "AFR324",
      targetFlightLevel: 280,
      pilotReply: null,
    }),
    {
      aircraft: SAMPLE_AIRCRAFT,
      fixes: SAMPLE_FIXES,
      requireTranscript: true,
    },
  );
  assertEquals(hesitantAudio?.command, null);
  assertEquals(hesitantAudio?.rejectedCallsign, "AFR324");
  assertEquals(
    hesitantAudio?.pilotText,
    "Air France three two four, say again",
  );

  // Guard B (keep grounded part!): valid ident + hallucinated DCT & speed on already-identified aircraft
  const partialGrounded = validateOllamaClearanceJson(
    JSON.stringify({
      transcript: "Lufthansa one five x-ray identified",
      recognized: true,
      callsign: "DLH15X",
      identified: true,
      directFix: "PSA",
      targetSpeedKt: 250,
      pilotReply: null,
    }),
    {
      aircraft: SAMPLE_AIRCRAFT,
      fixes: SAMPLE_FIXES,
      requireTranscript: true,
    },
  );
  assertEquals(partialGrounded?.command, {
    callsign: "DLH15X",
    identified: true,
  });

  // Guard B preserves STT homophone repairs when explicit action keywords are present
  const sttHomophoneGrounded = validateOllamaClearanceJson(
    JSON.stringify({
      recognized: true,
      callsign: "AFR324",
      directFix: "PSA",
      targetFlightLevel: 280,
      pilotReply: null,
    }),
    BASE_CTX,
  );
  assertEquals(sttHomophoneGrounded?.command, {
    callsign: "AFR324",
    directFix: "PSA",
    targetFlightLevel: 280,
    altitudeAction: "climb",
  });

  // Guard C (Audio transcript numeric grounding): Gemma transcribes
  // "descent flight level zero-eight-zero" cleanly but anchors JSON to 280 -> repaired to 80!
  const dlhClimbingHigh: AircraftState = {
    ...SAMPLE_AIRCRAFT[1],
    flightLevel: 220,
    targetFlightLevel: 280,
    verticalTrend: "climbing",
    verticalRateFpm: 1500,
    identified: true,
  };
  const anchoredFlRepair = validateOllamaClearanceJson(
    JSON.stringify({
      transcript: "Lufthansa 15 X-Ray descent flight level zero-eight-zero",
      recognized: true,
      callsign: "DLH15X",
      targetFlightLevel: 280,
      pilotReply: null,
    }),
    {
      aircraft: [SAMPLE_AIRCRAFT[0], dlhClimbingHigh],
      fixes: SAMPLE_FIXES,
      requireTranscript: true,
    },
  );
  assertEquals(anchoredFlRepair?.command, {
    callsign: "DLH15X",
    targetFlightLevel: 80,
    altitudeAction: "descend",
  });

  // Guard C also repairs leading-zero heading anchoring ("zero-three-zero" vs 330)
  const anchoredHdgRepair = validateOllamaClearanceJson(
    JSON.stringify({
      transcript: "Lufthansa one five x-ray turn right heading zero-three-zero",
      recognized: true,
      callsign: "DLH15X",
      targetHeadingDeg: 330,
      turnDirection: "right",
      pilotReply: null,
    }),
    {
      aircraft: [SAMPLE_AIRCRAFT[0], dlhClimbingHigh],
      fixes: SAMPLE_FIXES,
      requireTranscript: true,
    },
  );
  assertEquals(anchoredHdgRepair?.command, {
    callsign: "DLH15X",
    targetHeadingDeg: 30,
    turnDirection: "right",
  });

  // Guard D (Deterministic climb/descend contradiction): DLH15X climbing at FL060
  // ordered "descent flight level zero-eight-zero" must NEVER silently become a climb!
  const dlhClimbingLow: AircraftState = {
    ...SAMPLE_AIRCRAFT[1],
    flightLevel: 60,
    targetFlightLevel: 120,
    verticalTrend: "climbing",
    verticalRateFpm: 1500,
    identified: true,
  };
  const descendAboveCurrent = validateOllamaClearanceJson(
    JSON.stringify({
      transcript: "Lufthansa 15 X-Ray descent flight level zero-eight-zero",
      recognized: true,
      callsign: "DLH15X",
      targetFlightLevel: 80,
      pilotReply: null,
    }),
    {
      aircraft: [SAMPLE_AIRCRAFT[0], dlhClimbingLow],
      fixes: SAMPLE_FIXES,
      requireTranscript: true,
    },
  );
  assertEquals(descendAboveCurrent?.command, null);
  assertEquals(descendAboveCurrent?.rejectedCallsign, "DLH15X");
  assertEquals(
    descendAboveCurrent?.pilotText,
    "Negative, we are at flight level zero six zero, confirm climb flight level zero eight zero, Lufthansa one five x-ray?",
  );

  // Prompt hardening: separate audio vs text prompts, negative & leading-zero heading examples
  const textPrompt = buildSystemPrompt(false, "text");
  const audioPrompt = buildSystemPrompt(false, "audio");
  assertMatch(textPrompt, /When in doubt, DO NOT guess/i);
  assertMatch(textPrompt, /Air France three two four, uh/i);
  assertMatch(textPrompt, /zero three zero/i);
  assertMatch(audioPrompt, /Strict audio transcription/i);
  assertEquals(textPrompt.includes("Strict audio transcription"), false);

  // Layer 1 WAV speech-energy metric: separates speech burst from silence/hum
  const silent = new Float32Array(16_000); // 1s pure silence
  assertEquals(computeMaxFrameRms(silent, 16_000), 0);

  const hum = new Float32Array(16_000).fill(0.002); // quiet noise floor
  assertEquals(computeMaxFrameRms(hum, 16_000) < MIN_SPEECH_FRAME_RMS, true);

  // Short 100ms speech burst inside a 2-second clip still clears the threshold
  const shortSpeech = new Float32Array(32_000);
  for (let i = 10_000; i < 11_600; i++) {
    shortSpeech[i] = Math.sin((2 * Math.PI * 300 * i) / 16_000) * 0.12;
  }
  assertEquals(
    computeMaxFrameRms(shortSpeech, 16_000) > MIN_SPEECH_FRAME_RMS,
    true,
  );
});

Deno.test("Ollama NLU probe: detects installed model, audio capability, and missing/unreachable states", async () => {
  const okStatus = await probeOllamaAvailability(
    ENABLED_CONFIG,
    (input) => {
      const url = String(input);
      if (url.endsWith("/api/show")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              capabilities: ["completion", "vision", "audio", "tools"],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            models: [{ name: "gemma4:e4b" }, { name: "gemma4:latest" }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    },
  );
  assertEquals(okStatus.available, true);
  assertEquals(okStatus.audioCapable, true);
  assertEquals(okStatus.model, "gemma4:e4b");

  // Tagless "gemma4" matches "gemma4:latest" (text-only model without audio capability)
  const latestStatus = await probeOllamaAvailability(
    { ...ENABLED_CONFIG, model: "gemma4" },
    (input) => {
      const url = String(input);
      if (url.endsWith("/api/show")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ capabilities: ["completion"] }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({ models: [{ name: "gemma4:latest" }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    },
  );
  assertEquals(latestStatus.available, true);
  assertEquals(latestStatus.audioCapable, false);

  // Missing model
  const missingStatus = await probeOllamaAvailability(
    ENABLED_CONFIG,
    () =>
      Promise.resolve(
        new Response(
          JSON.stringify({ models: [{ name: "llama3:8b" }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
  );
  assertEquals(missingStatus.available, false);
  assertMatch(missingStatus.reason ?? "", /not found/i);

  // Unreachable daemon
  const downStatus = await probeOllamaAvailability(
    ENABLED_CONFIG,
    () => Promise.reject(new Error("connection refused")),
  );
  assertEquals(downStatus.available, false);
  assertMatch(downStatus.reason ?? "", /unreachable/i);
});

Deno.test("OllamaClearanceNlu: hybrid mode fast-paths exact text and uses Gemma 4 for speech & natural text", async () => {
  let fetchCount = 0;
  let lastRequestBody: Record<string, unknown> | null = null;

  const nlu = new OllamaClearanceNlu({
    config: ENABLED_CONFIG,
    fetchFn: (_input, init) => {
      fetchCount++;
      lastRequestBody = JSON.parse(String(init?.body ?? "{}")) as Record<
        string,
        unknown
      >;
      return Promise.resolve(
        new Response(
          JSON.stringify({
            message: {
              content: JSON.stringify({
                recognized: true,
                callsign: "AFR324",
                directFix: "PSA",
                targetFlightLevel: 280,
                pilotReadback:
                  "Proceeding direct Spessart, climbing flight level two eight zero, Air France three two four",
              }),
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    },
  });

  // 1. Compact text clearance -> deterministic fast-path, 0 Ollama calls
  const fastResult = await nlu.resolve({
    ...BASE_CTX,
    source: "text",
    text: "AFR324 FL280",
  });
  assertEquals(fastResult.engine, "deterministic");
  assertEquals(fastResult.command, {
    callsign: "AFR324",
    targetFlightLevel: 280,
  });
  assertEquals(fetchCount, 0);

  // 2. Noisy speech transcript -> calls Ollama with think:false + sector context
  const speechResult = await nlu.resolve(BASE_CTX);
  assertEquals(fetchCount, 1);
  assertEquals(speechResult.engine, "ollama");
  assertEquals(speechResult.command, {
    callsign: "AFR324",
    directFix: "PSA",
    targetFlightLevel: 280,
    altitudeAction: "climb",
  });
  assertEquals(lastRequestBody?.["model"], "gemma4:e4b");
  assertEquals(lastRequestBody?.["think"], false);
  assertEquals(lastRequestBody?.["stream"], false);
  const sentMessages = lastRequestBody?.["messages"] as
    | { content: string }[]
    | undefined;
  const userContent = sentMessages?.[1]?.content ?? "";
  // Sector block omits heading/speed/type to avoid numeric anchoring (e.g. HDG328 -> 330)
  assertMatch(userContent, /AFR324.*FL240/);
  assertEquals(userContent.includes("HDG115"), false);
  assertEquals(userContent.includes("320kt"), false);

  // 3. Natural conversational text that deterministic parser cannot parse -> escalates to Ollama
  const naturalTextResult = await nlu.resolve({
    ...BASE_CTX,
    source: "text",
    text: "Tell Air France 324 to head over to Spessart and go up to 280",
  });
  assertEquals(fetchCount, 2);
  assertEquals(naturalTextResult.engine, "ollama");
  assertEquals(naturalTextResult.command?.directFix, "PSA");
});

Deno.test("OllamaClearanceNlu: falls back to deterministic parser on HTTP error or timeout", async () => {
  const warnings: string[] = [];

  const nlu = new OllamaClearanceNlu({
    config: { ...ENABLED_CONFIG, timeoutMs: 500 },
    onWarn: (m) => warnings.push(m),
    fetchFn: () =>
      Promise.resolve(new Response("Service error", { status: 503 })),
  });

  const result = await nlu.resolve({
    ...BASE_CTX,
    source: "speech",
    text: "Air France three two four climb flight level two eight zero",
  });

  assertEquals(result.engine, "deterministic");
  assertEquals(result.command, {
    callsign: "AFR324",
    targetFlightLevel: 280,
    altitudeAction: "climb",
  });
  assertEquals(warnings.length, 1);
});

Deno.test("OllamaClearanceNlu: honors pseudo-pilot ICAO rejections and injects strict ICAO prompt when enabled", async () => {
  let capturedSystemPrompt = "";

  const nlu = new OllamaClearanceNlu({
    config: { ...ENABLED_CONFIG, strictIcao: true },
    fetchFn: (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        messages?: { role: string; content: string }[];
      };
      capturedSystemPrompt = body.messages?.[0]?.content ?? "";
      return Promise.resolve(
        new Response(
          JSON.stringify({
            message: {
              content: JSON.stringify({
                recognized: false,
                callsign: "AFR324",
                pilotReply:
                  "Negative, we are at flight level two four zero, confirm descend flight level one eight zero, Air France three two four?",
              }),
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    },
  });

  // Even though parseAtcClearance would syntactically parse "climb flight level 180",
  // the pseudo-pilot's ICAO climb/descend contradiction rejection must be honored.
  const outcome = await nlu.resolve({
    ...BASE_CTX,
    source: "speech",
    text: "Air France three two four climb flight level one eight zero",
  });

  assertEquals(outcome.engine, "ollama");
  assertEquals(outcome.command, null);
  assertEquals(outcome.rejectedCallsign, "AFR324");
  assertMatch(
    outcome.pilotText ?? "",
    /confirm descend flight level one eight zero/i,
  );
  assertMatch(capturedSystemPrompt, /STRICT ICAO PHRASEOLOGY MODE/i);
  assertEquals(
    buildSystemPrompt(false).includes("STRICT ICAO PHRASEOLOGY MODE"),
    false,
  );
});

Deno.test("SimulationSession: applies async AI clearance and guards against stale response after terminate", async () => {
  const loader = await ExerciseLoader.loadFromDisk();
  const sent: ServerMessage[] = [];
  const logs: ClearanceLogEntry[] = [];

  let releaseSecondCall: () => void = () => {};
  let callIndex = 0;

  const session = new SimulationSession({
    sessionId: "test-ai-session",
    loader,
    tickBaseMs: 5000,
    loadDelayMs: 0,
    onSend: (msg) => sent.push(msg),
    onClearanceLog: (entry) => logs.push(entry),
    resolveClearance: async (ctx) => {
      callIndex++;
      if (callIndex === 1) {
        return {
          command: { callsign: "AFR324", identified: true },
          engine: "deterministic",
        };
      }
      if (callIndex === 2) {
        assertEquals(ctx.fixes.some((f) => f.id === "PSA"), true);
        return {
          command: {
            callsign: "AFR324",
            directFix: "PSA",
            targetFlightLevel: 280,
          },
          pilotText:
            "Direct Spessart, climbing flight level two eight zero, Air France three two four",
          engine: "ollama",
        };
      }
      await new Promise<void>((resolve) => {
        releaseSecondCall = resolve;
      });
      return {
        command: { callsign: "AFR324", targetFlightLevel: 300 },
        pilotText: "Should not be delivered after terminate",
        engine: "ollama",
      };
    },
  });

  try {
    session.handleMessage(
      createMessage("sim:load", {
        exerciseId: "SEAM09_LANGEN_BASIC",
        voiceModel: "en-US",
      }),
    );
    await new Promise((r) => setTimeout(r, 15));
    session.handleMessage(createMessage("sim:start", {}));

    // 1. Complete initial contact with AFR324, then async clearance succeeds
    session.handleMessage(
      createMessage("voice:clearance", {
        text: "AFR324 identified",
        source: "text",
        voiceModel: "en-US",
      }),
    );
    await new Promise((r) => setTimeout(r, 15));

    session.handleMessage(
      createMessage("voice:clearance", {
        text: "Air France 3 24 direct special climb to 80",
        source: "speech",
        voiceModel: "en-US",
      }),
    );
    await new Promise((r) => setTimeout(r, 15));

    const readbacks = sent.filter((m) => m.type === "voice:readback");
    assertEquals(readbacks.length, 2);
    if (readbacks[1].type === "voice:readback") {
      assertEquals(readbacks[1].payload.accepted, true);
      assertEquals(readbacks[1].payload.callsign, "AFR324");
      assertEquals(readbacks[1].payload.commandSummary, "FL280, DCT PSA");
      assertEquals(
        readbacks[1].payload.pilotText,
        "Direct Spessart, climbing flight level two eight zero, Air France three two four",
      );
    }

    // 2. Third async clearance in flight when session terminates -> must be ignored
    session.handleMessage(
      createMessage("voice:clearance", {
        text: "Air France 324 climb 300",
        source: "speech",
        voiceModel: "en-US",
      }),
    );
    session.handleMessage(createMessage("sim:terminate", {}));
    releaseSecondCall();
    await new Promise((r) => setTimeout(r, 15));

    const finalReadbacks = sent.filter((m) => m.type === "voice:readback");
    assertEquals(finalReadbacks.length, 2);

    // 3. Conversation log recorded only the completed turns
    assertEquals(logs.length, 2);
    assertEquals(logs[1].source, "speech");
    assertEquals(
      logs[1].inputText,
      "Air France 3 24 direct special climb to 80",
    );
    assertEquals(logs[1].engine, "ollama");
    assertEquals(logs[1].result.accepted, true);
    assertEquals(
      logs[1].result.pilotText,
      "Direct Spessart, climbing flight level two eight zero, Air France three two four",
    );
  } finally {
    session.dispose();
  }
});

Deno.test("WAV encoder + OllamaClearanceNlu.resolveAudio + SimulationSession voice:audio round-trip", async () => {
  // 1. Verify WAV header & downsampling
  const src = new Float32Array(480); // 10ms @ 48 kHz
  for (let i = 0; i < src.length; i++) {
    src[i] = Math.sin((2 * Math.PI * 440 * i) / 48_000) * 0.5;
  }
  const down = downsampleFloat32(src, 48_000, 16_000);
  assertEquals(down.length, 160);
  const wav = encodePcm16MonoWav(down, 16_000);
  assertEquals(wav.byteLength, 44 + 160 * 2);
  const header = new TextDecoder().decode(wav.subarray(0, 4));
  const wave = new TextDecoder().decode(wav.subarray(8, 12));
  assertEquals(header, "RIFF");
  assertEquals(wave, "WAVE");
  const wavBase64 = uint8ArrayToBase64(wav);

  // 2. Verify OllamaClearanceNlu.resolveAudio hits /v1/chat/completions with input_audio
  let capturedUrl = "";
  let capturedFormat = "";
  const nlu = new OllamaClearanceNlu({
    config: ENABLED_CONFIG,
    fetchFn: (input, init) => {
      capturedUrl = String(input);
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        messages: {
          content: unknown;
        }[];
      };
      const userParts = body.messages[1].content as {
        type: string;
        input_audio?: { format: string; data: string };
      }[];
      capturedFormat = userParts[1]?.input_audio?.format ?? "";
      return Promise.resolve(
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    transcript: "Air France 324 climb flight level 280",
                    recognized: true,
                    callsign: "AFR324",
                    targetFlightLevel: 280,
                    pilotReply: null,
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    },
  });

  // 3. End-to-end through SimulationSession voice:audio
  const loader = await ExerciseLoader.loadFromDisk();
  const sent: ServerMessage[] = [];
  const logs: ClearanceLogEntry[] = [];
  const session = new SimulationSession({
    sessionId: "test-audio-session",
    loader,
    tickBaseMs: 5000,
    loadDelayMs: 0,
    onSend: (msg) => sent.push(msg),
    resolveAudioClearance: (ctx) => nlu.resolveAudio(ctx),
    onClearanceLog: (entry) => logs.push(entry),
  });

  try {
    session.handleMessage(
      createMessage("sim:load", {
        exerciseId: "SEAM09_LANGEN_BASIC",
        voiceModel: "en-US",
      }),
    );
    await new Promise((r) => setTimeout(r, 15));
    session.handleMessage(createMessage("sim:start", {}));

    // Establish initial contact for AFR324 before issuing audio climb clearance
    session.handleMessage(
      createMessage("voice:clearance", {
        text: "AFR324 identified",
        source: "text",
        voiceModel: "en-US",
      }),
    );
    await new Promise((r) => setTimeout(r, 15));

    session.handleMessage(
      createMessage("voice:audio", {
        audioBase64: wavBase64,
        format: "wav",
        voiceModel: "en-US",
      }),
    );
    await new Promise((r) => setTimeout(r, 15));

    assertEquals(capturedUrl, "http://127.0.0.1:11434/v1/chat/completions");
    assertEquals(capturedFormat, "wav");

    const readbacks = sent.filter((m) => m.type === "voice:readback");
    assertEquals(readbacks.length, 2);
    if (readbacks[1].type === "voice:readback") {
      assertEquals(readbacks[1].payload.accepted, true);
      assertEquals(readbacks[1].payload.callsign, "AFR324");
      assertEquals(
        readbacks[1].payload.transcript,
        "Air France 324 climb flight level 280",
      );
      assertMatch(
        readbacks[1].payload.pilotText,
        /Climbing flight level two eight zero, Air France three two four/i,
      );
    }

    assertEquals(logs.length, 1);
    assertEquals(logs[0].source, "ai-audio");
    assertEquals(logs[0].inputText, "Air France 324 climb flight level 280");
  } finally {
    session.dispose();
  }
});
