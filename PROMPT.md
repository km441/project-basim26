# Task Prompt: Technical Design Specification & Implementation Plan — Web-Based ATC Radar Display

You are acting as a **Principal Software Architect** tasked with designing a modern, standalone implementation of the web-based Air Traffic Control (ATC) radar training display described in `Master's Thesis.pdf` (*"Entwurf und prototypische Implementierung einer webbasierten Radaranzeige für Flugverkehrskontrollsimulationen"*, Jan Fiegert, 2015, DFS / Hochschule Darmstadt).

> **Important Scope Boundary**: This task is **architecture, technical specification, and implementation planning ONLY**. Do **not** write production implementation code yet (small interface/schema/protocol snippets in the spec are welcome). Stop after producing the design documents so they can be reviewed and approved before Phase 1 begins.

---

## 1. Context & Source Reference

- Primary specification source: `Master's Thesis.pdf` in the repository root.
  - *Note on PDF inspection*: The PDF uses embedded Latin Modern CID fonts without a `ToUnicode` CMap, so naive `pdftotext` produces shifted/garbled glyphs on body text. If you inspect the PDF directly, render pages visually (e.g., `pdftoppm`) or inspect key figures (Figs. 11, 13, 26–36, 37–40) rather than relying on raw text extraction.
- The original 2015 prototype connected to DFS's proprietary Linux-only NEWSIM stack (`ATCoach`, `ATSetup`, `SimControlD`, server-side VRR/TTS). Because that backend is unavailable here, we are designing a **complete, self-contained system** consisting of:
  1. A **Web Radar Client** faithfully implementing the thesis's functional requirements (Appendix A, Req. 1–39).
  2. A **Dedicated Simulated ATC Backend Server** replacing `SimControlD`/`ATCoach`/`ATSetup` with realistic German-style training airspace, XML maps, live WebSocket aircraft telemetry, simulation lifecycle control, and ATC clearance handling.

---

## 2. Technology Stack & Constraints

- **Runtime & Toolchain**: **Deno (2.x)** for the entire project:
  - Dedicated **Simulated ATC Backend Server** written for Deno (native HTTP + WebSocket server).
  - **Client development tooling & automated testing** via Deno (`deno test`, `@std/assert`, `deno lint`, `deno fmt`, and optional static asset serving/bundling) — **no Jasmine**, no legacy Node/jQuery toolchain.
- **Language — Modern Vanilla JavaScript**:
  - Target **modern Vanilla JavaScript (ES2024+)** as modern as possible today: native ES Modules (`import`/`export`), `const`/`let` exclusively (never `var`), native `class` / `extends` / `#private` fields, `async`/`await`, modern standard browser APIs (`Fetch`, `WebSocket`, `DOMParser`, `CanvasRenderingContext2D`, `Fullscreen API`, `localStorage`, `MediaRecorder`, Web Speech API).
  - Honor the thesis's core engineering philosophy (Ch. 1.3, 9, 10): **zero browser plugins**, **no jQuery**, and **no heavy UI frameworks** unless explicitly justified.
- **Mandatory Architecture Decision Record (ADR): Modern Vanilla JS vs. TypeScript**:
  - Revisit **Chapter 8.4–8.5** of the thesis (where the author chose ES5 + JSDoc over 2015 TypeScript due to the *"semantische Lücke"* and build-step overhead).
  - Include a dedicated, objective **ADR comparing Modern Vanilla JS (+ JSDoc `// @ts-check`) vs. TypeScript** in 2026 — specifically evaluating Deno's first-class native TypeScript support, shared client/server WebSocket protocol types, zero-build vs. lightweight bundling (`deno bundle` / esbuild), debugging with source maps, maintainability, and testing ergonomics. Conclude with a clear recommendation while keeping the architecture cleanly compatible with either choice.
- **Voice & Audio Strategy**:
  - Use **Browser Speech APIs** (`SpeechRecognition` / `webkitSpeechRecognition` for Push-to-Talk controller clearances, `SpeechSynthesis` for pilot check-ins & readbacks, and `MediaRecorder` for local `Keep`/`Play` replay of the last transmission).
  - Provide a first-class **text-command fallback** (for unsupported browsers like Firefox without live STT, or quiet/automated testing environments) routed through the exact same clearance parser and pilot readback pipeline.

---

## 3. Functional & Technical Requirements to Cover

Your specification must address all core components and requirements from the thesis (Chapters 3, 4, 6, 10, 11 & Appendix A):

