# Post-Baseline & Vibe-Coded Extensions

**Baseline Specification**: [`docs/ARCHITECTURE.md`](./ARCHITECTURE.md) &
[`docs/IMPLEMENTATION_PLAN.md`](./IMPLEMENTATION_PLAN.md) (Phases 1–6, derived
from `Master's Thesis.pdf`)  
**Scope of This Document**: Captures every requirement, UX refinement, and
capability added **after / beyond** the initial Phase 1–6 thesis implementation
plan during interactive testing and vibe coding, so the baseline thesis
implementation and iterative extensions remain clearly separated.

---

## 1. Baseline vs. Vibe-Coded Boundary

| Track                                | Scope                                                                                                                                        | Reference                                                            |
| :----------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------- |
| **Initial Implementation (Ph. 1–6)** | DMS & Snyder stereographic projection, XML map parser, dual-canvas SDD, Supervisor FSM, kinematic + offline ADS-B replay, browser STT/TTS/Keep/Play, deterministic ICAO parser, manual label deconflicting, Level Bands, layers, tests & docs. | [`ARCHITECTURE.md`](./ARCHITECTURE.md), [`IMPLEMENTATION_PLAN.md`](./IMPLEMENTATION_PLAN.md) |
| **Vibe-Coded Extensions (`VC-01`–`VC-19`)** | Real-time OpenSky ADS-B feed, local Ollama/Gemma 4 NLU & native audio STT, ICAO pseudo-pilot & strict mode, DFS identification, initial-contact guard & radio-check phraseology, floating cheat sheet, configurable PTT release tail (`config.json`), optional advanced client-side conversation tracking, 3-layer anti-hallucination guardrails, floating chat-style radio conversation log, system-aware aerospace daylight theme with manual override toggle, full-bleed `z-index: 0` radar canvas with frosted-glass floating chrome, dedicated floating Map Layers window, auto-connect on initial page load, and UX refinements discovered during live radio/radar testing. | This document |

> **Design Invariant**: Every extension preserves the baseline's **zero-plugin,
> zero-external-bundler, offline-capable** architecture. Local AI (Ollama /
> Gemma 4) and live OpenSky feeds are 100% optional and automatically degrade to
> the deterministic baseline.

---

## 2. At a Glance (`VC-01` – `VC-19`)

- **`VC-01`**: Keep VRR speech transcripts out of the manual fallback text input
- **`VC-02`**: Realistic staggered pilot check-ins (entering flights only)
- **`VC-03`**: Live OpenSky Network ADS-B monitoring pseudo-exercise (`ADSB_EDDF_LIVE`)
- **`VC-04`**: Optional local AI NLU adapter (Ollama + Gemma 4, hybrid fast-path + fallback)
- **`VC-05`**: Command-line AI conversation logging
- **`VC-06`**: ICAO Doc 4444 pseudo-pilot persona & optional `OLLAMA_STRICT_ICAO=true` mode
- **`VC-07`**: Early microphone permission request on full page load
- **`VC-08`**: Draggable floating ICAO Doc 4444 phraseology cheat sheet (`h` / `?` + toolbar button)
- **`VC-09`**: Optional native Gemma 4 multimodal audio STT + UI STT selector & mode/model badge
- **`VC-10`**: DFS radar identification (`identified` / `radar contact`) & radio/comm check phraseology
- **`VC-11`**: Reject control clearances before initial contact (radar identification) & eliminate route-echo hallucinations
- **`VC-12`**: Configurable client-side PTT release delay (`100 ms` default, `0–2000 ms`) to prevent trailing-syllable clipping
- **`VC-13`**: Optional **Advanced client side conversation tracking** UI toggle to postpone initial radio contacts while the trainee is talking or mid-exchange
- **`VC-14`**: 3-layer anti-hallucination pipeline (client silence gate + conservative Gemma prompt + transcript & action-keyword grounding)
- **`VC-15`**: Floating chat-style **Radio Conversations** window (`c` hotkey / **Radio Log** toolbar button)
- **`VC-16`**: Cool aerospace daylight theme derived from dark mode, synced to OS `prefers-color-scheme` with manual override toggle
- **`VC-17`**: Full-viewport `z-index: 0` radar canvas with semi-transparent blurred floating toolbar & footer and dynamic HUD safe insets
- **`VC-18`**: Dedicated draggable floating **Map Layers** window (`l` hotkey / footer **Layers** button with active count badge)
- **`VC-19`**: Automatic WebSocket connection to the ATC Simulation Server on initial page load

