# Technical Design Specification — Web-Based ATC Radar Display

**Project**: Standalone Modern Implementation of the DFS Web-Based Synthetic Data Display (SDD)  
**Source Baseline**: `Master's Thesis.pdf` (*Entwurf und prototypische Implementierung einer webbasierten Radaranzeige für Flugverkehrskontrollsimulationen*, Jan Fiegert, 2015)  
**Runtime**: Deno `2.9.8` (Server, Shared Modules, Bundler, Testing) + Modern Evergreen Browsers (Chrome, Firefox, Safari, Edge)  
**Language**: Erasable TypeScript (`6.0.3`, strict mode, ES2024+ output via native `deno bundle --platform=browser --sourcemap` — per accepted [ADR-001](./ADR-001-js-vs-typescript.md))

---

## 1. System Overview & Architectural Topology

In the 2015 thesis (Ch. 5, Fig. 11), the browser radar client communicated over HTTP/Ajax and WebSockets with DFS's Linux-only NEWSIM host (`ATCoach`, `ATSetup`, `SimControlD`, and server-side VRR/TTS).

To make this system completely self-contained, portable, and runnable with a single `deno task dev` command, we replace the Linux NEWSIM host with a **Dedicated Deno Simulated ATC Backend Server**, while preserving the exact architectural separation between **static HTTP assets/maps** and **real-time bidirectional WebSocket telemetry/control** (Ch. 5–6).

### 1.1 High-Level System Context

```mermaid
flowchart LR
    subgraph Browser["Browser Client (Zero Plugins, Native Web APIs)"]
        UI["Supervisor & UI Chrome"]
        Radar["Dual-Canvas Radar Engine"]
        XML["XML Map Parser (DOMParser)"]
        Audio["SimAudio (Web Speech + MediaRecorder + Text Fallback)"]
        WSClient["WebSocket Protocol Client"]
        Config["Config Store (localStorage)"]
    end

    subgraph DenoServer["Deno Simulated ATC Backend Server"]
        HTTP["HTTP Server (Static Assets, Maps, Exercises, Config)"]
        WSSrv["WebSocket Gateway (SimControlD Equivalent)"]
        SimEngine["ATC Simulation Engine (ATCoach Equivalent)"]
        Clearance["ATC Clearance Parser & Pilot State Machine"]
        DataStore[("maps/*.xml & exercises/*.json")]
    end

    UI --> WSClient
    Radar --> XML
    XML -->|"HTTP GET /api/maps/:id"| HTTP
    Config -->|"HTTP GET /api/config"| HTTP
    Audio --> WSClient
    WSClient <-->|"WebSocket JSON (ws://.../ws)"| WSSrv
    HTTP --> DataStore
    WSSrv <--> SimEngine
    WSSrv <--> Clearance
    Clearance <--> SimEngine
    SimEngine --> DataStore
```

### 1.2 Client Component Architecture (Modernized Thesis Fig. 13)

```mermaid
flowchart TB
    User(("ATC Trainee / User"))

    subgraph Client["Web Radar Client (ES Modules)"]
        App["App Bootstrap & Event Bus"]
        Sup["Supervisor Controller (Lifecycle FSM)"]
        Proto["WebSocket Client & Message Codec"]
        Audio["SimAudio Facade (STT / TTS / MediaRecorder / Text)"]
        Radar["Radar Viewport & Dual-Canvas Renderer"]
        Hit["Geometric Hit-Testing & Label Deconflicter"]
        Parser["XML Map Parser & Layer Registry"]
        Proj["Stereographic Projection & Viewport Math (shared)"]
        Cfg["Config Manager (localStorage + Server Defaults)"]
    end

    User --> Sup
    User --> Audio
    User --> Radar
    User --> Hit

    Sup --> Proto
    Audio --> Proto
    Radar --> Parser
    Radar --> Proj
    Radar --> Hit
    Parser --> Proj
    Proto --> App
    App --> Sup
    App --> Radar
    App --> Audio
    Cfg -.-> Sup
    Cfg -.-> Radar
    Cfg -.-> Parser
```

### 1.3 Intentional Modernizations vs. 2015 Thesis

| 2015 Thesis Approach | Modern 2026 Design | Rationale |
| :--- | :--- | :--- |
| Linux NEWSIM (`ATCoach`/`ATSetup`/`SimControlD` + UFA binary multicast) | Dedicated **Deno HTTP + WebSocket ATC Simulator** | Self-contained, zero proprietary dependencies, deterministic kinematics & exercises. |
| ES5.1 (`var`, IIFEs, `_extends`, prototype boilerplate) | **Erasable TypeScript (ES2024+ output)** via native `deno bundle --platform=browser --sourcemap` ([ADR-001](./ADR-001-js-vs-typescript.md)) | Native classes/modules eliminate all Ch. 8.2–8.3 workarounds while adding strict coordinate-space & protocol safety with zero external build tools. |
| jQuery (`$.ajax`, DOM wrappers) | Native `fetch()`, `DOMParser`, `querySelector`, `EventTarget` | Modern browsers standardize all APIs jQuery abstracted in 2015 (Ch. 9.2 footnote 23 predicted this!). |
| `CanvasRenderingContext2D.addHitRegion()` (Ch. 10.7) | **Geometric AABB Hit-Testing Engine** | `addHitRegion` was deprecated and removed from browsers; geometric hit-testing is deterministic, fast, and works identically across all browsers. |
| Server-side VRR/TTS audio streaming over WebSockets | **Web Speech API (`SpeechRecognition` + `SpeechSynthesis`) + `MediaRecorder` Keep/Play + Text Fallback** | Zero server audio-codec/DSP drift (Ch. 10.8) while fulfilling Req. 4, 14–15, 32–35 natively in browser. |
| Jasmine browser test runner (Ch. 4.1) | **Deno built-in test runner (`deno test` + `@std/assert`)** | Fast CLI execution, CI-ready, tests shared client + server modules identically. |

---

## 2. Mathematical & Coordinate Pipeline (Thesis Ch. 3 & 4.1)

All projection and coordinate math lives in `shared/projection/` so both the browser client and Deno unit tests import the exact same pure functions.

### 2.1 Sexagesimal DMS Parser (`shared/projection/dms.ts`)
Parses aviation coordinate strings into decimal degrees (Thesis Ch. 4.1, Fig. 6):
- **Input format**: `"N48 11 13.00 E012 20 20.00"` (also tolerates single-coordinate strings `"N48 11 13.00"` or `"S33 52 08.00 W151 12 33.50"`).
- **Formula**:
  $$\text{decimal} = \text{sign} \times \left(\text{deg} + \frac{\text{min}}{60} + \frac{\text{sec}}{3600}\right), \quad \text{sign} = \begin{cases}+1 & \text{N, E} \\ -1 & \text{S, W}\end{cases}$$
