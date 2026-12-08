# Web-Based ATC Synthetic Radar Display (SDD)

A standalone, plugin-free web-based Air Traffic Control (ATC) synthetic radar
display and simulated ATC backend server, modernized from the 2015 Master's
Thesis _"Entwurf und prototypische Implementierung einer webbasierten
Radaranzeige für Flugverkehrskontrollsimulationen"_ (Jan Fiegert, DFS /
Hochschule Darmstadt).

Built with **Erasable TypeScript**, native browser Web APIs (Canvas 2D, Pointer
Events, WebSocket, Web Speech API, `MediaRecorder`, Web Audio API, Fullscreen
API), and **Deno 2** — with zero browser plugins, zero UI frameworks, and zero
external bundler dependencies.

## Prerequisites

- [Deno](https://deno.com/) `2.x` (developed and verified on Deno `2.9.8`)
- A modern evergreen browser (Chrome, Edge, Safari, or Firefox)

## Quickstart

```bash
# Bundle the browser client and start the ATC simulation server
deno task start
```

Open **http://127.0.0.1:8080** in your browser and click **Connect**.

For development with automatic server reloads:

```bash
deno task dev
```

You can override the bind host or port via environment variables:

```bash
HOST=0.0.0.0 PORT=3000 deno task start
```

> To auto-rebuild `dist/client.js` on client file edits in a separate terminal,
> run `deno task bundle:watch`.

## Available Exercises

| Exercise ID               | Kind         | Description                                                                                                                                                                                                        |
| :------------------------ | :----------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SEAM09_LANGEN_BASIC`     | Kinematic    | 8-aircraft Langen Sector S1 training scenario (`AFR324`, `DLH15X`, `BER8113`, `LOT121`, `SWR5593`, `AUA6MY`, `DEPOR`, `DIEWA`) over `maps/langen-training.xml`.                                                    |
| `SEAM12_CONFLICT_DESCENT` | Kinematic    | 10-aircraft crossing traffic & sequencing scenario converging over Spessart (`PSA`) and Koenig (`KNG`).                                                                                                            |
| `ADSB_EDDF_REPLAY`        | ADS-B Replay | Offline-first OpenSky Network state-vector recording around Frankfurt (`EDDF`), demonstrating live surveillance feed replay (Thesis Ch. 13, fn. 36). Clearances are disabled in replay mode.                       |
| `ADSB_EDDF_LIVE`          | Live ADS-B   | Live real-time ADS-B traffic from OpenSky Network (`/api/states/all`) over the Langen/Frankfurt sector with 1 Hz dead-reckoning between 10-second polls and automatic rate-limit backoff. Clearances are disabled. |

> **OpenSky Live Feed Notes**: `ADSB_EDDF_LIVE` works anonymously out of the box
> (subject to OpenSky's anonymous rate limits). To increase your OpenSky API
> quota, you can optionally export `OPENSKY_CLIENT_ID` & `OPENSKY_CLIENT_SECRET`
> (OAuth2) or `OPENSKY_USERNAME` & `OPENSKY_PASSWORD` before running
> `deno task start`.

## Controls & Keyboard Shortcuts

### Mouse / Pointer Controls

- **Pan Map**: Click and drag anywhere on the radar background.
- **Zoom**: Mouse wheel (anchored around the cursor position).
- **Hover Highlight**: Move the cursor over any aircraft head symbol or 3-line
  label.
- **Manual Label Deconflicting**: Click and drag any aircraft label to
  reposition it; the clipped leader line dynamically tracks the bounding-box
  perimeter and relative pixel offsets persist as the aircraft moves.
- **Level Bands**: Drag either thumb (or use `ArrowLeft`/`ArrowRight` when
  focused) on the `FL000–FL600` multislider to highlight your vertical sector
  and dim out-of-band traffic.
- **Map Layers**: Click **Layers** in the bottom bar (or press `l`) to open the
  floating **Map Layers** window and toggle sector boundaries, airways, fixes,
  airports/runways, CTR/TMA rings, VOR/NDB navaids, and restricted areas (with
  quick **All** / **Reset** actions).

### Keyboard Shortcuts

Active whenever focus is not inside the text command input:

| Key            | Action                                                                                                                                                    |
| :------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Space` (hold) | Push-to-Talk (PTT) voice transmission during a running exercise (locked while pilot TTS is speaking)                                                      |
| `s`            | Toggle 1-minute aircraft speed vectors on/off                                                                                                             |
| `i`            | Override Dark (`#07223d`) / Daylight (`#eaf1f8`) display mode (follows OS system theme by default; also via **◐ Auto / ☀ Light / ☾ Dark** toolbar toggle) |
| `d`            | Toggle map element descriptions/labels on/off                                                                                                             |
| `m`            | Toggle Maximize mode (radar fills 100% of the browser viewport)                                                                                           |
| `c`            | Toggle floating chat-style Radio Conversations window (also via **Radio Log** toolbar button)                                                             |
| `l`            | Toggle floating Map Layers window (also via **Layers** footer button)                                                                                     |
| `h` / `?`      | Toggle floating ICAO Doc 4444 phraseology cheat sheet (also via **Phraseology** toolbar button)                                                           |
| `Escape`       | Close open floating windows (Radio Conversations, Map Layers, Phraseology) / exit Maximize mode / blur focused input                                      |

## ATC Voice & Text Clearances

During a running kinematic exercise, issue clearances by holding **`Space`**
(Push-to-Talk) or typing into the inline command input beside the Message Line.

| Intent            | Spoken ICAO Example                                                                                 | Compact Text Example         |
| :---------------- | :-------------------------------------------------------------------------------------------------- | :--------------------------- |
| **Altitude / FL** | `"Air France three two four climb flight level two eight zero"`                                     | `AFR324 FL280`               |
| **Heading**       | `"Lufthansa one five x-ray turn left heading two one zero"`                                         | `DLH15X left HDG 210`        |
| **Direct to Fix** | `"Air Berlin eight one one three proceed direct Spessart"`                                          | `BER8113 DCT PSA`            |
| **Speed**         | `"LOT one two one reduce speed two five zero knots"`                                                | `LOT121 SPD 250`             |
| **Compound**      | `"Air France three two four descend flight level one eight zero turn right heading zero nine zero"` | `AFR324 FL180 right HDG 090` |

### Optional Local AI NLU (Ollama + Gemma 4)

If [Ollama](https://ollama.com/) is running locally with `gemma4:e4b` (or
another Gemma 4 tag), the Deno backend automatically detects it on startup and
enables sector-aware AI clearance parsing and pilot readbacks (with strict
validation and automatic fallback to the deterministic parser):

- **Optional Gemma 4 Native Audio STT**: When Ollama reports `audio` capability
  on the active model (e.g. `gemma4:e4b` or `gemma4:e2b`), you can choose **STT
  → AI Audio** in the top bar (works in all browsers including Firefox, 100%
  local & offline) to send 16 kHz mono WAV Push-to-Talk clips directly to Gemma
  4 for single-shot transcription + ICAO clearance extraction, or switch back to
  **Browser STT** anytime.
- **Live UI Mode & Model Indicator**: A status pill next to the Level Bands
  readout displays the currently active model, STT engine, NLU mode, and strict
  ICAO flag.
- **Hybrid mode (default)**: Typed compact commands (`AFR324 FL280`) stay
  instant via the deterministic parser; spoken Push-to-Talk transcripts (to
  repair noisy browser STT like `"direct special"` → `DCT PSA` or
  `"climb to 80"` → `FL280`) and free-form typed phrasing use local Gemma 4.
- **ICAO Pseudo-Pilot Behavior**: Gemma 4 acts as an ICAO-compliant pseudo-pilot
  working with an ATC student — catching climb/descend contradictions against an
  aircraft's current flight level and asking callsign-specific clarification
  queries (`"Say heading, Lufthansa one five x-ray"`) on incomplete clearances.
- **Strict ICAO Mode (`OLLAMA_STRICT_ICAO=true`)**: Optionally rejects casual /
  non-ICAO phrasing (e.g. `"go up to 280"`, `"slow down"`) and asks the trainee
  to restate using standard ICAO Doc 4444 phraseology.
- **CLI Conversation Logging**: When Ollama is active, every clearance
  recognition, NLU parse result, latency, and pilot response is logged to the
  server console.
- **Zero hard dependency**: If Ollama is stopped or disabled, the server runs
  seamlessly on the deterministic ICAO parser.

Environment variables:

```bash
# Override model, host, or mode (hybrid | fallback | always)
OLLAMA_MODEL=gemma4:e4b OLLAMA_MODE=hybrid deno task start

# Enable strict ICAO Doc 4444 phraseology enforcement for ATC student training
OLLAMA_STRICT_ICAO=true deno task start

# Explicitly disable local AI NLU even if Ollama is running
OLLAMA_AI=off deno task start
```

Check active AI status anytime at `GET /api/health`.

### Browser Audio Notes

- **Chrome / Edge / Safari**: Supports live Push-to-Talk `SpeechRecognition`,
  `MediaRecorder` (**Keep** / **Playback** of your last PTT transmission), Web
  Audio ready chime, and `SpeechSynthesis` pilot readbacks/check-ins.
- **Firefox** (or when microphone permission is denied): `SpeechRecognition` is
  gracefully detected as unavailable; `MediaRecorder` Keep/Play,
  `SpeechSynthesis` pilot readbacks, and the inline text command box remain
  fully functional.

## Development & Verification Commands

```bash
deno task bundle   # Build browser bundle + linked source map (dist/client.js)
deno task check    # Strict TypeScript type-check (erasableSyntaxOnly: true)
deno task lint     # Lint entire workspace
deno task fmt      # Verify formatting across code, XML, JSON, HTML, CSS, Markdown
deno task test     # Run all automated unit & HTTP/WebSocket integration tests
```

## Manual Acceptance Walkthrough (_Regieanweisung_, Appendix A Req. 40–42)

1. Run `deno task start` and open `http://127.0.0.1:8080` in Chrome and Firefox.
2. Click **Connect** → verify button changes to **Disconnect**,
   `SEAM09_LANGEN_BASIC` is selected, and the Langen sector map renders crisply.
3. Pan with mouse drag, zoom with scroll wheel, press `i` (Daylight) and `i`
   (Dark), press `d` (descriptions), toggle the **Control Zones & TMA** layer
   button and verify its tooltip.
4. Click **Load** → verify controls lock, canvas shows the loading/ready banner,
   the two-tone ready chime plays, and **Run** activates.
5. Click **Run** → verify the bottom-left clock ticks, 8 aircraft move with head
   symbols, 4 history dots, speed vectors, clipped leader lines, and 3-line
   labels; verify `AFR324` checks in audibly via TTS (green **TTS** square).
6. Press `s` twice to toggle speed vectors; drag the **Level Bands** thumbs to
   `FL200–FL300` and confirm lower/higher traffic dims.
7. Hover over `AFR324` (amber highlight), drag its label to a clear space, and
   confirm the leader line stays clipped to the label bounding box while moving.
8. Hold `Space` and speak
   `"Air France three two four climb flight level two eight zero"` (or submit
   `AFR324 FL280` in the command input) → verify red **PTT** indicator, Message
   Line transcript, green **TTS** pilot readback locking PTT, **Playback**
   button enabled to replay your clip, and `AFR324` climbing with `↑ 15`.
9. Test **Pause**, **Resume**, **Speed (`2x`–`4x`)**, `m` (Maximize),
   **Fullscreen**, **Terminate** (aircraft clear while static map stays),
   loading `ADSB_EDDF_REPLAY`, and **Disconnect** (both canvases clear).

## Architecture & Design Docs

- [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) — Full technical design,
  projection math, protocol schema, and Appendix A Req. 1–42 traceability matrix
- [docs/IMPLEMENTATION_PLAN.md](./docs/IMPLEMENTATION_PLAN.md) — Baseline
  repository layout and phased build plan (Phases 1–6)
- [docs/VIBE_CODING_EXTENSIONS.md](./docs/VIBE_CODING_EXTENSIONS.md) —
  Post-baseline & vibe-coded extensions (`VC-01`–`VC-11`: Live OpenSky ADS-B,
  local Ollama/Gemma 4 NLU & audio STT, ICAO pseudo-pilot/strict mode, DFS
  identification, initial-contact guard & radio check, floating cheat sheet, and
  UX refinements)
- [docs/ICAO_4444_INTEGRATION.md](./docs/ICAO_4444_INTEGRATION.md) — How ICAO
  Doc 4444 & Doc 9432 phraseology rules are enforced across deterministic code,
  kinematics, local Gemma 4 NLU/audio, and the trainee UI
- [docs/AUDIO_RECOGNITION_IMPROVEMENT.md](./docs/AUDIO_RECOGNITION_IMPROVEMENT.md)
  — Four-stage roadmap for improving ATC voice recognition using real audio
  recordings (benchmarks, WAV tuning, KV-cached few-shot audio, LoRA / ATC ASR)
- [docs/ADR-001-js-vs-typescript.md](./docs/ADR-001-js-vs-typescript.md) —
  Architectural decision record for Erasable TypeScript + native `deno bundle`