---

## 3. Detailed Requirements Catalog (`VC-01` – `VC-19`)

### `VC-01` — Keep VRR Speech Transcripts Out of Fallback Text Input
- **Motivation**: Pre-filling recognized Push-to-Talk transcripts into the manual
  `#command-input` field cluttered the fallback box and conflicted with manual
  typing.
- **Behavior**: Spoken VRR transcripts are logged exclusively to the Message
  Line (`ATC (Voice): ...`) and never written into `#command-input`.
- **Files**: `client/main.ts`, `client/ui/message-line.ts`.

---

### `VC-02` — Realistic Staggered Initial Pilot Check-Ins
- **Motivation**: Having every aircraft in an exercise call in simultaneously at
  `t = 0–5s` created unrealistic radio congestion and queued TTS lockouts.
- **Behavior**: Only newly entering flights initiate frequency check-ins at
  staggered intervals (`t = 4s, 28s, 55–56s, 85–88s`), while aircraft already
  established inside the sector remain silent until addressed.
- **Files**: `exercises/seam09-langen-basic.json`,
  `exercises/seam12-conflict-descent.json`.

---

### `VC-03` — Live OpenSky Network ADS-B Pseudo-Exercise (`ADSB_EDDF_LIVE`)
- **Motivation**: Extend the thesis's ADS-B replay concept (Ch. 13, fn. 36) to
  display real live traffic around Frankfurt/Langen (`EDDF`/`EDGG`).
- **Behavior**:
  - Polls OpenSky Network `GET /api/states/all` for bounding box
    `48.9–51.2°N, 6.8–10.6°E` every 10 seconds with 1 Hz geodesic dead-reckoning
    between polls.
  - Filters out grounded aircraft, maintains 4-dot sweep history, gracefully
    backs off on HTTP `429` / network failures, and supports optional OAuth2
    (`OPENSKY_CLIENT_ID` / `OPENSKY_CLIENT_SECRET`) or Basic auth
    (`OPENSKY_USERNAME` / `OPENSKY_PASSWORD`).
  - Disables ATC clearances with a clear readback notice.
- **Files**: `server/sim/adsb-live.ts`, `exercises/adsb-eddf-live.json`,
  `server/sim/exercise-loader.ts`, `server/sim/exercise-source.ts`,
  `server/sim/session.ts`, `tests/adsb_live_test.ts`.

---

### `VC-04` — Optional Local AI NLU Adapter (Ollama + Gemma 4)
- **Motivation**: Browser `SpeechRecognition` frequently mangles aviation
  phraseology (`"Spessart"` → `"special"`, `"two eight zero"` → `"to 80"`),
  breaking rigid regex/keyword parsers.
- **Behavior**:
  - Auto-probes local Ollama (`GET /api/tags`) on server startup (default
    `OLLAMA_HOST=http://127.0.0.1:11434`, `OLLAMA_MODEL=gemma4:e4b`), warms the
    model into memory (`keep_alive: "10m"`), and calls `/api/chat` with
    `think: false` and strict JSON Schema `format`.
  - Injects live sector state (active callsigns, spoken callsigns, FL, heading,
    speed, active fixes) into the prompt to repair noisy transcripts.
  - **Hybrid mode (`OLLAMA_MODE=hybrid`, default)**: Compact typed commands
    (`AFR324 FL280`) stay `0ms` via deterministic `parseAtcClearance`; spoken
    transcripts and free-form typed text escalate to Gemma 4. Also supports
    `fallback` and `always` modes, or `OLLAMA_AI=off`.
  - **Strict validation barrier**: Rejects hallucinated callsigns, unknown
    fixes, and out-of-range numeric values; automatically falls back to
    `parseAtcClearance` on timeout or HTTP/network error.
  - Exposed via `GET /api/health` (`aiNlu`) and startup `sim:notice`.
