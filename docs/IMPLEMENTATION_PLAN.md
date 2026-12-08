# Phased Implementation Plan — Web-Based ATC Radar Display

**Architecture Baseline**: [`docs/ARCHITECTURE.md`](./ARCHITECTURE.md)  
**Language Decision**: [`docs/ADR-001-js-vs-typescript.md`](./ADR-001-js-vs-typescript.md) — **Accepted: Option B (Erasable TypeScript End-to-End)**  
**Runtime & Bundler**: Deno `2.9.8` (TypeScript `6.0.3`, native `deno bundle --platform=browser --sourcemap`, `deno test`)

---

## 1. Repository Layout

```text
thesis-implementation/
├── Master's Thesis.pdf
├── PROMPT.md
├── README.md                              # Setup, run instructions, keyboard shortcuts (Phase 6)
├── deno.json                              # Tasks, JSR imports, strict TS/lint/fmt config
├── docs/
│   ├── ADR-001-js-vs-typescript.md
│   ├── ARCHITECTURE.md
│   └── IMPLEMENTATION_PLAN.md
├── dist/                                  # Generated client bundle (gitignored: client.js + client.js.map)
├── maps/
│   └── langen-training.xml                # NEWSIM-inspired Langen/EDDF XML map (6+ layers)
├── exercises/
│   ├── seam09-langen-basic.json           # 8-aircraft kinematic scenario (Fig. 37/39 callsigns)
│   ├── seam12-conflict-descent.json       # 10-aircraft crossing/descent kinematic scenario
│   └── adsb-eddf-sample.json              # Offline-first OpenSky-format ADS-B replay around EDDF
├── shared/                                # Pure ES/TS modules imported by BOTH server & client
│   ├── types.ts                           # Branded coordinate types, map AST, aircraft & config types
│   ├── projection/
│   │   ├── dms.ts                         # Sexagesimal DMS parser (Thesis Fig. 6)
│   │   └── stereographic.ts               # Spherical Snyder forward/inverse stereographic projection
│   ├── geometry.ts                        # Ray-AABB leader-line clipping & hit-test math
│   ├── protocol.ts                        # WS JSON envelope discriminated unions & runtime validators
│   └── clearance-parser.ts                # Spoken ICAO + compact text ATC clearance parser
├── server/                                # Dedicated Deno Simulated ATC Backend
│   ├── main.ts                            # Entry point (builds client bundle + Deno.serve HTTP & WS)
│   ├── http-server.ts                     # Static assets, /dist/client.js, /api/exercises, /api/maps, /api/config
│   ├── ws-gateway.ts                      # Per-connection WS session router (SimControlD equiv.)
│   └── sim/
│       ├── exercise-source.ts             # ExerciseSource interface (kinematic vs. ADS-B replay)
│       ├── exercise-loader.ts             # Loads exercises/*.json & resolves map fix coordinates
│       ├── kinematics.ts                  # KinematicExerciseSource: 1 Hz physics, turns, ROC/ROD, 4-dot history
│       ├── adsb-replay.ts                 # AdsbReplayExerciseSource: offline OpenSky state-vector replay
│       └── session.ts                     # SimulationSession lifecycle, clock, check-ins, clearances
├── client/                                # Browser Web Radar Client (Zero plugins, zero jQuery)
│   ├── index.html                         # Semantic layout: Supervisor, Level Bands, Dual-Canvas, Log+Cmd, Layers
│   ├── styles/
│   │   └── radar.css                      # Modernized ATC workstation chrome + Dark/Daylight tokens + Maximize
│   ├── main.ts                            # Bootstrap, EventBus wiring, keyboard shortcuts
│   ├── config/
│   │   └── config-store.ts                # localStorage persistence merged with /api/config defaults
│   ├── net/
│   │   └── ws-client.ts                   # WebSocket client + protocol codec
│   ├── supervisor/
│   │   ├── fsm.ts                         # Pure lifecycle FSM & button-enable derivation
│   │   └── supervisor-ui.ts               # Guided left-to-right control bar + Fullscreen/Playback
│   ├── map/
│   │   └── xml-map-parser.ts              # DOMParser 4-step XML map pipeline
│   ├── radar/
│   │   ├── viewport.ts                    # World <-> Canvas transforms, pan, cursor zoom, clipping
│   │   ├── themes.ts                      # Authentic Negative (Dark) & Positive (Daylight) canvas palettes
│   │   ├── static-map-renderer.ts         # Bottom #map-canvas renderer (fixes, airways, arcs, etc.)
│   │   ├── dynamic-radar-renderer.ts      # Top #radar-canvas renderer (aircraft, labels, clock, HUD)
│   │   ├── hit-registry.ts                # Geometric AABB hit-testing (replaces removed addHitRegion)
│   │   └── interaction-controller.ts      # Pointer Events pan, wheel zoom, hover highlight, label drag
│   ├── ui/
│   │   ├── level-bands.ts                 # Dual-thumb FL000–FL600 altitude filter multislider
│   │   ├── layer-bar.ts                   # Toggleable map-layer grid with truncated labels & tooltips
│   │   └── message-line.ts                # Auto-expiring status/VRR/TTS log + inline text command input
│   └── audio/
│       └── sim-audio.ts                   # Web Speech STT/TTS + MediaRecorder Keep/Play + Text Fallback
└── tests/                                 # Automated Deno unit & integration test suite
    ├── dms_test.ts
    ├── projection_test.ts                 # Full Snyder (1987, p. 158) Fig. 7 verification table
    ├── viewport_test.ts
    ├── geometry_test.ts
    ├── xml_map_parser_test.ts
    ├── supervisor_fsm_test.ts
    ├── clearance_parser_test.ts
    ├── kinematics_test.ts
    ├── adsb_replay_test.ts
    └── protocol_server_test.ts            # End-to-end Deno HTTP, bundle smoke test & WS integration test
```