- **Reference test vector (Fig. 6)**: `"N48 11 13.00 E012 20 20.00"` → `{ lat: 48.186944, lon: 12.338889 }` (tolerance `1e-5`).
- Throws a structured `CoordinateParseError` on malformed hemispheres, out-of-range degrees/minutes/seconds (`lat ∉ [-90, 90]`, `lon ∉ [-180, 180]`, `min/sec ∉ [0, 60)`).

### 2.2 Stereographic Projection (`shared/projection/stereographic.ts`)
Implements the **spherical conformal stereographic projection** from Thesis Ch. 3.1.1 (Eqs. 1–3, Snyder 1987, p. 155–158) — matching the thesis equations and Snyder Fig. 7 directly with negligible (`< 0.05%`) sector distortion:

Given tangent center $(\phi_1, \lambda_0)$ in radians, scale factor $k_0 = 1$, radius $R$ (default WGS84 semi-major axis $R = 6\,378\,137\text{ m}$ per Thesis Fig. 3, or configurable $R = 1$ for Snyder unit-sphere tests):

$$k = \frac{2 k_0}{1 + \sin\phi_1 \sin\phi + \cos\phi_1 \cos\phi \cos(\lambda - \lambda_0)}$$
$$x = R \cdot k \cdot \cos\phi \cdot \sin(\lambda - \lambda_0)$$
$$y = R \cdot k \cdot \left[\cos\phi_1 \sin\phi - \sin\phi_1 \cos\phi \cos(\lambda - \lambda_0)\right]$$

- **Inverse Projection** (`toGeo(x, y) → { lat, lon }`): Also implemented (Snyder 1987, p. 157) so cursor coordinates can be mapped back to lat/lon for diagnostics and range/bearing tools:
  $$\rho = \sqrt{x^2 + y^2}, \quad c = 2 \arctan\left(\frac{\rho}{2 R k_0}\right)$$
  $$\phi = \arcsin\left(\cos c \sin\phi_1 + \frac{y \sin c \cos\phi_1}{\rho}\right)$$
  $$\lambda = \lambda_0 + \arctan2\left(x \sin c,\ \rho \cos\phi_1 \cos c - y \sin\phi_1 \sin c\right)$$
- **Snyder Reference Verification (Thesis Fig. 7, p. 21)**: With $R = 1, k_0 = 1, \phi_1 = 0^\circ, \lambda_0 = 0^\circ$, unit tests verify every row/column of Snyder's equatorial table to 5 decimal places (e.g., $\phi = 50^\circ, \lambda = 10^\circ \Rightarrow x = 0.13670, y = 0.93819$; $\phi = 90^\circ, \lambda = 0^\circ \Rightarrow x = 0.00000, y = 2.00000$).
- **Operational Default Center**: Configurable per map XML (`<projection lat="50.033333" lon="8.570556" />`, centered on Frankfurt/Langen sector EDDF), keeping conformal distortion negligible (< 0.05%) across the entire German airspace sector.

### 2.3 Window-to-Viewport Canvas Transform (`client/radar/viewport.ts`)
Implements Thesis Ch. 3.2 (Eqs. 4–10, Fig. 4) with world-space meters `(x, y)` mapped to CSS canvas pixels `(i, j)` (note the inverted Y-axis):

- **Initialization** from clipping bounds `{ width, height, centerX, centerY }`:
  $$s_x = \frac{\text{canvas.cssWidth}}{\text{clipping.width}}, \quad s_y = \frac{\text{canvas.cssHeight}}{\text{clipping.height}}, \quad \text{scale} = \min(s_x, s_y)$$
  $$o_i = \frac{\text{canvas.cssWidth}}{2} - \text{centerX} \cdot \text{scale}, \quad o_j = \frac{\text{canvas.cssHeight}}{2} + \text{centerY} \cdot \text{scale}$$
- **Forward Transform (`worldToCanvas`)**:
  $$i = x \cdot \text{scale} + o_i, \qquad j = -y \cdot \text{scale} + o_j$$
- **Inverse Transform (`canvasToWorld`)**:
  $$x = \frac{i - o_i}{\text{scale}}, \qquad y = -\frac{j - o_j}{\text{scale}}$$
- **Zooming around Cursor `(ci, cj)`** (Req. 12): Compute `before = canvasToWorld(ci, cj)`, apply clamped multiplicative zoom factor (`scale = clamp(scale * factor, minScale, maxScale)`), then recompute `oi = ci - before.x * scale`, `oj = cj + before.y * scale` so the point under the mouse remains stationary.
- **Panning** (Req. 11): On pointer drag delta `(di, dj)`, update `oi += di`, `oj += dj`.
- **Viewport Clipping**: Compute visible world AABB `[worldLeft, worldRight] × [worldBottom, worldTop]` plus a small pixel margin (e.g. `40px / scale`) to cull off-screen fixes/labels quickly.

---

## 3. Supervisor & Simulation Lifecycle FSM (Thesis Ch. 6.1, 11.1; Req. 1–9, 24–25)

### 3.1 Lifecycle State Machine

```mermaid
stateDiagram-v2
    [*] --> Disconnected
    Disconnected --> Connecting: "Click Connect"
    Connecting --> Connected: "WS open + catalog received"
    Connecting --> Disconnected: "WS error / timeout"
    Connected --> Loading: "Click Load (exercise + voiceModel)"
    Loading --> Ready: "Server sim:state=ready"
    Loading --> Connected: "Server error"
    Ready --> Running: "Click Run"
    Ready --> Connected: "Click Terminate / Change exercise"
    Running --> Paused: "Click Pause"
    Paused --> Running: "Click Resume (Run)"
    Running --> Terminated: "Click Terminate"
    Paused --> Terminated: "Click Terminate"
    Terminated --> Loading: "Click Load (reload exercise)"
    Terminated --> Connected: "Select another exercise"
    Connected --> Disconnected: "Click Disconnect / WS close"
    Loading --> Disconnected: "Click Disconnect / WS close"
    Ready --> Disconnected: "Click Disconnect / WS close"
    Running --> Disconnected: "Click Disconnect / WS close"
    Paused --> Disconnected: "Click Disconnect / WS close"
    Terminated --> Disconnected: "Click Disconnect / WS close"
```

### 3.2 Guided Left-to-Right Supervisor Control Bar (Thesis Fig. 38)

Controls are ordered left-to-right following the session workflow. Every control's enabled state is derived strictly from the FSM state (never ad-hoc DOM toggles):