- **Files**: `server/ai/ollama-nlu.ts`, `server/sim/session.ts`,
  `server/sim/exercise-loader.ts`, `server/ws-gateway.ts`,
  `server/http-server.ts`, `server/main.ts`, `deno.json`,
  `tests/ollama_nlu_test.ts`.

---

### `VC-05` — Command-Line AI Conversation Logging
- **Motivation**: Make local AI recognition, latency, parsed JSON, and pilot
  responses immediately observable during testing and prompt tuning.
- **Behavior**: Whenever local Ollama AI is active, logs each clearance turn to
  server stdout with input source (`speech` / `text` / `ai-audio`), transcript,
  engine & duration in `ms`, structured parse output (plus raw model JSON on
  unrecognized turns), and accepted/rejected pilot reply.
- **Files**: `server/sim/session.ts`, `server/ws-gateway.ts`, `server/main.ts`.

---

### `VC-06` — ICAO Doc 4444 Pseudo-Pilot Persona & Optional Strict ICAO Mode
- **Motivation**: Train ATC students realistically rather than blindly executing
  contradictory or sloppy radio calls.
- **Behavior**:
  - **Standard Pseudo-Pilot Mode (always active with AI)**: Checks climb vs.
    descend consistency against each aircraft's current flight level (e.g.,
    ordering `"climb FL180"` while at `FL240` triggers a realistic pilot query:
    *"Negative, we are at flight level two four zero, confirm descend flight
    level one eight zero, Air France three two four?"*) and replies with
    callsign-specific clarification queries on incomplete clearances.
  - **Strict ICAO Mode (`OLLAMA_STRICT_ICAO=true`)**: Rejects casual /
    non-standard phrasing (e.g., `"go up to 280"`, `"slow down"`) and asks the
    student to restate using ICAO Doc 4444 phraseology while still forgiving
    genuine browser STT homophones.
  - Accepted clearances always delegate spoken readback synthesis to
    `KinematicExerciseSource` so TTS never contradicts actual radar physics.
- **Files**: `server/ai/ollama-nlu.ts`, `server/sim/session.ts`,
  `server/main.ts`, `deno.json`, `tests/ollama_nlu_test.ts`.

---

### `VC-07` — Early Microphone Permission Acquisition on Page Load
- **Motivation**: Requesting `getUserMedia` lazily on the first `Space` PTT
  press popped a browser permission dialog mid-transmission, stealing window
  focus and aborting PTT.
- **Behavior**: Requests and caches the microphone `MediaStream` once full page
  load finishes (`document.readyState === "complete"` / `window` `load`) with
  deduplicated acquisition and `beforeunload` stream disposal.
- **Files**: `client/audio/sim-audio.ts`, `client/main.ts`.

---

### `VC-08` — Floating Draggable ICAO Doc 4444 Phraseology Cheat Sheet
- **Motivation**: Provide ATC trainees an instant, non-intrusive reference for
  standard phraseology directly over the radar scope.
- **Behavior**:
  - Translucent, theme-aware (Dark & Daylight) floating panel inside
    `#radar-container` (remains usable in Maximize mode `m`).
  - Draggable by its header bar (clamped to radar bounds) with pointer/wheel
    event isolation so interacting with the sheet never pans/zooms the radar.
  - Toggled via the **Phraseology** toolbar button or `h` / `?` hotkey (`Escape`
    closes it).
  - Covers Identification & Radio Check, Heading, Flight Level, Altitude, Direct
    to Fix (with Langen sector fixes), Speed & Compound clearances, and ICAO
    digit pronunciation.
  - Added deterministic `"altitude"` + `"thousand"` / `"feet"` parsing so every
    cheat-sheet example works identically offline without AI.
- **Files**: `client/ui/cheat-sheet.ts`, `client/index.html`,
  `client/styles/radar.css`, `client/main.ts`, `shared/clearance-parser.ts`.

---

### `VC-09` — Optional Native Gemma 4 Multimodal Audio STT + UI Mode & Model Badge
- **Motivation**: Replace or complement browser `SpeechRecognition` with 100%
  local, browser-independent (including Firefox) acoustic transcription using
  Gemma 4's native audio input capability, and clearly show the active mode and
  model in the UI.