---

## 2. `deno.json` Configuration

```json
{
  "tasks": {
    "bundle": "deno bundle --platform=browser --sourcemap=linked -o dist/client.js client/main.ts",
    "bundle:watch": "deno bundle --platform=browser --sourcemap=linked --watch -o dist/client.js client/main.ts",
    "dev": "deno task bundle && deno run --allow-net --allow-read --allow-run=deno --watch server/main.ts",
    "start": "deno task bundle && deno run --allow-net --allow-read server/main.ts",
    "test": "deno test --allow-net --allow-read --allow-write=dist --allow-run=deno tests/",
    "test:watch": "deno test --allow-net --allow-read --watch tests/",
    "check": "deno check server/main.ts client/main.ts shared/**/*.ts tests/**/*.ts",
    "lint": "deno lint",
    "fmt": "deno fmt --check"
  },
  "imports": {
    "@std/assert": "jsr:@std/assert@^1.0.0",
    "@std/path": "jsr:@std/path@^1.0.0"
  },
  "compilerOptions": {
    "lib": ["deno.window", "dom", "dom.iterable", "esnext"],
    "strict": true,
    "erasableSyntaxOnly": true
  },
  "lint": {
    "rules": {
      "tags": ["recommended"]
    }
  }
}
```
*(Note: `server/main.ts` in dev mode can also spawn or trigger `deno bundle --watch` automatically so editing any `client/*.ts` or `shared/*.ts` file rebuilds `dist/client.js` with source maps in milliseconds.)*

---

## 3. Incremental Vertical-Slice Phases

Each phase produces a runnable, verifiable milestone passing `deno check`, `deno lint`, and `deno test` before proceeding.

### Phase 1: Project Scaffolding, Math & Geometry Core
**Goal**: Establish the Deno TypeScript workspace and verify every mathematical foundation headlessly before touching UI or networking.

- **Deliverables**:
  - `deno.json` + `.gitignore` (ignoring `dist/`).
  - `shared/types.ts`: Branded coordinate types (`LatLonDeg`, `WorldXY`, `CanvasIJ`), `ParsedMap`, `AircraftState`, `ClientConfig`.
  - `shared/projection/dms.ts`: Sexagesimal DMS coordinate parser + error handling.
  - `shared/projection/stereographic.ts`: Spherical forward & inverse stereographic projection (`R = 6378137 m` default + configurable `R = 1` for Snyder tests).
  - `client/radar/viewport.ts`: World ↔ Canvas transform, cursor-centered zoom, pan, viewport clipping AABB.
  - `shared/geometry.ts`: Ray-to-AABB leader-line clipping (`Liang–Barsky` / slab) + point-in-rect hit-test helpers.