| Control | `Disconnected` | `Connected` / `Terminated` | `Loading` | `Ready` | `Running` | `Paused` |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **Exercise `<select>`** | Disabled | Enabled | Disabled | Enabled | Disabled | Disabled |
| **Voice Model `<select>`** | Disabled | Enabled | Disabled | Enabled | Disabled | Disabled |
| **Load** | Disabled | Enabled (if exercise selected) | Disabled | Disabled | Disabled | Disabled |
| **Run / Resume** | Disabled | Disabled | Disabled | Enabled (`Run`) | Disabled | Enabled (`Resume`) |
| **Speed (`1x`–`4x`)** | Disabled | Disabled | Disabled | Enabled | Enabled | Enabled |
| **Pause** | Disabled | Disabled | Disabled | Disabled | Enabled | Disabled |
| **Terminate** | Disabled | Disabled | Disabled | Enabled | Enabled | Enabled |
| **Connect / Disconnect** | `Connect` (Enabled) | `Disconnect` (Enabled) | `Disconnect` (Enabled) | `Disconnect` (Enabled) | `Disconnect` (Enabled) | `Disconnect` (Enabled) |
| **Fullscreen** | Disabled | Disabled | Disabled | Enabled | Enabled | Enabled |
| **Playback (Keep/Play)** | Disabled | Enabled if clip stored | Disabled | Enabled if clip stored | Enabled if clip stored | Enabled if clip stored |

**State-transition side effects (Appendix A)**:
- On **Connect** (Req. 1): Toggle button text to `Disconnect`, fetch exercise catalog, auto-select last persisted exercise (or default), fetch and render its XML map immediately.
- On **Disconnect** (Req. 2): Toggle button text to `Connect`, close WebSocket, clear both canvases and aircraft state.
- On **Load** (Req. 5, 13): Disable all controls during load, display prominent canvas status banner (`"Loading exercise..."`), then when server reports `ready`, enable `Run`, show `"Exercise loaded — ready"` banner, and play short audible audio-ready chime via Web Audio API.
- On **Run** (Req. 6): Start simulation clock, render moving targets, enable `Pause`, `Terminate`, `Fullscreen`, keyboard shortcuts, and PTT (`Space`).
- On **Terminate** (Req. 9): Clear all aircraft from the dynamic canvas, **keep the static map visible**, reset clock, allow re-loading the same or another exercise.

### 3.3 Keyboard Shortcuts (Req. 6, 24, 29–32)
Active when focus is not inside a text input (except `Escape` to exit Maximize/blur input):
- `Space` (hold): Push-to-Talk (PTT) — active only in `Running` state when TTS is idle (Req. 15, 32).
- `s`: Toggle 1-minute speed vectors on/off (Req. 29).
- `i`: Toggle Positive (Daylight) / Negative (Dark) display mode (Req. 30).
- `d`: Toggle map element descriptions/labels on/off (Req. 31).
- `m`: Toggle **Maximize** mode (hides Supervisor, Level Bands, Message Line, and Map-Layer bar so the radar fills 100% of the browser viewport; resizes canvases dynamically, Req. 24).

---

## 4. XML Map Schema, Client Parser & Layer System (Thesis Ch. 6.5, 10.4, 11.3)

### 4.1 NEWSIM-Inspired XML Map Schema (`maps/*.xml`)
Maps are stored as static XML files on the Deno server, fetched via `fetch('/api/maps/<id>')`, and parsed client-side via `new DOMParser().parseFromString(xmlText, 'application/xml')`.

```xml
<?xml version="1.0" encoding="UTF-8"?>
<radarMap id="langen-training" name="Langen Training Sector (EDGG)">
  <projection centerLat="N50 02 00.00" centerLon="E008 34 14.00" initialSpanMeters="320000" />
  <layers>
    <layer id="BASIC" name="Basic Sector Boundaries" defaultVisible="true">
      <polygon id="EDGG_SECTOR" label="EDGG S1" color="#4a6fa5" lineStyle="solid" closed="true">
        <point pos="N50 55 00.00 E007 15 00.00" />
        <point pos="N50 58 00.00 E010 05 00.00" />
        <point pos="N49 12 00.00 E009 55 00.00" />
        <point pos="N49 15 00.00 E007 10 00.00" />
      </polygon>
    </layer>
    <layer id="ATS_ROUTES" name="ATS Routes &amp; Airways" defaultVisible="true">
      <line id="T161" label="T161" color="#3b5e7a" lineStyle="dashed">
        <point pos="N50 40 12.00 E007 45 00.00" />
        <point pos="N50 02 00.00 E008 34 14.00" />
        <point pos="N49 32 45.00 E009 28 30.00" />
      </line>
    </layer>
    <layer id="FIXES" name="Reporting Points &amp; Fixes" defaultVisible="true">
      <fix id="PSA" name="SPESSART" pos="N49 55 15.00 E009 20 54.00" color="#8fa8c8" />
      <fix id="KNG" name="KOENIG" pos="N49 46 30.00 E008 59 12.00" color="#8fa8c8" />
    </layer>
    <layer id="AIRPORTS" name="Airports &amp; Runways" defaultVisible="true">
      <airport id="EDDF" name="Frankfurt" pos="N50 01 59.00 E008 34 14.00" color="#7aa2c4" />
      <runway id="EDDF_07C" label="07C/25C" startPos="N50 01 38.00 E008 32 03.00" endPos="N50 02 22.00 E008 35 12.00" color="#a0b8d0" />
    </layer>
    <layer id="CTR" name="Control Zones &amp; TMA" defaultVisible="false">
      <circle id="EDDF_TMA" label="TMA 25NM" centerPos="N50 01 59.00 E008 34 14.00" radiusNm="25" color="#6a8a5e" lineStyle="dotted" />
      <arc id="ILS_ARC" label="DME ARC" centerPos="N50 01 59.00 E008 34 14.00" radiusNm="12" startDeg="45" endDeg="135" color="#6a8a5e" />
    </layer>
    <layer id="NAVAIDS" name="VOR / NDB Navaids" defaultVisible="false">
      <navaid id="FFM" type="VOR" name="Frankfurt VOR" pos="N50 03 13.00 E008 38 13.00" color="#8fa8c8" />
    </layer>
  </layers>
</radarMap>
```

### 4.2 Client Parsing Pipeline (`client/map/xml-map-parser.ts`)
Follows the 4-step pipeline from Thesis Ch. 6.5:
1. Validate XML DOM (`parsererror` check) and read `<projection>` metadata to instantiate `StereographicProjection`.
2. Iterate `<layer>` elements and extract each primitive (`fix`, `airport`, `runway`, `navaid`, `line`, `polygon`, `circle`, `arc`), normalizing attributes (`color`, `lineStyle`, `label`/`name`).
3. Immediately convert all geographic DMS positions into projected Cartesian world meters `(x, y)` (and convert `radiusNm` → meters via `1 NM = 1852 m`) once at load time so rendering never re-projects static map geometry.
4. Store in an immutable `ParsedMap` structure indexed by `layer.id`, accompanied by a reactive visibility `Set<string>` initialized from `defaultVisible` (overridden by saved `localStorage` state for that map).