- **Behavior**:
  - Probes Ollama `POST /api/show` for `"audio"` capability and advertises
    `defaults.aiBackend` (`available`, `audioCapable`, `model`, `mode`,
    `strictIcao`) via `/api/config` and `session:welcome`.
  - Encodes browser `MediaRecorder` PTT clips client-side to 16 kHz mono PCM16
    WAV (`client/audio/wav-encoder.ts`, zero external dependencies) and sends
    them over WebSocket as `voice:audio`.
  - Backend sends WAV audio to Ollama `/v1/chat/completions` (`input_audio` +
    strict JSON Schema) for single-shot verbatim transcription + clearance
    extraction, returning optional `transcript` on `voice:readback`.
  - Top bar **STT** selector lets the user switch between **AI Audio** (default
    when supported) and **Browser STT** at any time (persisted in
    `localStorage`).
  - Live color-coded status pill (`#ai-status-badge`) next to Level Bands
    continuously displays the active model, STT engine, NLU mode, and strict
    ICAO state.
- **Files**: `client/audio/wav-encoder.ts`, `client/audio/sim-audio.ts`,
  `client/config/config-store.ts`, `client/net/ws-client.ts`,
  `client/index.html`, `client/styles/radar.css`, `client/main.ts`,
  `shared/types.ts`, `shared/protocol.ts`, `server/ai/ollama-nlu.ts`,
  `server/sim/session.ts`, `server/ws-gateway.ts`, `server/main.ts`,
  `tests/ollama_nlu_test.ts`.

---

### `VC-10` — DFS Radar Identification & Radio / Comm Check Phraseology
- **Motivation**: Support authentic DFS check-in responses (`"<callsign>
  identified"`) and standard radio/comm checks (`"<callsign> radio check"`).
- **Behavior**:
  - **Radar Identification**: Supports `"identified"`, `"ident"`, and `"radar
    contact"` (standalone or combined with another clearance). Tracks
    `identified` state per aircraft; standalone replies `"Roger,
    <spokenCallsign>"` (`IDENT`), compound reads back the clearance (`IDENT,
    ...`).
  - **Radio / Comm Check**: Supports `"radio check"`, `"comm check"`, `"com
    check"`, `"comcheck"`, and `"how do you read?"`, replying `"Readability
    five, <spokenCallsign>"` (`RADIO CHECK`).
  - Supported uniformly across `ClearanceCommand`, `KinematicExerciseSource`,
    deterministic parser, Gemma 4 text & audio schemas (including strict ICAO
    mode), and the floating cheat sheet.
- **Files**: `server/sim/exercise-source.ts`, `server/sim/kinematics.ts`,
  `shared/clearance-parser.ts`, `server/ai/ollama-nlu.ts`, `client/index.html`,
  `tests/clearance_parser_test.ts`, `tests/kinematics_test.ts`,
  `tests/ollama_nlu_test.ts`.

---

### `VC-11` — Initial-Contact Guard & Anti-Hallucination Prompt Hardening
- **Motivation**: Control clearances must not be executed before initial contact
  (radar identification) is completed for entering flights. Additionally,
  including an aircraft's active route waypoint (`DCT:PSA`) in the LLM context
  caused Gemma 4 to occasionally hallucinate `"proceed direct Spessart"` when
  the trainee only said `"<callsign> identified"`.
- **Behavior**:
  - Entering flights (`checkinTimeSec` configured) start as `identified: false`;
    flights already established in the sector start as `identified: true`.
  - Before `identified === true`, control clearances (`FL`, `HDG`, `DCT`, `SPD`)
    are rejected (`"<spokenCallsign>, confirm identified?"`), and any premature
    or hallucinated clearance fields attached to an initial `"identified"` call
    are stripped in both `validateOllamaClearanceJson` and
    `KinematicExerciseSource.applyClearance`.
  - Removed active `DCT:...` route waypoints from the Ollama sector prompt and
    added an explicit anti-copy rule + standalone `"identified"` example.
- **Files**: `shared/types.ts`, `server/sim/kinematics.ts`,
  `server/ai/ollama-nlu.ts`, `client/index.html`, `tests/kinematics_test.ts`,
  `tests/ollama_nlu_test.ts`, `tests/protocol_server_test.ts`.

---