- **Automated Gate (`deno test` + `deno check`)**:
  - `dms_test.ts`: Matches Thesis Fig. 6 (`"N48 11 13.00 E012 20 20.00"` → `48.186944, 12.338889`), S/W hemispheres, invalid inputs.
  - `projection_test.ts`: Matches **all rows and columns of Snyder's Fig. 7 table** (lat `0°–90°`, lon `0°–40°`) to `1e-5`, plus round-trip inverse projection accuracy `< 1e-6°`.
  - `viewport_test.ts`: Round-trip `worldToCanvas` / `canvasToWorld`, zoom anchor invariance, pan deltas.
  - `geometry_test.ts`: Leader-line clipping from all 8 octants + head-inside-box edge case.
- **Thesis Coverage**: Ch. 3.1–3.2, Ch. 4.1.

---

### Phase 2: XML Map Format, Client Parser & Dual-Canvas Static Radar Map
**Goal**: Serve a realistic Langen/Frankfurt XML airspace map from Deno and render it smoothly in the browser with modernized workstation chrome, pan, zoom, themes, descriptions, and layer toggles.

- **Deliverables**:
  - `maps/langen-training.xml`: Realistic Frankfurt/Langen (`EDGG`/`EDDF`) training sector featuring all required primitives (`polygon`, `line`, `fix`, `airport`, `runway`, `navaid`, `circle`, `arc`) across 6+ named layers (`BASIC`, `ATS_ROUTES`, `FIXES`, `AIRPORTS`, `CTR`, `NAVAIDS`).
  - `server/http-server.ts` + `server/main.ts` serving `client/index.html`, `client/styles/radar.css`, `dist/client.js` (+ source map), `/api/maps/:id`, and `/api/config`.
  - `client/map/xml-map-parser.ts`: 4-step XML parser (DOM parsing → attribute extraction → stereographic projection → structured `ParsedMap`).
  - `client/radar/themes.ts` + `client/radar/static-map-renderer.ts`: Stacked dual `<canvas>` setup with HiDPI `devicePixelRatio` scaling and `-0.5` crisp-line snapping.
  - `client/ui/layer-bar.ts`: Layer buttons with active highlight, ellipsis truncation, and native tooltips.
  - `client/config/config-store.ts`: `localStorage` persistence for viewport, visible layers, theme, descriptions.
  - Pointer Events pan, wheel cursor-anchored zoom, `i` (Dark/Daylight toggle), `d` (descriptions toggle).
- **Automated Gate (`deno test` + `deno check`)**:
  - `xml_map_parser_test.ts`: Validates parsing of every geometry primitive, layer defaults, coordinate projection, and malformed XML errors.
- **Manual Check**: Open `http://localhost:8080` in Chrome & Firefox — map renders crisply on Retina and 1x displays; pan/zoom/layer toggles/`i`/`d` work and persist across reload.
- **Thesis Coverage**: Req. 10–12, 26–27, 30–31, 37–39.

---

### Phase 3: Dedicated Deno Simulated ATC Backend, ADS-B Replay & WebSocket Protocol
**Goal**: Build the complete server-side replacement for `SimControlD` / `ATCoach` / `ATSetup` supporting both interactive kinematic training exercises and offline OpenSky ADS-B replay.

- **Deliverables**:
  - `shared/protocol.ts`: Versioned WebSocket JSON discriminated unions (`ClientMessage`, `ServerMessage`) and runtime schema validators.
  - `exercises/seam09-langen-basic.json` and `exercises/seam12-conflict-descent.json`: 2 kinematic training scenarios referencing `maps/langen-training.xml` fixes and airways.
  - `exercises/adsb-eddf-sample.json`: Bundled realistic OpenSky-format recorded ADS-B state-vector sequence around Frankfurt (`EDDF`).
  - `server/sim/exercise-source.ts` + `server/sim/exercise-loader.ts`: Unified `ExerciseSource` interface and loader.
  - `server/sim/kinematics.ts`: `KinematicExerciseSource` (1 Hz geodesic physics, 3°/s turns, ROC/ROD vertical profile, speed transitions, direct-to-fix routing, 4-dot sweep history ring buffer).
  - `server/sim/adsb-replay.ts`: `AdsbReplayExerciseSource` (offline OpenSky state-vector replay with interpolation, 4-dot history, speed scaling, and graceful `"replay mode — clearances disabled"` response).
  - `server/sim/session.ts` + `server/ws-gateway.ts`: Per-connection session FSM (`Connected → Loading → Ready → Running ↔ Paused → Terminated`), speed multiplier (`1x–4x`), staggered pilot initial check-ins.
  - `GET /api/exercises` wired into `server/http-server.ts`.