### 4.3 Map-Layer Control Bar (Req. 26–27)
- Rendered in a compact wrapping grid below the Message Line (matching Thesis Fig. 40).
- One toggle button per map layer:
  - Active layers highlighted with accent styling (`aria-pressed="true"`).
  - Long names truncated with CSS `text-overflow: ellipsis` (`max-width: 72px`) and full layer name provided via native `title` tooltip.
  - Clicking toggles visibility, updates `localStorage`, and triggers a redraw of the **static map canvas only**.

---

## 5. Dual-Canvas Radar Renderer & Interaction Engine (Ch. 10.5, 10.7, 11.2)

### 5.1 Stacked Dual-Canvas Setup
Two `<canvas>` elements are stacked identically (`position: absolute; inset: 0`) inside `#radar-container`:
1. **`#map-canvas` (Bottom Layer — Static)**: Draws background fill + visible map layers (polygons, lines, circles, arcs, runways, airports, navaids, fixes, and optional descriptions when `showDescriptions` is true). Redrawn **only** on pan, zoom, resize, theme switch (`i`), description toggle (`d`), or layer toggle.
2. **`#radar-canvas` (Top Layer — Dynamic, transparent background)**: Draws aircraft history dots, speed vectors, head symbols, clipped leader lines, 3-line aircraft labels, prominent transient banners, simulation clock (bottom-left), and PTT/TTS status squares (bottom-right). Redrawn on telemetry ticks, hover/drag interactions, altitude band filter changes, clock ticks, or PTT/TTS state changes.

### 5.2 HiDPI Scaling & Crisp Lines (Thesis Ch. 10.5, Figs. 28–30)
On container `ResizeObserver` events:
```js
const dpr = window.devicePixelRatio || 1;
const { width, height } = container.getBoundingClientRect();
for (const canvas of [mapCanvas, radarCanvas]) {
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
```
- Helper `snap(coord, dpr)`: returns `dpr === 1 ? Math.floor(coord) - 0.5 : coord` for crisp 1px horizontal/vertical symbols (`Kopfsymbol`, fix crosses, axis-aligned lines) per Thesis Fig. 28.

### 5.3 Visual Themes & Workstation Chrome (Req. 30; Figs. 37–40)

The surrounding UI chrome (Supervisor bar, dual-thumb Level Bands slider, Message Line + inline Command Input, and Map-Layer grid) uses a **modernized ATC workstation aesthetic** (clean dark/light CSS custom properties, crisp typography, clear focus/active states) while preserving the **exact thesis layout and authentic navy/parchment radar canvas palette** from Figs. 37 & 39:

| Element | Dark / Negative Mode (Default, Fig. 37) | Daylight / Positive Mode (`i`, Fig. 39) |
| :--- | :--- | :--- |
| Canvas Background | `#07223d` (deep ATC radar navy) | `#f4f1e1` (warm daylight parchment) |
| Map Lines / Airways | `#2d587c` (muted steel blue) | `#a4a89c` (soft olive-grey) |
| Sector Polygons | `#4f7744` / `#5e7f9e` | `#9db06b` / `#8f9ea8` |
| Fixes / Symbols | `#6ea0c8` (crisp triangles/crosses) | `#6f786c` |
| Aircraft (In-Band) | `#4ec3ff` (bright cyan-blue) | `#1e6bb8` (high-contrast aviation blue) |
| Aircraft (Out-of-Band / Dimmed) | `rgba(78, 195, 255, 0.35)` | `rgba(30, 107, 184, 0.32)` |
| Aircraft (Hovered / Selected) | `#ffd166` (vivid amber-yellow) | `#d97706` (strong amber) |
| Simulation Clock | `#c8d8e8` monospace | `#2b3036` monospace |
| PTT / TTS Squares | Idle `#3b5268`, PTT `#e63946`, TTS `#2ec4b6` | Idle `#a8adb5`, PTT `#dc2626`, TTS `#16a34a` |

### 5.4 Aircraft Target Anatomy & Clipped Leader Line (Req. 17–21; Figs. 32–33)
For each aircraft at screen position `(hx, hy)`:
1. **History Trail (Req. 19)**: Last 4 recorded `(lat, lon)` positions projected to screen and rendered as small `3×3 px` squares (fading opacity optional or uniform subtle squares matching Fig. 32).
2. **Speed Vector (Req. 18, 29)**: When `showSpeedVector` is true, draw line from `(hx, hy)` to the projected position **60 seconds ahead** along current heading and ground speed:
   $$\Delta d_{\text{1min}} = \text{groundSpeedKt} \times \frac{1852}{60}\text{ meters}$$
3. **Head Symbol (`Kopfsymbol`, Req. 17)**: Filled/stroked `6×6 px` square centered at `(hx, hy)`.
4. **3-Line Aircraft Label (Req. 20, Figs. 32 & 39)** in crisp monospace (`11px ui-monospace, Menlo, monospace`):
   - **Line 1**: `<CALLSIGN> <GS_TENS>` (e.g., `AFR324 42` where `42` = 420 kt ground speed ÷ 10).
   - **Line 2**: `<FL><TREND> [ROC_ROD]` (e.g., `245↑ 15`, `350`, `220↓ 10`; trend symbol `↑` climbing, `↓` descending, blank when level; ROC/ROD in 100 fpm units when non-zero).
   - **Line 3**: `<TYPE> <DEST_OR_SECTOR>` (e.g., `B738 EDDF` or `A320 S1`).
5. **Label Positioning & Clipped Leader Line (Req. 21, Fig. 33)**:
   - Each aircraft maintains a user-adjustable **screen-space label offset** `(dx, dy)` (default e.g. `(+28, -28)` px relative to `(hx, hy)`), so the label moves naturally with the aircraft while preserving the user's Manual Label Deconflicting arrangement!
   - Compute tight label bounding box `box = { x, y, w, h }` using `ctx.measureText(line).width` across all 3 lines + `padding = 4px`, with center `(cx, cy) = (box.x + box.w / 2, box.y + box.h / 2)`.
   - Compute the **ray-AABB intersection** along the vector `v = (cx - hx, cy - hy)`:
     - If `(hx, hy)` lies inside `box`, draw no leader line.
     - Otherwise, compute the parametric entry intersection $t \in [0, 1]$ with the 4 edges of `box` (`Liang–Barsky` / slab intersection) and draw the line from `(hx, hy)` to `(hx + t * vx, hy + t * vy)`. This guarantees the leader line points straight toward the label center and stops cleanly at the invisible bounding-box perimeter (exact match to Fig. 33!).