### `VC-12` — Configurable Client-Side PTT Release Delay (`100 ms` Default)
- **Motivation**: Operators frequently release the `Space` Push-to-Talk key while
  still finishing the final syllable or digit of a clearance, causing clipped
  audio and misrecognitions.
- **Behavior**:
  - Configured via root `config.json` (`"pttReleaseDelayMs": 100`, clamped to
    `0–2000 ms`) and served to the client through `GET /api/config` (changes
    take effect on browser refresh without restarting the server).
  - Delays stopping both `MediaRecorder` (AI Audio / Playback) and browser
    `SpeechRecognition` after releasing `Space` by `pttReleaseDelayMs`.
  - Re-pressing `Space` during the release tail cancels the pending stop and
    continues recording seamlessly; `stopAll()` / `dispose()` (pause, terminate,
    disconnect) cancels the timer and stops immediately.
- **Files**: `config.json`, `server/config.ts`, `server/http-server.ts`,
  `server/main.ts`, `shared/types.ts`, `client/audio/sim-audio.ts`,
  `client/main.ts`, `tests/sim_audio_test.ts`, `tests/xml_map_parser_test.ts`.

---

### `VC-13` — Advanced Client Side Conversation Tracking (Optional UI Toggle)
- **Motivation**: During early ATC training, an entering aircraft's initial
  radio check-in arriving while the trainee is already speaking (or awaiting a
  readback) interrupts the active conversation and creates cognitive overload.
- **Behavior**:
  - Adds an optional switch toggle labeled **Advanced client side conversation
    tracking** in `#level-bands-bar` (off by default, persisted in
    `ConfigStore` / `localStorage`) with a live held-contact badge (`N held`).
  - Implemented client-side in `ConversationTracker`: when enabled, incoming
    initial radio contacts (`commandSummary === "CHECK-IN"`) are postponed while
    the user is talking on PTT (including the release tail), during the brief
    post-PTT grace window (`800 ms`, bridging async WAV/STT dispatch), while an
    in-flight clearance awaits a pilot reply (with a `15 s` safety timeout), or
    while pilot TTS is speaking.
  - Direct clearance readbacks are always delivered immediately; postponed
    check-ins drain FIFO one at a time once the channel settles.
  - Proactively identifying an aircraft drops its stale deferred check-in;
    pausing holds the queue until resumed; terminating/disconnecting clears it;
    disabling the toggle flushes queued contacts immediately.
- **Files**: `client/audio/conversation-tracker.ts`, `shared/types.ts`,
  `client/config/config-store.ts`, `client/index.html`,
  `client/styles/radar.css`, `client/main.ts`,
  `tests/conversation_tracker_test.ts`, `tests/xml_map_parser_test.ts`.

---

### `VC-14` — Three-Layer Anti-Hallucination Pipeline (Silence Gate + Prompt + Grounding)
- **Motivation**: Prevent `gemma4:e4b` from hallucinating clearances on silent
  PTT presses, hesitant/partial calls (`"<callsign>, uh..."`), or attaching
  unrequested fields to valid calls.
- **Behavior**:
  - **Layer 1 (Client Silence Gate)**: Computes 50 ms sliding-window max-frame
    RMS (`computeMaxFrameRms`, threshold `MIN_SPEECH_FRAME_RMS = 0.01`) in
    `wav-encoder.ts`; silent or ultra-short clips are dropped client-side with a
    brief `"No speech detected — transmission not sent"` notice instead of
    calling the backend.
  - **Layer 2 (Prompt Tightening)**: Sets `temperature: 0`, adds explicit
    *"When in doubt, DO NOT guess"* guidance with two negative few-shot examples
    (partial/hesitant callsign and unintelligible/noise), and splits Rule 4 into
    Browser STT homophone repair (`text`) vs. strict conservative audio
    transcription (`audio`).
  - **Layer 3 (Deterministic Validator Guardrails)**:
    - *Guard A*: Audio mode requires a non-empty `transcript` (`>= 4` chars)
      when `recognized === true`.
    - *Guard B*: Each extracted clearance field must be grounded by matching
      instruction cues in the input/transcript text; ungrounded fields are
      stripped while any grounded part of the message is kept (falling back to
      `"<spokenCallsign>, say again"` if nothing remains grounded).
