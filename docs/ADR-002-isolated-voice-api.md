# ADR-002: Isolated ATC Voice Recognition & Pilot Response API (HTTP + WebSocket)

- **Status**: Proposed (Design Aligned — Awaiting Implementation Go-Ahead)
- **Date**: 2026-12-08
- **Context**: Separating ATC voice recognition (STT + NLU), clearance validation, and ICAO Doc 4444 pilot readback generation from the synthetic radar display and 1 Hz kinematic simulation engine.
- **Related**: [`docs/ARCHITECTURE.md`](./ARCHITECTURE.md), [`docs/VIBE_CODING_EXTENSIONS.md`](./VIBE_CODING_EXTENSIONS.md) (`VC-04`–`VC-14`, `TODO-01`), [`docs/AUDIO_RECOGNITION_IMPROVEMENT.md`](./AUDIO_RECOGNITION_IMPROVEMENT.md)

---

## 1. Problem Statement & Current Coupling

The core speech/NLU modules (`server/ai/ollama-nlu.ts`, `shared/clearance-parser.ts`) and browser audio subsystem (`client/audio/sim-audio.ts`, `client/audio/wav-encoder.ts`, `client/audio/conversation-tracker.ts`) already have **zero dependency** on the HTML5 radar canvas, stereographic projection, or XML map renderer.

However, four concrete coupling seams currently prevent using voice recognition & pilot response as an independent entity for standalone R/T training tools or automated regression testing:

1. **Single multiplexed WebSocket (`/ws`)**: `shared/protocol.ts` and `server/ws-gateway.ts` bind `voice:clearance`, `voice:audio`, and `voice:readback` 1:1 to a `SimulationSession`. Voice cannot be exercised without connecting `/ws`, loading an exercise, and running the 1 Hz simulation loop.
2. **GET-only HTTP server**: `server/http-server.ts` rejects `POST` (`405 Method Not Allowed`), so there is no stateless HTTP endpoint to evaluate a `.wav` audio clip or transcript directly from CI tests, scripts, or external tools.
3. **ICAO pilot readbacks are coupled to physics mutation**: `KinematicExerciseSource.applyClearance()` (`server/sim/kinematics.ts`) mixes aircraft state mutation (`ac.targetAltitudeFt = ...`, `ac.verticalTrend = ...`) with clearance validation (initial-contact guard, climb/descend direction check, parameter bounds, fix resolution) and ICAO readback phrasing (`"Descending flight level zero eight zero, Lufthansa one five x-ray"`).
4. **Wide radar DTOs passed to NLU**: `ClearanceParseContext` currently accepts full `AircraftState[]` (including `lat`, `lon`, `headingDeg`, `history[]`) and `MapFixElement[]` (with projected Cartesian `pos`), even though `buildSectorPromptBlock()` only uses `{ callsign, spokenCallsign, flightLevel, identified }` and `{ id, name }`.

---

## 2. Agreed Architectural Decisions

| Area | Decision | Rationale |
| :--- | :--- | :--- |
| **Deployment Mode** | **Dual-mode**: mounted inside the existing server (`/api/voice/*`, `/ws/voice`) **and** runnable standalone via its own entry point (`server/voice/main.ts`, `deno task voice`) | Preserves single-command local startup (`deno task start`) while enabling independent deployment, scaling, and CI test execution on its own port. |
| **Radar Integration** | Radar browser client keeps its single `/ws` connection. `SimulationSession` delegates to `VoiceService` in-process by default, with optional `VOICE_API_URL` env var to forward to an external standalone Voice server | Zero latency and zero breaking change for the radar UI, while cleanly exercising the exact same Voice API boundary when deployed separately. |
| **API Responsibility** | **Recognition + Pilot Response**: extract a pure ICAO clearance evaluator & readback composer shared by `VoiceService` and `KinematicExerciseSource` | Standalone training tools and automated tests receive the exact same `accepted`, `commandSummary`, and ICAO `pilotText` readbacks/rejections as the live radar without running 1 Hz kinematics. |
| **Context DTOs** | Narrow, radar-agnostic `VoiceAircraftContext` and `VoiceFixContext` | Eliminates all geo, projection, and display dependencies from the Voice API contract. |
| **`/ws/voice` Statefulness** | **Optional lightweight state progression** (`applyStateUpdates: true` by default, configurable in `voice:context`) | Accepted clearances automatically update the session's aircraft snapshot (`identified`, `flightLevel`, `groundSpeedKt`) for multi-turn voice drills, while callers can disable it or push new `voice:context` snapshots anytime. |
| **Audio Transport** | HTTP supports both **JSON (`audioBase64`)** and **`multipart/form-data`** (`.wav` file + `context` JSON). `/ws/voice` supports both **JSON (`voice:audio`)** and **raw binary WAV frames** | Ergonomic for both browser/JS API clients and terminal/CI tooling (`curl -F audio=@clip.wav ...`), and avoids ~33% base64 overhead on binary WebSocket frames. |