### 5.5 Geometric Hit-Testing & Manual Label Deconflicting (Req. 22–23)
Because `CanvasRenderingContext2D.addHitRegion()` was removed from browsers, `#radar-canvas` maintains a lightweight per-frame **`HitRegistry`** (`Array<{ callsign, labelRect, headRect }>`):
- On **`pointermove`** (not dragging):
  - Check `HitRegistry` in reverse draw order (top-most first) for point-in-rect against `labelRect` or `headRect` (expanded by `4px` touch/pointer tolerance).
  - If hovered aircraft changes, update `hoveredCallsign`, set cursor to `grab`, and redraw `#radar-canvas` highlighting that target (Req. 22).
- On **`pointerdown`**:
  - If over an aircraft label, capture pointer (`setPointerCapture`), enter `draggingLabel` mode (`cursor: grabbing`), and record pointer offset from label top-left.
  - Otherwise, enter `panningMap` mode (Req. 11).
- On **`pointermove`** (while `draggingLabel`):
  - Update that aircraft's relative `(dx, dy)` offset directly in screen pixels and redraw `#radar-canvas` immediately — the leader line dynamically re-clips to the new bounding-box edge in real time (Req. 23).
- On **`pointerup` / `pointercancel`**: Release pointer capture and reset cursor.

### 5.6 Level Bands Altitude Filter (Req. 28)
- Positioned horizontally between the Supervisor bar and the Radar container (matching Thesis Fig. 37–38).
- Custom dual-thumb range control spanning `FL000` to `FL600` (step `5` FL = 500 ft), defaulting to e.g. `[FL100, FL350]` (configurable per exercise).
- Defines 3 visual bands: **Lower** (`< lowFL`), **Middle / Active Sector** (`[lowFL, highFL]`), and **Upper** (`> highFL`).
- Aircraft whose current `flightLevel` falls outside `[lowFL, highFL]` are rendered with reduced opacity/brightness (`dimmed` palette) so controllers focus immediately on traffic in their vertical sector of responsibility.

---

## 6. Voice, Speech & Audio Subsystem (Ch. 6.3, 10.8, 11.4; Req. 4, 14–15, 32–35)

### 6.1 Modular `SimAudio` Facade (Inspired by Thesis Fig. 36)
Rather than streaming raw PCM over WebSockets to a proprietary VRR server (which suffered from browser DSP latency drift in Ch. 10.8), `client/audio/sim-audio.ts` encapsulates four clean browser-native capabilities behind one unified facade:

```
SimAudioFacade
 ├── SpeechRecognitionAdapter   (window.SpeechRecognition || window.webkitSpeechRecognition)
 ├── MediaRecorderService       (navigator.mediaDevices.getUserMedia + MediaRecorder → Blob URL for Keep/Play)
 ├── SpeechSynthesisAdapter     (window.speechSynthesis → Pilot readbacks & check-ins)
 ├── ReadyChime                 (AudioContext short two-tone beep on Exercise Ready, Req. 5)
 └── TextCommandController      (Always-available fallback input box)
```

### 6.2 Push-to-Talk (`Space`) & TTS Lockout Flow

```mermaid
sequenceDiagram
    participant User as ATC Trainee
    participant UI as Radar HUD & Message Line
    participant Audio as SimAudioFacade
    participant WS as WebSocket Client
    participant Srv as Deno ATC Server

    User->>Audio: Hold Space (PTT) [ignored if TTS active]
    Audio->>UI: Set PTT indicator = RED (Req. 14)
    Audio->>Audio: Start SpeechRecognition + MediaRecorder
    User->>Audio: Release Space
    Audio->>UI: Set PTT indicator = IDLE
    Audio->>Audio: Finalize Blob -> Keep last clip & enable Playback btn (Req. 33)
    Audio->>WS: Send voice:clearance { transcript, source: "speech" }
    WS->>Srv: JSON message over WebSocket
    Srv->>Srv: Parse ATC clearance & update aircraft targets
    Srv-->>WS: voice:readback { callsign, text, accepted }
    WS-->>UI: Display readback in Message Line (Req. 36)
    WS-->>Audio: playReadBack(text)
    Audio->>UI: Set TTS indicator = GREEN & lock PTT (Req. 15, 35)
    Audio->>Audio: SpeechSynthesisUtterance speaks pilot readback
    Audio->>UI: On end -> TTS indicator = IDLE & unlock PTT
```

### 6.3 Browser Compatibility, Inline Command Fallback & Graceful Degradation
- **Chrome / Edge / Safari**: Full live `SpeechRecognition` + `MediaRecorder` (`Keep`/`Play`) + `SpeechSynthesis` + Inline Text Command Input.
- **Firefox (or denied mic permission)**: `SpeechRecognition` is detected as unavailable via feature check (Ch. 10.1.2 pattern); `MediaRecorder` (`Keep`/`Play`) and `SpeechSynthesis` still work when mic is granted.
- **Always-Visible Inline Command Input**: A compact text input sits inline beside the Message Line at all times. Users can type clearances directly (e.g., `AFR324 FL280`), and if a spoken STT transcript is unrecognized by the server, the raw transcript is **pre-filled into the input** so the controller can edit and press `Enter` to resend immediately. Pressing `Enter` or `Escape` automatically blurs the input so `Space` (PTT) and keyboard shortcuts (`s`, `i`, `d`, `m`) never collide with typing.
- **Voice Model Selector (Req. 4)**: Maps exercise/user selection (`en-US`, `en-GB`, `de-DE`, or `DE6-G` ATC preset) to `SpeechRecognition.lang` and preferred `SpeechSynthesisVoice` selection.

---

## 7. Dedicated Deno Simulated ATC Backend Server (Ch. 5, 10.2–10.3, 10.9)

### 7.1 HTTP Endpoints (`server/http-server.ts`)
Served via `Deno.serve({ port: 8080 })`. On startup (and in `--watch` dev mode), the client TypeScript entry (`client/main.ts`) is bundled via native **`deno bundle --platform=browser --sourcemap=linked`** into `dist/client.js` (+ `dist/client.js.map`):