- **Files**: `client/audio/wav-encoder.ts`, `client/audio/sim-audio.ts`,
  `server/ai/ollama-nlu.ts`, `tests/ollama_nlu_test.ts`,
  `tests/sim_audio_test.ts`.

---

### `VC-15` — Floating Chat-Style Radio Conversations Window (`c` Hotkey)
- **Motivation**: The single-line Message Line auto-clears after 6 seconds,
  making it hard for trainees and instructors to review ongoing multi-aircraft
  radio exchanges or debrief after an exercise.
- **Behavior**:
  - Draggable, resizable floating overlay inside `#radar-container` (default
    top-left so it sits cleanly alongside the top-right Phraseology cheat sheet
    and remains usable in Maximize mode `m`), toggled via the **Radio Log**
    toolbar button (with live unread counter badge when closed) or the `c`
    hotkey (`Escape` closes it; open/closed state persisted in `localStorage`).
  - Telegram / iMessage-style layout: controller transmissions right-aligned in
    accent-tinted bubbles; aircraft transmissions left-aligned with consistent
    per-callsign colors, sim-clock timestamps (`HH:MM:SS`), compact status/
    clearance tags (`CHECK-IN`, `IDENT`, `FL280`, or amber rejection tint), and
    centered session dividers (`Exercise started`, `Simulation paused`,
    `Exercise terminated`).
  - Unified VHF frequency stream with horizontal callsign filter chips (`All`,
    `AFR324`, `DLH15X`, …); back-fills callsigns onto preceding controller
    bubbles so filtering isolates both sides of the conversation.
  - In AI Audio mode, immediately shows a pulsing `"Transcribing…"` controller
    bubble that updates in-place with Gemma 4's verbatim transcript once ready.
  - Keeps transcript after `Terminate` for debriefing, clears automatically on
    loading a new exercise or disconnecting, and includes a header `Clear`
    button.
- **Files**: `client/ui/radio-chat.ts`, `client/index.html`,
  `client/styles/radar.css`, `client/main.ts`, `client/config/config-store.ts`,
  `shared/types.ts`, `tests/radio_chat_test.ts`, `tests/xml_map_parser_test.ts`.

---

### `VC-16` — System-Aware Aerospace Daylight Theme & Manual Override Toggle
- **Motivation**: Operating in bright daylight control rooms benefits from a
  cohesive, glare-reduced light palette derived from the dark mode's cool
  aerospace slate-blue design that automatically follows the OS appearance
  while allowing quick manual override.
- **Behavior**:
  - Redesigned `[data-theme="daylight"]` and `DAYLIGHT_THEME` canvas palette
    as a cool slate-blue daylight counterpart to dark mode (`#eaf1f8` anti-glare
    scope, `#dfe8f2` chrome, `#0369a1` aircraft tracks, `#0284c7` sky-blue
    accents, soft daylight panel shadows, and native `color-scheme`).
  - Defaults `ConfigStore.theme` to `"system"`, tracking
    `prefers-color-scheme: dark` live (including pre-hydration CSS matching to
    avoid flash on light OS setups).
  - Adds a **◐ Auto / ☀ Light / ☾ Dark** toolbar toggle button (`#btn-theme`)
    that cycles cleanly so clicking from `Auto` always flips immediately to the
    opposite visual mode, locks manual overrides across reloads, and returns to
    `Auto`; synced with the `i` hotkey.
- **Files**: `shared/types.ts`, `client/config/config-store.ts`,
  `client/radar/themes.ts`, `client/styles/radar.css`, `client/index.html`,
  `client/main.ts`, `tests/xml_map_parser_test.ts`.

---

### `VC-17` — Full-Viewport Radar Canvas (`z-index: 0`) & Frosted-Glass Floating Chrome
- **Motivation**: Maximize continuous radar scope visibility across the entire
  viewport while keeping workstation toolbars and layer controls immediately
  accessible in a modern frosted-glass aesthetic.