### A. Mathematical & Coordinate Pipeline (Ch. 3, 4.1)
- **Sexagesimal DMS Parser**: Parse strings such as `"N48 11 13.00 E012 20 20.00"` into decimal degrees.
- **Stereographic Projection**: Implement Snyder's stereographic projection (WGS84 reference ellipsoid / spherical approximation per Ch. 3.1, Eqs. 1–3) with configurable projection tangent point `(λ₀, φ₁)`.
- **Window-to-Viewport Canvas Transform**: World `(x, y)` ↔ Canvas `(i, j)` transformation (Eqs. 4–10) including inverse transform for cursor-centered zooming, panning, and hit-testing, plus viewport clipping.
- **Unit Test Baseline**: Validate against **Snyder (1987, p. 158)** tabulated reference values reproduced in Thesis Fig. 7 (latitudes `0°–90°`, longitudes `0°–40°`).

### B. Supervisor & Simulation Lifecycle (Ch. 6.1, 11.1; Req. 1–9, 24–25)
- Connection controls: `Connect` / `Disconnect` (clears canvas on disconnect; auto-selects last or default exercise on connect).
- Guided left-to-right control bar matching the session lifecycle:
  - Exercise selector dropdown, Voice/Language model selector (e.g. `DE6-G` / `en-US` / `de-DE`), `Load`, `Run`, simulation speed/rate control, `Pause`/`Resume`, `Terminate`, `Disconnect`, `Fullscreen`, `Playback` (last PTT recording).
- Explicit **finite state machine** driving which controls are enabled/disabled in every state (`Disconnected → Connected → Loading → Ready → Running ↔ Paused → Terminated`), ensuring visual feedback and preventing invalid transitions.
- `Maximize` mode (keyboard shortcut hides chrome so radar fills browser viewport) and `Fullscreen` mode (Browser Fullscreen API).

### C. XML Map Schema, Parser & Layer System (Ch. 6.5, 10.4, 11.3; Req. 10, 26–27, 31)
- Define a clean, NEWSIM-inspired **XML map format** loaded via HTTP `fetch` and parsed client-side with `DOMParser`.
- Supported map primitives: **Fixes (waypoints)**, **Airports**, **Runways**, **Navaids (VOR/NDB)**, **Polygons (airspaces/sectors/CTR)**, **Lines (airways)**, **Circles**, **Arcs**, plus per-element colors, line styles, and descriptions/labels.
- **Map-Layer Controls**: Interactive button grid below the radar canvas showing all layers from the map file, highlighting active layers, truncating long names with full-name hover tooltips, and toggling layer visibility live.
- Keyboard shortcut `d` toggles map element descriptions/labels.

### D. Dual-Canvas Radar Renderer & Interactions (Ch. 6.4, 10.5, 10.7, 11.2; Req. 10–23, 28–31)
- **Dual-Canvas Architecture**: Two absolutely stacked `<canvas>` elements — bottom static map canvas (re-rendered only on pan, zoom, resize, theme change, or layer toggle) and top dynamic aircraft/overlay canvas (re-rendered on telemetry ticks or label interactions).
- **Display Quality**:
  - `window.devicePixelRatio` HiDPI scaling.
  - Subpixel crisp-line alignment (`Math.floor(coord) - 0.5`) when `devicePixelRatio === 1`.
  - **Dark (Negative) vs. Daylight (Positive)** color themes toggled via keyboard shortcut `i` (faithful to Figs. 37 & 39).
- **Aircraft Target Rendering**:
  - Head symbol (square) at current position.
  - 4 previous positions rendered as small history squares (Req. 19).
  - 1-minute speed vector line in heading direction (Req. 18), toggled via shortcut `s` (Req. 29).
  - Multi-line **Aircraft Label** containing: callsign, ground speed, flight level (altitude), climb/descent/level indicator (`↑`/`↓`/level), ROC/ROD, aircraft type, controlling sector / destination (Req. 20).
  - **Leader Line**: Segment from head symbol toward the center of the label's bounding box, clipped to stop cleanly at the bounding-box edge (Req. 21, Fig. 33).
- **Interactive Hit-Testing & Manual Label Deconflicting** (Req. 22–23):
  - *Modernization note*: The thesis used the experimental `CanvasRenderingContext2D.addHitRegion()` API (Ch. 10.7, Fig. 34), which was later **removed/deprecated from browsers**. Design a clean, accurate geometric bounding-box hit-testing engine (`measureText` + cached label rects) supporting hover highlighting (Req. 22) and click-and-drag Manual Label Deconflicting with live leader-line updates (Req. 23).
- **Level Bands Altitude Filter** (Req. 28):
  - Dual-thumb **multislider** between the Supervisor bar and Radar canvas defining three altitude bands (lower / active middle sector / upper); aircraft outside the middle band are visually dimmed.
- **HUD Overlays & Status Bar**:
  - Prominent transient status messages on canvas (e.g., after `Load`, Req. 13).
  - Bottom-left **Simulation Clock** (`HH:MM:SS`, 1-second updates, freezes on pause, Req. 16).
  - Bottom-right **PTT (red square)** and **TTS (green square)** indicator blocks (Req. 14–15).
  - **Message Line** between radar and layer bar showing simulator status, recognized VRR clearances, and pilot TTS readbacks, auto-clearing after a configurable timeout (Req. 36).