| Endpoint | Method | Purpose |
| :--- | :---: | :--- |
| `/`, `/styles/*`, `/dist/*` | `GET` | Serves client `index.html`, CSS, and the `deno bundle` client JS + source map. |
| `/api/config` | `GET` | Returns server defaults (default exercise ID, default voice model, message-line timeout ms, radar tick interval ms). |
| `/api/exercises` | `GET` | Returns list of available exercises (`id`, `name`, `description`, `kind: "kinematic" \| "adsb-replay"`, `mapId`, `defaultVoiceModel`, `defaultLevelBand`). |
| `/api/maps/:mapId` | `GET` | Serves raw XML map document (`Content-Type: application/xml; charset=utf-8`). |
| `/ws` | `GET` (Upgrade) | Upgrades to bidirectional WebSocket session (`Deno.upgradeWebSocket`). |

### 7.2 WebSocket JSON Application Protocol (`shared/protocol.ts`)
All messages use a strict versioned JSON envelope:
```json
{
  "version": 1,
  "type": "<namespace>:<action>",
  "timestamp": 1733569200000,
  "payload": {}
}
```

#### Client → Server Messages
| `type` | `payload` | Description |
| :--- | :--- | :--- |
| `sim:load` | `{ exerciseId: string, voiceModel: string }` | Loads selected exercise on server; transitions `Connected/Terminated → Loading → Ready`. |
| `sim:start` | `{}` | Starts simulation loop; transitions `Ready → Running`. |
| `sim:pause` | `{}` | Pauses simulation clock & physics; transitions `Running → Paused`. |
| `sim:resume` | `{}` | Resumes simulation; transitions `Paused → Running`. |
| `sim:terminate` | `{}` | Stops exercise & clears tracks; transitions `* → Terminated`. |
| `sim:speed` | `{ multiplier: number }` | Sets simulation speed (`1`, `2`, `3`, `4`). |
| `voice:clearance` | `{ text: string, source: "speech" \| "text", voiceModel: string }` | Submits controller clearance transcript for parsing & execution. |

#### Server → Client Messages
| `type` | `payload` | Description |
| :--- | :--- | :--- |
| `session:welcome` | `{ sessionId: string, exercises: ExerciseSummary[], defaults: ServerDefaults }` | Sent immediately on WS connect. |
| `sim:state` | `{ state: SimState, exerciseId: string \| null, simTimeSec: number, speed: number, message?: string }` | Authoritative lifecycle state update driving Supervisor UI. |
| `radar:tracks` | `{ simTimeSec: number, aircraft: AircraftState[] }` | Periodic (1 Hz simulated) radar position report for all active aircraft. |
| `voice:readback` | `{ callsign: string \| null, accepted: boolean, commandSummary?: string, pilotText: string }` | Pilot check-in or clearance readback for Message Line + TTS playback. |
| `sim:notice` | `{ level: "info" \| "warn" \| "error", text: string, displayOnCanvas?: boolean }` | Status notification (e.g., `"Exercise loaded"`, invalid command notice). |

#### `AircraftState` Schema
```json
{
  "callsign": "AFR324",
  "spokenCallsign": "Air France three two four",
  "type": "B733",
  "destination": "EDDF",
  "sector": "S1",
  "lat": 50.1425,
  "lon": 8.8120,
  "headingDeg": 245,
  "targetHeadingDeg": 245,
  "groundSpeedKt": 420,
  "targetSpeedKt": 420,
  "flightLevel": 245,
  "targetFlightLevel": 280,
  "verticalRateFpm": 1500,
  "verticalTrend": "climbing",
  "directFix": null,
  "history": [
    { "lat": 50.1481, "lon": 8.8310 },
    { "lat": 50.1536, "lon": 8.8501 },
    { "lat": 50.1592, "lon": 8.8691 },
    { "lat": 50.1647, "lon": 8.8882 }
  ]
}
```
> **Deserialization Integrity (revisiting Thesis Ch. 10.3)**: Every incoming WebSocket message is validated through a lightweight runtime schema guard in `shared/protocol.ts` before reaching application handlers, preserving the thesis's goal of detecting protocol incompatibilities early without needing ES5 prototype-copy hacks.

### 7.3 ATC Simulation Engine, Kinematics & ADS-B Replay (`server/sim/`)
- **Unified `ExerciseSource` Abstraction**: `SimulationSession` drives any exercise implementing a common `ExerciseSource` interface (`step(dtSec)`, `getAircraft()`, `applyClearance(cmd)`), cleanly supporting two backend data drivers:
  1. **`KinematicExerciseSource`** (`server/sim/kinematics.ts`): Interactive training exercises with live clearance execution.
  2. **`AdsbReplayExerciseSource`** (`server/sim/adsb-replay.ts`): Offline-first replay of bundled **OpenSky Network state-vector recordings** (directly honoring Thesis Ch. 13, footnote 36). Interpolates/steps timestamped ADS-B snapshots around Frankfurt (`EDDF`), supports `Run`, `Pause`, `Resume`, `Speed (1x–4x)`, and `Terminate`, and responds gracefully to clearance commands with `{ accepted: false, pilotText: "ADS-B replay mode — clearances disabled" }`.
- **Per-Connection Isolation**: Each WebSocket connection owns an independent `SimulationSession` instance so multiple browser tabs can run independent exercises concurrently.
- **Tick Model**: Internal physics/replay step runs every `1000 / speed` ms (representing 1 simulated second per tick at `1x–4x`), ensuring deterministic updates and smooth 1-second simulation clock increments (Req. 16).
- **Aircraft Physics (`server/sim/kinematics.ts`)**:
  - **Turn Dynamics**: Moves `headingDeg` toward `targetHeadingDeg` (or dynamically toward bearing of `directFix` / next flight-plan waypoint) at standard rate `3°/s` taking shortest angular direction (unless `left`/`right` turn direction was explicitly instructed).
  - **Vertical Dynamics**: Moves altitude toward `targetFlightLevel * 100 ft` at aircraft-type climb/descent rate (`1500 fpm` climb / `1200 fpm` descent default, adjustable), setting `verticalTrend` (`"climbing" | "descending" | "level"`) and `verticalRateFpm`.
  - **Speed Dynamics**: Accelerates/decelerates `groundSpeedKt` toward `targetSpeedKt` at `3 kt/s`.
  - **Geodesic Position Update**: Advances `(lat, lon)` along `headingDeg` by `groundSpeedKt * 1852 / 3600 * dt` meters using spherical great-circle stepping; snapshots into the 4-item `history` ring buffer every radar sweep (every 4 simulated seconds, matching real ATC radar sweep intervals so history dots have realistic visual spacing!).
  - **Initial Pilot Check-Ins (Req. 6)**: On `sim:start` (staggered at `t = 2s, 6s, 11s...`), kinematic aircraft transmit realistic check-in messages via `voice:readback` (e.g., `"Langen Radar, Air France three two four, flight level two four zero"`).