---

## 3. Target Component Architecture

```mermaid
flowchart LR
  subgraph Callers
    RadarUI["Radar Browser Client\n(Single /ws)"]
    DrillUI["Future Voice-Only R/T Trainer\n(/ws/voice)"]
    Tests["Automated Audio/Text Tests & CLI\n(HTTP POST /api/voice/*)"]
  end

  subgraph RadarServer["Radar & Simulation Server (server/main.ts)"]
    WsSim["/ws Gateway\nSimulationSession"]
    Kin["KinematicExerciseSource\n(1 Hz Physics)"]
  end

  subgraph VoiceSubsystem["Isolated Voice Service (server/voice/*)"]
    VoiceHttp["HTTP Router\n/api/voice/*"]
    VoiceWs["WS Gateway\n/ws/voice"]
    VoiceSvc["VoiceService\n(STT + NLU + Guardrails + Evaluator)"]
    Eval["Pure ICAO Evaluator &\nReadback Composer"]
    Ollama["OllamaClearanceNlu\n(Optional Gemma 4)"]
    Det["Deterministic Parser\n(shared/clearance-parser.ts)"]
  end

  RadarUI <--> WsSim
  WsSim -->|"in-process OR VOICE_API_URL"| VoiceSvc
  WsSim -->|"apply accepted ClearanceCommand"| Kin
  Kin -.->|"reuses"| Eval

  DrillUI <--> VoiceWs
  Tests --> VoiceHttp
  VoiceHttp --> VoiceSvc
  VoiceWs --> VoiceSvc
  VoiceSvc --> Ollama
  VoiceSvc --> Det
  VoiceSvc --> Eval
```

### Proposed Module Layout

```text
shared/
├── voice-protocol.ts        # Narrow Voice DTOs + /ws/voice message envelopes & runtime validators
└── clearance-parser.ts      # Deterministic ICAO parser + spoken altitude/heading extractors

server/
├── voice/
│   ├── evaluator.ts         # Pure ICAO clearance validation & pilot readback composer (shared with kinematics)
│   ├── voice-service.ts     # Core VoiceService (in-process engine: Ollama + deterministic + Guard A-D + evaluator)
│   ├── remote-client.ts     # Optional HTTP adapter used by SimulationSession when VOICE_API_URL is set
│   ├── http-routes.ts       # /api/voice/health, /api/voice/clearance, /api/voice/audio (JSON + multipart)
│   ├── ws-gateway.ts        # /ws/voice WebSocket handler (JSON + binary WAV + optional state progression)
│   └── main.ts              # Standalone Deno entry point (`deno task voice`, PORT / VOICE_PORT)
├── sim/
│   ├── kinematics.ts        # Physics engine; delegates validation & readback phrasing to server/voice/evaluator.ts
│   └── session.ts           # Delegates voice:clearance / voice:audio to VoiceService (or RemoteVoiceClient)
├── http-server.ts           # Mounts /api/voice/* and /ws/voice alongside existing radar routes
└── main.ts                  # Wires shared VoiceService instance into both SimulationSession and /api/voice/* + /ws/voice
```

---

## 4. Interface Contracts

### 4.1 Minimal Domain DTOs (`shared/voice-protocol.ts`)