### E. Voice & Audio Subsystem (Ch. 6.3, 10.8, 11.4; Req. 4, 14–15, 32–35)
- Abstract audio interface inspired by Fig. 36 (`SimAudio`) encapsulating browser capability checks and graceful fallbacks.
- **PTT (`Space` key hold)**: Activates red PTT indicator, captures speech via Web Speech `SpeechRecognition` AND records audio via `MediaRecorder` for local `Keep`/`Play` replay (Req. 32–34).
- **TTS Pilot Readbacks**: Plays pilot initial check-ins and clearance readbacks via `SpeechSynthesis`, activates green TTS indicator, and **disables PTT while playback is active** (Req. 15, 35).
- **Text-Command Fallback**: Always-accessible command input allowing users (or automated tests) to submit ATC clearances by typing, producing the same Message Line output, backend command execution, and pilot TTS readback.
- **ATC Clearance Grammar**: Define the supported training phraseology (e.g., callsign + `climb/descend flight level <FL>`, `turn left/right heading <HDG>`, `fly direct <FIX>`, `reduce/increase speed <KTS>`).

### F. Dedicated Deno Simulated ATC Backend Server (Ch. 5, 10.2–10.3, 10.9)
- **HTTP Server**: Serves client assets, exercise catalog (`GET /api/exercises`), XML map files (`GET /api/maps/:id`), and server default configuration (`GET /api/config`).
- **WebSocket Server & JSON Protocol**: Bidirectional JSON message protocol with explicit message types (`envelope: { type, timestamp, payload }`), schema validation, and clean client-side deserialization (revisiting Ch. 10.3).
- **ATC Simulation Engine**:
  - Exercise loader with at least 2 realistic sample training exercises (e.g., Langen/Frankfurt-inspired training sector with XML map layers, fixes, airways, airports, and 6–12 aircraft on realistic flight plans).
  - Tick-based kinematic engine updating aircraft lat/lon, altitude (respecting ROC/ROD and target FL), heading (respecting standard turn rates), ground speed, and 4-point position history, scaling smoothly with the simulation speed multiplier.
  - Clearance interpreter & pilot state machine: validates clearances against active aircraft/fixes, updates target state, and emits pilot readback events (or "say again" / error feedback on unrecognized commands).

### G. Persistence & Configuration (Ch. 6.7, 10.6)
- `localStorage` persistence for user preferences (pan/zoom viewport, active map layers, dark/daylight theme, altitude band bounds, last selected exercise) merged with server-provided defaults.

---

## 4. Required Deliverables

Create the following design artifacts in a `docs/` directory (or propose and create a clean `docs/` structure):

1. **`docs/ARCHITECTURE.md`** — Comprehensive Technical Design Specification covering:
   - System context & component architecture diagrams (Mermaid).
   - Detailed design of every subsystem listed in Section 3 (math, state machines, XML map schema, WebSocket JSON protocol contract with concrete message examples, dual-canvas rendering & hit-testing design, voice/audio + fallback pipeline, backend simulation physics & clearance grammar, `localStorage` config schema).
   - Explicit mapping of **Thesis Requirements 1–39** (Appendix A) to components and verification methods, plus a scripted walkthrough ("Regieanweisung") covering Req. 40–42.
2. **`docs/ADR-001-js-vs-typescript.md`** — Architecture Decision Record thoroughly analyzing **Modern Vanilla JS (+ JSDoc) vs. TypeScript** in a Deno 2.x + modern browser context, directly contrasting with Chapter 8 of the 2015 thesis and ending with a clear recommendation for user sign-off.
3. **`docs/IMPLEMENTATION_PLAN.md`** — Phased, vertical-slice implementation roadmap including:
   - Proposed repository directory structure and `deno.json` task/test configuration.
   - 5–6 incremental phases (from math/projection + unit tests → XML maps & dual-canvas radar → Deno simulated ATC server & WebSocket protocol → interactive labels, level bands & supervisor controls → Web Speech/Audio + text fallback → acceptance testing & polish).
   - Per-phase deliverables, automated `deno test` criteria, manual acceptance checks, and key technical risks/mitigations.

---

## 5. Quality Bar & Working Guidelines

- Be concrete: define exact JSON message schemas, XML map element tags/attributes, keyboard shortcuts, state transitions, and function/module boundaries so an engineer (or coding agent) can implement directly from the spec without guesswork.
- Call out every intentional modernization relative to the 2015 thesis (e.g., replacing deprecated `addHitRegion`, replacing Jasmine with `deno test`, replacing jQuery Ajax with `fetch`, replacing ES5 prototype hacks with ES2024 classes, replacing Linux NEWSIM with the Deno simulator) and explain why.
- Flag any open design questions or trade-offs concisely at the end for user approval before implementation starts.