### 7.4 ATC Clearance Grammar & Parser (`shared/clearance-parser.ts`)
Parses both **spoken English/ICAO phraseology** (including spoken number words `"two four zero"` → `240`, airline telephony names `"Air France"` → `AFR`, `"Lufthansa"` → `DLH`, `"Air Berlin"` → `BER`, `"Swiss"` → `SWR`, `"LOT"` → `LOT`) and **compact text commands** (`AFR324 FL280`, `DLH15X HDG 180`, `BER8113 DCT PSA`, `SWR5593 SPD 250`):

| Intent | Spoken Examples | Compact Text Examples | Effect & Pilot Readback |
| :--- | :--- | :--- | :--- |
| **Altitude / FL** | `"Air France three two four climb flight level two eight zero"` | `"AFR324 climb FL280"` / `"AFR324 FL280"` | Sets `targetFlightLevel = 280`; readback: `"Climbing flight level two eight zero, Air France three two four"` |
| **Heading** | `"Lufthansa one five x-ray turn left heading two one zero"` | `"DLH15X left HDG 210"` / `"DLH15X HDG 210"` | Clears `directFix`, sets `targetHeadingDeg = 210` & turn dir; readback: `"Turning left heading two one zero, Lufthansa one five x-ray"` |
| **Direct to Fix** | `"Air Berlin eight one one three proceed direct Spessart"` | `"BER8113 direct PSA"` / `"BER8113 DCT PSA"` | Validates fix against active map, sets `directFix = "PSA"`; readback: `"Proceeding direct Spessart, Air Berlin eight one one three"` |
| **Speed** | `"LOT one two one reduce speed two five zero knots"` | `"LOT121 speed 250"` / `"LOT121 SPD 250"` | Sets `targetSpeedKt = 250`; readback: `"Reducing speed two five zero knots, LOT one two one"` |
| **Compound** | `"AFR324 descend flight level one eight zero turn right heading zero nine zero"` | `"AFR324 FL180 HDG 090"` | Applies multiple instructions atomically and reads back all items. |
| **Unrecognized** | Unknown callsign or unparseable instruction | `"FOO999 magic"` | `accepted: false`, readback: `"Station calling, say again"` (or `"<Callsign>, unable, say again"`). |

### 7.5 Sample Training & Replay Exercises (`exercises/*.json`)
1. **`SEAM09_LANGEN_BASIC` (Langen Enroute / Approach Training — `kinematic`)**: Uses `maps/langen-training.xml` (Frankfurt `EDDF`, Spessart `PSA`, Koenig `KNG`, airways, CTR, TMA, runways), 8 aircraft (`AFR324`, `DLH15X`, `BER8113`, `LOT121`, `SWR5593`, `AUA6MY`, `DEPOR`, `DIEWA` — directly honoring callsigns visible in Thesis Figs. 32, 37, and 39!), default level band `FL100–FL350`.
2. **`SEAM12_CONFLICT_DESCENT` (Crossing Traffic & Sequencing — `kinematic`)**: 10 aircraft with converging tracks over `PSA` and `KNG` requiring altitude separation, heading vectors, and manual label deconflicting.
3. **`ADSB_EDDF_REPLAY` (Recorded OpenSky ADS-B Traffic Sample — `adsb-replay`)**: Offline-first bundled OpenSky-format timestamped state-vector recording around Frankfurt (`EDDF`), replayed seamlessly over the Langen map to demonstrate operational/surveillance feed compatibility (Thesis Ch. 13, fn. 36).

---

## 8. Persistence & Configuration (Thesis Ch. 6.7, 10.6)

Client preferences are persisted under `localStorage` key `atc-radar:v1:config` (wrapped in safe `try/catch` for restricted privacy modes) and merged over server defaults fetched from `GET /api/config`:

```json
{
  "lastExerciseId": "SEAM09_LANGEN_BASIC",
  "voiceModel": "en-US",
  "theme": "dark",
  "showSpeedVector": true,
  "showDescriptions": true,
  "levelBand": { "lowFL": 100, "highFL": 350 },
  "maps": {
    "langen-training": {
      "visibleLayers": ["BASIC", "ATS_ROUTES", "FIXES", "AIRPORTS"],
      "viewport": { "centerX": 0, "centerY": 0, "scale": 0.0028 }
    }
  }
}
```

---

## 9. Quality Assurance & Requirements Traceability (Thesis Ch. 4 & Appendix A)

### 9.1 Automated Unit & Integration Tests (`deno test`)
All pure domain logic, backend engines, and bundle smoke tests run headlessly under `deno test` (zero browser-driver dependencies):
- `tests/dms_test.ts` — Sexagesimal DMS parsing (including Fig. 6 reference values & error cases).
- `tests/projection_test.ts` — Stereographic forward/inverse projection against the complete **Snyder (1987, p. 158) Fig. 7 table** (`0°–90°` lat × `0°–40°` lon).
- `tests/viewport_test.ts` — Window-to-viewport forward/inverse transforms, cursor-anchored zoom, pan, clipping.
- `tests/geometry_test.ts` — Ray-to-AABB leader-line clipping (all 8 octants + interior edge case) & hit-testing priority.
- `tests/xml_map_parser_test.ts` — Parsing all map primitives (`fix`, `airport`, `runway`, `navaid`, `line`, `polygon`, `circle`, `arc`), layer defaults, malformed XML handling.
- `tests/supervisor_fsm_test.ts` — Exhaustive state transitions & button-enable matrix.
- `tests/clearance_parser_test.ts` — Spoken ICAO phraseology, phonetic callsigns, spoken numbers, compact text, compound commands, invalid inputs.
- `tests/kinematics_test.ts` — Turn direction/rate, ROC/ROD altitude convergence, speed changes, 4-dot history ring buffer, direct-to-fix routing.
- `tests/adsb_replay_test.ts` — OpenSky state-vector parsing, timestamp progression, interpolation/looping, and replay-mode clearance rejection.
- `tests/protocol_server_test.ts` — Integration test spinning up the Deno HTTP + WebSocket server on an ephemeral port, verifying `/dist/client.js` bundle smoke test, and executing `connect → load → start → clearance → readback → pause → terminate` plus ADS-B replay loading.

### 9.2 Appendix A Requirements Traceability Matrix (Req. 1–42)