- **Automated Gate (`deno test` + `deno check`)**:
  - `kinematics_test.ts`: Heading convergence (left/right/shortest), altitude convergence + trend flags, direct-to-fix bearing capture, 4-element history buffer.
  - `adsb_replay_test.ts`: OpenSky record loading, timestamp progression, speed scaling, replay-mode clearance rejection.
  - `protocol_server_test.ts`: Spins up the real Deno server on port `0`, smoke-tests `/dist/client.js`, opens a `WebSocket`, and asserts `welcome → sim:load → ready → sim:start → radar:tracks & clock advancing → sim:pause → frozen → sim:resume → sim:terminate` for both kinematic and ADS-B replay exercises.
- **Thesis Coverage**: Ch. 5, 10.2–10.3, 10.9, Ch. 13 (fn. 36); Server side of Req. 1–9, 16, 18–19.

---

### Phase 4: Dynamic Radar Rendering, Supervisor UI, Level Bands & Label Deconflicting
**Goal**: Connect the browser client to the live Deno WebSocket server and deliver the complete interactive visual ATC radar experience.

- **Deliverables**:
  - `client/supervisor/fsm.ts` + `client/supervisor/supervisor-ui.ts`: Left-to-right guided Supervisor bar (`Exercise`, `Voice Model`, `Load`, `Run/Resume`, `Speed`, `Pause`, `Terminate`, `Connect/Disconnect`, `Fullscreen`, `Playback`) strictly driven by the FSM.
  - `client/net/ws-client.ts`: WebSocket connection management & typed protocol dispatch.
  - `client/radar/dynamic-radar-renderer.ts`: Head symbols, 4 history dots, 1-min speed vectors (`s` toggle), 3-line aircraft labels, clipped leader lines, bottom-left simulation clock, bottom-right PTT/TTS indicator squares, prominent canvas status banners (`Loading...` / `Ready`).
  - `client/radar/hit-registry.ts` + `client/radar/interaction-controller.ts`: Pointer Events hover highlighting + drag-based **Manual Label Deconflicting** preserving relative pixel offsets as aircraft move.
  - `client/ui/level-bands.ts`: Dual-thumb FL000–FL600 altitude multislider dimming out-of-band targets.
  - `client/ui/message-line.ts`: Auto-clearing status & radio transcript log + always-visible compact inline text command input.
  - `m` Maximize mode & Browser Fullscreen API integration.
- **Automated Gate (`deno test` + `deno check`)**:
  - `supervisor_fsm_test.ts`: Every state transition and button-enable invariant verified.
- **Manual Check**: Full visual simulation lifecycle (including ADS-B replay exercise) works end-to-end; verify `#map-canvas` draw count stays at `0` during regular `radar:tracks` ticks (confirming dual-canvas optimization from Ch. 10.5).
- **Thesis Coverage**: Req. 1–3, 5–9, 13, 16–25, 28–29, 36.

---

### Phase 5: Voice, Speech & Audio Subsystem + ATC Clearance Execution
**Goal**: Enable controller-to-pilot communication via Push-to-Talk speech recognition, local Keep/Play recording, TTS pilot readbacks, and inline text-command fallback.