- **Behavior**:
  - `#radar-container` fills `100vw × 100vh` at `position: fixed; inset: 0;
    z-index: 0`, so aircraft tracks and airways flow uninterrupted across the
    full viewport.
  - `#top-chrome` (`#supervisor-bar` + `#level-bands-bar`) and `#bottom-chrome`
    (`#message-bar` + `#layer-bar`) float edge-to-edge at `z-index: 15` with
    semi-transparent frosted glass (`~74%` opacity, `backdrop-filter:
    blur(12px) saturate(1.15)`) adapted for both Dark and Daylight themes.
  - `ResizeObserver` measures floating bar heights into `--chrome-top-inset` /
    `--chrome-bottom-inset` and `DynamicRadarRenderer` HUD insets, keeping the
    simulation clock, PTT/TTS squares, banners, and draggable overlays
    (`Radio Conversations`, `Phraseology`, `z-index: 25`) clear of the bars.
  - Maximize mode (`m`) smoothly slides and fades the floating bars off-screen
    with zero canvas resize or radar jump, returning HUD indicators to the true
    viewport edges.
- **Files**: `client/index.html`, `client/styles/radar.css`,
  `client/radar/dynamic-radar-renderer.ts`, `client/ui/cheat-sheet.ts`,
  `client/ui/radio-chat.ts`, `client/main.ts`.

---

### `VC-18` — Dedicated Floating Map Layers Window
- **Motivation**: Moving map-layer toggles out of the bottom bar reclaims
  vertical radar airspace and eliminates truncated button labels so every sector
  map layer can be read and toggled clearly.
- **Behavior**:
  - Replaced `#layer-bar` with a draggable frosted-glass `#layers-panel`
    floating window (`z-index: 25`, anchored bottom-left above `#bottom-chrome`,
    pointer/wheel isolated, inset-clamped on drag & resize).
  - Triggered by the compact **Layers** button (showing live `active/total`
    count badge) on the left of `#message-bar` or via the `l` hotkey (`Escape`
    closes).
  - Displays full untruncated layer names with custom checkboxes, per-layer
    element counts, and quick header **All** / **Reset** (restore map defaults)
    actions while persisting selections per map via `ConfigStore`.
- **Files**: `client/ui/layer-panel.ts`, `client/index.html`,
  `client/styles/radar.css`, `client/main.ts`.

---

### `VC-19` — Automatic Server Connection on Initial Page Load
- **Motivation**: Eliminates the extra manual **Connect** click when opening the
  radar workstation so exercises and the sector map load immediately.
- **Behavior**:
  - `bootstrap()` automatically initiates the WebSocket handshake on initial
    page load via `connectToServer(false)` (skipping `simAudio.unlock()` until
    the first user gesture so browsers emit no autoplay warning; `Load` / `Run`
    / manual `Connect` still unlock audio).
  - If the server is unreachable, the client degrades cleanly to the
    `disconnected` state with **Connect** enabled for manual retry; manual
    **Disconnect** remains explicit and does not auto-reconnect.
- **Files**: `client/main.ts`.

---

## 4. Additional Files Beyond `docs/IMPLEMENTATION_PLAN.md`

| File | Introduced By | Purpose |
| :--- | :--- | :--- |
| `docs/VIBE_CODING_EXTENSIONS.md` | — | This post-baseline specification document |
| `exercises/adsb-eddf-live.json` | `VC-03` | Live OpenSky Frankfurt/Langen pseudo-exercise definition |
| `server/sim/adsb-live.ts` | `VC-03` | Live OpenSky poller + 1 Hz dead-reckoning `ExerciseSource` |
| `server/ai/ollama-nlu.ts` | `VC-04`, `VC-06`, `VC-09`, `VC-10` | Optional local Ollama/Gemma 4 text & audio NLU adapter |
| `client/ui/cheat-sheet.ts` | `VC-08` | Draggable floating ICAO Doc 4444 cheat sheet controller |
| `client/audio/wav-encoder.ts` | `VC-09` | Zero-dependency 16 kHz mono PCM16 WAV encoder |
| `tests/adsb_live_test.ts` | `VC-03` | Unit tests for live OpenSky polling, filtering, and backoff |
| `tests/ollama_nlu_test.ts` | `VC-04`–`VC-10` | Unit & session tests for Ollama NLU, strict ICAO, WAV & audio STT |
| `config.json` | `VC-12` | File-based client/server configuration (e.g. `pttReleaseDelayMs`) |
| `server/config.ts` | `VC-12` | Safe `config.json` loader & validator with defaults fallback |
| `tests/sim_audio_test.ts` | `VC-12` | Unit tests for `SimAudioFacade` configurable PTT release delay |
| `client/audio/conversation-tracker.ts` | `VC-13` | Client-side conversation state tracker postponing initial check-ins |
| `tests/conversation_tracker_test.ts` | `VC-13` | Unit tests for `ConversationTracker` deferral, FIFO drain, pause & flush |
| `client/ui/radio-chat.ts` | `VC-15` | Pure `RadioChatStore` + draggable floating chat-style `RadioChatPanel` |
| `tests/radio_chat_test.ts` | `VC-15` | Unit tests for `RadioChatStore` pending resolution, filtering & lifecycle |
| `client/ui/layer-panel.ts` | `VC-18` | Draggable floating **Map Layers** window replacing the bottom layer bar |