```ts
export interface VoiceAircraftContext {
  readonly callsign: string;
  readonly spokenCallsign: string;
  readonly flightLevel: number;
  readonly identified?: boolean;
  readonly groundSpeedKt?: number;
}

export interface VoiceFixContext {
  readonly id: string;
  readonly name: string;
}

export interface VoiceContext {
  readonly aircraft: readonly VoiceAircraftContext[];
  readonly fixes: readonly VoiceFixContext[];
}

export interface VoiceClearanceRequest extends VoiceContext {
  readonly text: string;
  readonly source?: "speech" | "text";
  readonly strictIcao?: boolean;
}

export interface VoiceAudioRequest extends VoiceContext {
  readonly audioBase64: string;
  readonly format: "wav";
  readonly strictIcao?: boolean;
}

export interface VoiceEvaluationResult {
  readonly accepted: boolean;
  readonly callsign: string | null;
  readonly command: ClearanceCommand | null;
  readonly commandSummary?: string;
  readonly pilotText: string;
  readonly transcript?: string;
  readonly engine: "deterministic" | "ollama";
  readonly durationMs: number;
  readonly rawResponse?: string;
}
```

> **Compatibility note**: Full `AircraftState` and `MapFixElement` objects are structural supersets of `VoiceAircraftContext` and `VoiceFixContext`, so `SimulationSession` can pass its live snapshots directly with zero adapter boilerplate.

---

### 4.2 Pure ICAO Evaluator & Readback Composer (`server/voice/evaluator.ts`)

Extracts the non-physics logic currently inside `KinematicExerciseSource.applyClearance()` into a pure function:

```ts
export function evaluateClearance(
  cmd: ClearanceCommand,
  context: VoiceContext,
): ClearanceResult;
```

Responsibilities shared identically between standalone `VoiceService` and `KinematicExerciseSource`:
1. Active callsign lookup (`"Station calling, say again"` if missing).
2. Non-empty instruction check (`"<spokenCallsign>, say again"`).
3. Initial-contact rule (`VC-11`): if `aircraft.identified === false`, reject control clearances with `"<spokenCallsign>, confirm identified?"`, and only allow `IDENT` / `RADIO CHECK`.
4. Parameter validation:
   - Flight level bounds `[0, 600]` + explicit `altitudeAction` contradiction guard (`climb` below current FL / `descend` above current FL → `"Negative, we are at flight level ..., confirm ..."`).
   - Heading bounds `[0, 360]`.
   - Speed bounds `[120, 600]`.
   - Direct-to-fix resolution against `context.fixes` (`id` or `name`).
5. Authentic ICAO pilot readback & concise `commandSummary` generation (`"IDENT"`, `"FL080"`, `"HDG 030"`, `"DCT PSA"`, `"SPD 250"`).

`KinematicExerciseSource.applyClearance(cmd)` calls `evaluateClearance(cmd, ...)` first; only when `accepted === true` does it mutate aircraft kinematics (`targetAltitudeFt`, `targetHeadingDeg`, `directFix`, `targetSpeedKt`, `identified`).

---

### 4.3 HTTP API (`/api/voice/*`)

All endpoints return `application/json; charset=utf-8` with `cache-control: no-store`.

#### `GET /api/voice/health`
Returns service readiness and active AI backend capabilities:
```json
{
  "ok": true,
  "service": "atc-voice-api",
  "aiBackend": {
    "available": true,
    "audioCapable": true,
    "model": "gemma4:e2b-mlx",
    "mode": "hybrid",
    "strictIcao": false
  }
}
```

#### `POST /api/voice/clearance`
Stateless text/transcript clearance evaluation.
- **Request (`application/json`)**: `VoiceClearanceRequest`
- **Response (`200 OK`)**: `VoiceEvaluationResult`
- **Errors**: `400 Bad Request` on invalid JSON or schema validation failure; `413 Payload Too Large` on oversized bodies.

Example:
```bash
curl -sS http://127.0.0.1:8080/api/voice/clearance \
  -H 'content-type: application/json' \
  -d '{
    "text": "Lufthansa one five x-ray descent flight level zero-eight-zero",
    "source": "speech",
    "aircraft": [
      { "callsign": "DLH15X", "spokenCallsign": "Lufthansa one five x-ray", "flightLevel": 220, "identified": true }
    ],
    "fixes": [{ "id": "PSA", "name": "SPESSART" }]
  }'
```