- **Deliverables**:
  - `shared/clearance-parser.ts`: Spoken ICAO phraseology + phonetic airline/digit normalization + compact text command parser + compound clearance support.
  - Server integration in `server/sim/session.ts`: Handles `voice:clearance`, delegates to `ExerciseSource.applyClearance`, returns `voice:readback` (accepted, `"say again"`, or `"ADS-B replay mode — clearances disabled"`).
  - `client/audio/sim-audio.ts`:
    - `SpeechRecognitionAdapter` (PTT `Space` hold, mapped to selected voice model; pre-fills unrecognized transcript into inline command input for quick edit/resend).
    - `MediaRecorderService` (`Keep` last PTT clip in memory → enables `Playback` button → `Play` replays audio).
    - `SpeechSynthesisAdapter` (speaks pilot check-ins & readbacks, sets green TTS indicator, **locks PTT while speaking**).
    - `ReadyChime` (Web Audio two-tone confirmation on exercise ready, Req. 5).
    - Inline `TextCommandController` (wired into Message Line, blurs cleanly on `Enter`/`Escape` so `Space` PTT never collides).
- **Automated Gate (`deno test` + `deno check`)**:
  - `clearance_parser_test.ts`: Exhaustive tests for spoken numbers, airline telephony (`"Air France three two four"` → `AFR324`), altitude/heading/direct/speed/compound clearances, unknown callsigns, invalid fixes.
  - Extended `protocol_server_test.ts`: Sends `voice:clearance` over WebSocket, asserts `voice:readback` accepted + aircraft target FL/heading updated in subsequent `radar:tracks`.
- **Manual Check**: Test PTT `Space` + Keep/Play + TTS readback + PTT lock in Chrome, and test Inline Text Fallback + MediaRecorder + TTS in Firefox.
- **Thesis Coverage**: Req. 4, 14–15, 32–35.

---

### Phase 6: Verification, Cross-Browser Polish & Documentation
**Goal**: Validate against the complete Appendix A requirements catalog and deliver clean documentation.

- **Deliverables**:
  - Verify `deno task bundle`, `deno test`, `deno check`, `deno lint`, and `deno fmt --check` all pass with zero warnings.
  - Execute the full **Regieanweisung** acceptance walkthrough (`docs/ARCHITECTURE.md` §9.3) in both **Chrome** and **Firefox**, including the `ADSB_EDDF_REPLAY` exercise.
  - Polish responsive layout, keyboard focus edge cases (`Space` ignored while command input focused, `Escape` exits Maximize/blurs input), and visual contrast in both Dark and Daylight modes.
  - Write concise `README.md` covering prerequisites (Deno 2.x), quickstart (`deno task dev`), keyboard shortcuts, example ATC voice/text commands, ADS-B replay exercise, and test commands.
- **Thesis Coverage**: Req. 37–42.

---

## 4. Technical Risks & Mitigations

| Risk | Impact | Mitigation |
| :--- | :--- | :--- |
| **`DOMParser` not built into Deno CLI** for headless `xml_map_parser_test.ts` | Unit tests for XML map parsing fail in Deno if tied directly to browser `DOMParser` | Pass a clean `XmlDocumentAdapter` (native `window.DOMParser` in browser; minimal pure-TS XML parser or DOM shim in Deno tests) so production browser code stays 100% native while tests run headlessly. |
| **Browser `SpeechRecognition` differences** (absent in Firefox, requires network/HTTPS or `localhost` in Chrome) | Live voice recognition unavailable in some browsers | Feature-detect `SpeechRecognition \|\| webkitSpeechRecognition` at startup (Ch. 10.1.2); always-visible inline text command input guarantees full clearance control everywhere. |
| **Browser Audio Autoplay Policy** blocking `ReadyChime` or `SpeechSynthesis` | Silent ready tone or blocked pilot check-ins | Unlock `AudioContext` and prime `speechSynthesis` inside the user's `Connect` / `Load` / `Run` click handlers. |
| **Canvas HiDPI Resize Flicker** when toggling Maximize (`m`) or Fullscreen | Brief blank frame or shifted pan center on resize | Preserve world center `(centerX, centerY)` across `ResizeObserver` callbacks and synchronously redraw both canvases in the same animation frame. |
| **Overlapping Aircraft Labels & Click Ambiguity** | User drags wrong label when two labels overlap | Sort `HitRegistry` in reverse render order (top-most wins), bring dragged aircraft to front of draw order, and highlight the target under the cursor before pointer down. |
| **`erasableSyntaxOnly` discipline** | Accidental TS runtime-transform features (`enum`, parameter properties) break erasable-TS goal | Enable `"erasableSyntaxOnly": true` in `deno.json` so `deno check` enforces it automatically. |