| Req # | Thesis Name | Owning Module(s) | Verification |
| :---: | :--- | :--- | :--- |
| **1** | Verbindung herstellen (`Connect`) | `Supervisor`, `WSClient`, `MapParser` | Automated FSM + Integration + Manual |
| **2** | Verbindung trennen (`Disconnect`) | `Supervisor`, `WSClient`, `RadarRenderer` | Automated FSM + Manual |
| **3** | Übung auswählen | `Supervisor`, `MapParser` | Automated FSM + Manual |
| **4** | Sprachmodell auswählen | `Supervisor`, `SimAudioFacade` | Automated FSM + Manual |
| **5** | Übung laden (`Load`) | `Supervisor`, `WSClient`, `SimAudioFacade` (ready chime), `SimEngine` | Automated Integration + Manual |
| **6** | Übung starten (`Run`) | `Supervisor`, `SimEngine`, `RadarRenderer`, `SimAudioFacade` | Automated Integration + Manual |
| **7** | Übung pausieren (`Pause`) | `Supervisor`, `SimEngine` | Automated Integration + Manual |
| **8** | Übung fortsetzen (`Resume`) | `Supervisor`, `SimEngine` | Automated Integration + Manual |
| **9** | Übung beenden (`Terminate`) | `Supervisor`, `SimEngine`, `RadarRenderer` | Automated Integration + Manual |
| **10** | Kartenelemente anzeigen | `XMLMapParser`, `StaticMapRenderer` | Automated Parser + Visual Manual |
| **11** | Kartenausschnitt anpassen (Pan) | `Viewport`, `RadarInteraction` | Automated Viewport + Manual |
| **12** | Vergrößerung anpassen (Zoom) | `Viewport`, `RadarInteraction` | Automated Viewport + Manual |
| **13** | Textnachrichten anzeigen (Canvas) | `DynamicRadarRenderer` | Manual Acceptance |
| **14** | PTT-Indikator (Red Square) | `SimAudioFacade`, `DynamicRadarRenderer` | Manual Acceptance |
| **15** | TTS-Indikator (Green Square + PTT lock) | `SimAudioFacade`, `DynamicRadarRenderer` | Automated State + Manual |
| **16** | Clock (Simulationszeit) | `SimEngine`, `DynamicRadarRenderer` | Automated Integration + Manual |
| **17** | Kopfsymbol | `DynamicRadarRenderer` | Visual Manual |
| **18** | Speed-Vektor (1 min) | `DynamicRadarRenderer`, `Kinematics` | Automated Math + Visual Manual |
| **19** | History (4 previous dots) | `Kinematics`, `DynamicRadarRenderer` | Automated Kinematics + Visual Manual |
| **20** | Aircraft-Label | `DynamicRadarRenderer` | Visual Manual |
| **21** | Leader Line (clipped to bbox) | `Geometry`, `DynamicRadarRenderer` | Automated Clipping Math + Visual Manual |
| **22** | Highlight (hover) | `HitRegistry`, `DynamicRadarRenderer` | Automated HitTest + Manual |
| **23** | Manual Label Deconflicting | `HitRegistry`, `RadarInteraction`, `DynamicRadarRenderer` | Automated Offset/Clip + Manual |
| **24** | Maximize (`m`) | `AppLayout`, `RadarRenderer` | Manual Acceptance |
| **25** | Fullscreen | `Supervisor`, Browser Fullscreen API | Manual Acceptance |
| **26** | Map-Layer-Anzeige | `LayerBarUI` | Manual Acceptance |
| **27** | Map-Layer-Auswahl | `LayerBarUI`, `StaticMapRenderer`, `ConfigStore` | Automated Store + Manual |
| **28** | Level Bands (Multislider) | `LevelBandSliderUI`, `DynamicRadarRenderer` | Automated Filter + Visual Manual |
| **29** | Speed-Vektor toggle (`s`) | `KeyboardController`, `DynamicRadarRenderer` | Manual Acceptance |
| **30** | Positive Display toggle (`i`) | `KeyboardController`, `RadarRenderer`, `ConfigStore` | Manual Acceptance |
| **31** | Description toggle (`d`) | `KeyboardController`, `StaticMapRenderer` | Manual Acceptance |
| **32** | Voice Command (`Space` PTT) | `SimAudioFacade`, `ClearanceParser` | Automated Parser + Manual |
| **33** | Keep (store last PTT audio) | `MediaRecorderService` | Manual Acceptance |
| **34** | Play (replay last PTT audio) | `MediaRecorderService`, `Supervisor` | Manual Acceptance |
| **35** | TTS-Nachricht (pilot audio) | `SpeechSynthesisAdapter` | Manual Acceptance |
| **36** | Message Line (auto-clearing log) | `MessageLineUI` | Manual Acceptance |
| **37** | Einsatz moderner Webtechniken | Entire client (HTML5, CSS3, ES2024+) | Code Review + `deno lint` |
| **38** | Plug-in-Verbot | Zero browser plugins | Browser Verification |
| **39** | Browserkompatibilität | Chrome & Firefox (plus Safari/Edge) | Cross-Browser Acceptance |
| **40–42** | Prepare / Regieanweisung / User Test | `exercises/*.json` + Section 9.3 Script | End-to-End Walkthrough |

### 9.3 Scripted Acceptance Walkthrough ("Regieanweisung", Req. 40–42)
A reproducible 5-minute manual test script to run after implementation:
1. Start server (`deno task dev`), open `http://localhost:8080` in Chrome and Firefox.
2. Click **Connect** → verify button becomes `Disconnect`, `SEAM09_LANGEN_BASIC` is auto-selected, and Langen airspace map renders cleanly (Req. 1, 10, 26).
3. Pan with mouse drag, zoom with scroll wheel, press `i` (Daylight mode) and `i` (Dark mode), press `d` (descriptions), toggle `CTR` map layer button and verify tooltip (Req. 11–12, 27, 30–31).
4. Click **Load** → verify controls lock, canvas shows loading/ready banner, ready tone plays, and **Run** activates (Req. 5, 13).
5. Click **Run** → verify clock ticks at bottom-left, 8 aircraft move with head symbol, 4 history dots, speed vector, leader line, and 3-line label; pilot check-in appears in Message Line and speaks via TTS with green indicator (Req. 6, 15–21, 35–36).
6. Press `s` twice to toggle speed vectors; drag the **Level Bands** multislider to `FL200–FL300` and verify lower/higher aircraft dim (Req. 28–29).
7. Hover over `AFR324` (verify amber highlight), drag its label to a clear area and verify leader line clips cleanly to the moved label edge (Req. 22–23).
8. Hold `Space` and speak `"Air France three two four climb flight level two eight zero"` (or enter `AFR324 FL280` in the text fallback) → verify red PTT indicator, Message Line transcript, green TTS pilot readback (locking PTT), `Playback` button enabled to replay your clip, and `AFR324` climbing with `↑` indicator (Req. 14–15, 32–36).
9. Test **Pause** (clock & tracks freeze), **Resume**, `m` (Maximize), **Fullscreen**, **Terminate** (aircraft clear, map stays), and **Disconnect** (canvas clears) (Req. 2, 7–9, 24–25).