#### `POST /api/voice/audio`
Stateless WAV audio transcription + clearance extraction + ICAO pilot response.
Supports **two** content types:
1. **`application/json`**: `VoiceAudioRequest` (`audioBase64` capped at `6_000_000` chars, matching existing protocol limit).
2. **`multipart/form-data`**:
   - `audio`: raw `.wav` binary file (`<= 4.5 MB`)
   - `context`: JSON string `{ "aircraft": [...], "fixes": [...], "strictIcao"?: boolean }`

- **Response (`200 OK`)**: `VoiceEvaluationResult` (including verbatim `transcript`).
- **Errors**: `400 Bad Request` (missing audio/context or unsupported format), `413 Payload Too Large`, `503 Service Unavailable` if local AI audio STT is unavailable.

Example (`multipart/form-data`):
```bash
curl -sS http://127.0.0.1:8080/api/voice/audio \
  -F 'audio=@tests/fixtures/dlh15x-descend-080.wav' \
  -F 'context={"aircraft":[{"callsign":"DLH15X","spokenCallsign":"Lufthansa one five x-ray","flightLevel":220,"identified":true}],"fixes":[{"id":"PSA","name":"SPESSART"}]}'
```

---

### 4.4 Dedicated WebSocket API (`/ws/voice`)

Uses the same versioned envelope shape (`{ version: 1, type, timestamp, payload }`) as `shared/protocol.ts`, defined in `shared/voice-protocol.ts`.

#### Client → Server Messages

| Type / Frame | Payload | Purpose |
| :--- | :--- | :--- |
| `voice:context` | `{ aircraft, fixes, applyStateUpdates?: boolean, strictIcao?: boolean }` | Set or replace the active aircraft & fixes context for this socket. `applyStateUpdates` defaults to `true`. |
| `voice:clearance` | `{ text, source: "speech" \| "text", requestId?: string }` | Evaluate a text/STT clearance against the socket's active context. |
| `voice:audio` | `{ audioBase64, format: "wav", requestId?: string }` | Evaluate a base64 WAV clip against the socket's active context. |
| **Binary WS frame** | Raw `ArrayBuffer` (16 kHz mono PCM16 WAV bytes, `<= 4.5 MB`) | Zero-base64-overhead audio transmission evaluated against the socket's active context. |

#### Server → Client Messages

| Type | Payload | Purpose |
| :--- | :--- | :--- |
| `voice:welcome` | `{ sessionId, aiBackend, defaults }` | Sent immediately on socket open. |
| `voice:state` | `{ aircraft, fixes, applyStateUpdates, strictIcao }` | Emitted after `voice:context` and after any accepted clearance mutates session state (when `applyStateUpdates: true`). |
| `voice:readback` | `VoiceEvaluationResult & { requestId?: string }` | Result of `voice:clearance`, `voice:audio`, or a binary WAV frame. |
| `voice:notice` | `{ level: "info" \| "warn" \| "error", text }` | Protocol validation errors or backend notices. |

#### Lightweight State Progression (`applyStateUpdates: true`)
When `applyStateUpdates` is enabled on `/ws/voice` and a clearance is accepted:
- `command.identified === true` → sets `ac.identified = true`
- `command.targetFlightLevel !== undefined` → updates `ac.flightLevel = command.targetFlightLevel`
- `command.targetSpeedKt !== undefined` → updates `ac.groundSpeedKt = command.targetSpeedKt`

This allows realistic multi-turn R/T drills (`check-in → identified → descend FL080 → climb FL180`) on `/ws/voice` without needing a radar simulator. External simulators pushing their own truth simply set `applyStateUpdates: false`.

---

## 5. Integration with Existing Radar Server & Standalone Mode

### Mounted Mode (Default — `deno task start`)
- `server/main.ts` constructs a single `VoiceService` instance (wired with `OllamaClearanceNlu` when available + deterministic fallback + `onClearanceLog`).
- `createHttpHandler` mounts `/api/voice/*` and `/ws/voice` on the same HTTP server alongside `/`, `/api/config`, `/api/maps/*`, `/api/exercises`, and `/ws`.
- `SimulationSession` calls `VoiceService` directly in-process (zero network hop).