## 5. Environment Variables Added by Extensions

| Variable | Default | Introduced By | Purpose |
| :--- | :--- | :--- | :--- |
| `OPENSKY_CLIENT_ID` / `OPENSKY_CLIENT_SECRET` | unset | `VC-03` | Optional OpenSky OAuth2 credentials for higher API quota |
| `OPENSKY_USERNAME` / `OPENSKY_PASSWORD` | unset | `VC-03` | Optional OpenSky Basic auth credentials |
| `OLLAMA_AI` | enabled | `VC-04` | Set to `off`/`false`/`0` to disable local AI NLU |
| `OLLAMA_HOST` | `http://127.0.0.1:11434` | `VC-04` | Local Ollama daemon URL |
| `OLLAMA_MODEL` | `gemma4:e4b` | `VC-04`, `VC-09` | Ollama model tag (e.g. `gemma4:e4b`, `gemma4:e4b-mlx`) |
| `OLLAMA_MODE` | `hybrid` | `VC-04` | NLU routing mode: `hybrid` \| `fallback` \| `always` |
| `OLLAMA_TIMEOUT_MS` | `10000` | `VC-04` | Request timeout before falling back to deterministic parser |
| `OLLAMA_STRICT_ICAO` | `false` | `VC-06` | Set to `true` to reject casual/non-ICAO phrasing on the radio |

---

## 6. Future Features / Backlog (Under Consideration)

### `TODO-01` — Dedicated Config Files / Lists for Fixes & Airline R/T Telephony Codes
- **Status**: Planned / Under consideration (needs design review before implementation).
- **Motivation**: Currently, airline R/T telephony mappings (e.g., `DLH` ↔ `Lufthansa`, `BAW` ↔ `Speedbird`) and spoken fix names / STT homophone aliases (e.g., `PSA` ↔ `Spessart` / `"special"`, `KNG` ↔ `Koenig`) are split across multiple places:
  - Hardcoded lookup tables in `shared/clearance-parser.ts` (`AIRLINE_TELEPHONY`, `SPOKEN_FIX_NAMES`),
  - Prompt examples/rules in `server/ai/ollama-nlu.ts`,
  - Per-aircraft `spokenCallsign` fields in `exercises/*.json` (and raw ICAO callsigns in live/replay ADS-B),
  - `<fix id="..." name="..."/>` entries in `maps/*.xml`.
- **Idea**: Introduce dedicated, maintainable data/config files (e.g. `data/airlines-rt.json` and `data/fixes-rt.json`, or per-sector pronunciation/alias overlays) as a single source of truth that feeds:
  1. Deterministic clearance parsing (`shared/clearance-parser.ts`),
  2. Dynamic Ollama/Gemma 4 prompt context & validation (`server/ai/ollama-nlu.ts`),
  3. Automatic `spokenCallsign` derivation (helpful especially for live ADS-B tracks and new exercises),
  4. Pilot readbacks and the ICAO Phraseology cheat sheet.
- **Open Questions to Think Through**:
  - File format & location (JSON vs XML, global vs per-map/sector overrides).
  - Whether to support multiple STT/pronunciation aliases per airline and per fix (e.g., German/English accent variants).
  - How per-exercise `spokenCallsign` overrides interact with global airline R/T lookup tables.