### Standalone Mode (`deno task voice`)
- `server/voice/main.ts` starts an HTTP + WebSocket server exposing only `/api/voice/*` and `/ws/voice` (default `VOICE_PORT=8081`, `HOST=127.0.0.1`).
- Optional `VOICE_API_URL` env var on `server/main.ts` (e.g. `VOICE_API_URL=http://127.0.0.1:8081`):
  - `server/main.ts` creates a `RemoteVoiceClient` backed by `POST ${VOICE_API_URL}/api/voice/clearance` and `POST ${VOICE_API_URL}/api/voice/audio`, and probes `GET ${VOICE_API_URL}/api/voice/health` for startup `aiBackend` info.
  - `SimulationSession` uses the exact same `VoiceResolver` interface regardless of whether it's local or remote.
  - Radar browser clients remain completely unaffected.

---

## 6. Synergy with `TODO-01` (Dedicated Fix & Airline R/T Config Lists)

Once `TODO-01` introduces external airline telephony (`DLH ↔ Lufthansa`) and fix pronunciation/alias config files (`PSA ↔ Spessart / "special"`):
- Those dictionaries live inside `server/voice/` (loaded once at startup and exposed in `/api/voice/health`).
- Both the radar app and every standalone training tool / automated test immediately inherit updated R/T dictionaries without code duplication.

---

## 7. Automated Testing & Audio Regression Benefits

Isolating `VoiceService` unlocks three layers of fast, deterministic testing:
1. **Pure Evaluator Unit Tests** (`tests/voice_evaluator_test.ts`): Verifies identification guards, climb/descend contradictions, bounds, fix lookup, and readback phrasing without instantiating `KinematicExerciseSource` or stepping ticks.
2. **HTTP & `/ws/voice` Contract Tests** (`tests/voice_api_test.ts`): Tests `POST /api/voice/clearance`, `POST /api/voice/audio` (JSON + `multipart/form-data`), `/ws/voice` JSON + binary WAV frames, and multi-turn `applyStateUpdates` progression directly against handler functions (works inside restricted sandboxes without binding a TCP socket, plus live loopback integration tests).
3. **Offline WAV Regression Harness** (future `deno task bench:voice`): Loops over a directory of recorded `.wav` test cases + expected JSON outcomes against `POST /api/voice/audio`, scoring transcription accuracy, leading-zero accuracy, and anti-hallucination precision across Gemma model versions (`gemma4:e2b-mlx` vs `gemma4:e4b`).

---

## 8. Phased Implementation Plan

1. **Phase 1 — Pure Evaluator & Narrow DTOs**:
   - Create `shared/voice-protocol.ts` and `server/voice/evaluator.ts`.
   - Refactor `KinematicExerciseSource.applyClearance()` to delegate validation & readback generation to `evaluateClearance()`.
   - Narrow `OllamaClearanceNlu` input types to `VoiceAircraftContext` / `VoiceFixContext`.
2. **Phase 2 — `VoiceService` & `SimulationSession` Integration**:
   - Create `server/voice/voice-service.ts` unifying Ollama text/audio NLU, deterministic fallback, guardrails, and `evaluateClearance()`.
   - Refactor `SimulationSession` to consume `VoiceService` via a minimal interface (preserving all existing `/ws` tests and CLI logging).
3. **Phase 3 — HTTP & `/ws/voice` Endpoints + Standalone Entry Point**:
   - Implement `server/voice/http-routes.ts` (`/api/voice/health`, `/api/voice/clearance`, `/api/voice/audio` JSON + multipart) and `server/voice/ws-gateway.ts` (`/ws/voice` JSON + binary WAV + optional state progression).
   - Mount in `server/http-server.ts` / `server/main.ts` and add `server/voice/main.ts` + `deno task voice`.
   - Add `server/voice/remote-client.ts` for optional `VOICE_API_URL` forwarding.
4. **Phase 4 — Verification & Docs**:
   - Add `tests/voice_evaluator_test.ts` and `tests/voice_api_test.ts`.
   - Update `docs/VIBE_CODING_EXTENSIONS.md` and `README.md`.
