# ICAO Doc 4444 & Doc 9432 Phraseology Integration

**Scope**: Explains how ICAO Doc 4444 (*Procedures for Air Navigation Services —
Air Traffic Management*) and ICAO Doc 9432 (*Manual of Radiotelephony*) rules
are modeled, enforced, and verified across the Web-Based ATC Synthetic Radar
Display and its Deno simulation backend.  
**Related Docs**: [`docs/ARCHITECTURE.md`](./ARCHITECTURE.md) ·
[`docs/VIBE_CODING_EXTENSIONS.md`](./VIBE_CODING_EXTENSIONS.md)

---

## 1. Design Philosophy: Deterministic Safety + Context-Aware AI

In an Air Traffic Control training simulator, **an LLM must never be trusted to
mutate aircraft state unchecked or invent readbacks that disagree with radar
physics**. Our architecture therefore combines:

1. **Hard deterministic rules in TypeScript** that act as an unbypassable safety
   barrier around aircraft kinematics, initial-contact gating, parameter bounds,
   and spoken pilot readbacks.
2. **Optional local AI (Ollama + Gemma 4)** that adds realistic ICAO
   pseudo-pilot reasoning (reconciling noisy speech transcripts, detecting
   climb/descend contradictions, and optionally enforcing strict ICAO
   phraseology).

```mermaid
flowchart LR
    Input["Controller Input<br/>(PTT Audio / Browser STT / Text)"] --> Router{"Routing<br/>(Hybrid / Deterministic)"}
    Router -->|"Exact text or offline"| Det["Deterministic ICAO Parser<br/>(shared/clearance-parser.ts)"]
    Router -->|"Speech / Audio / Free-form"| LLM["Local Gemma 4 Pseudo-Pilot<br/>(Constrained JSON Schema)"]
    LLM --> Barrier["Post-LLM Validation Barrier<br/>(validateOllamaClearanceJson)"]
    Det --> Kin
    Barrier -->|"Validated ClearanceCommand"| Kin["Authoritative Kinematics &<br/>Initial-Contact Gate<br/>(server/sim/kinematics.ts)"]
    Barrier -->|"ICAO Query / Rejection"| Readback
    Kin -->|"Deterministic ICAO Readback"| Readback["voice:readback → Pilot TTS"]
```

---

## 2. The Four Enforcement Layers

### Layer 1 — Deterministic Radiotelephony Vocabulary & Parser
**Source**: [`shared/clearance-parser.ts`](../shared/clearance-parser.ts)

Encodes standard ICAO radiotelephony conventions directly in code (100% offline,
zero AI dependency):
- **Callsign normalization**: Airline telephony designators (`Air France` →
  `AFR`, `Lufthansa` → `DLH`, `Speedbird` → `BAW`, `Air Berlin` → `BER`,
  `Swiss` → `SWR`, `Austrian` → `AUA`, `KLM` → `KLM`, `LOT` → `LOT`, etc.) plus
  the full **NATO phonetic alphabet** (`Alpha`–`Zulu`).
- **ICAO aviation numerals**: Spoken digit words (`zero`/`oh`, `wun`/`one`,
  `tree`/`three`, `fower`/`four`, `fife`/`five`, `ait`/`eight`, `niner`/`nine`),
  tens, `"hundred"`, and `"thousand"` (automatically converting spoken feet
  `>= 1000` into flight levels).
- **Clearance primitives**:
  - Radar identification: `identified`, `ident`, `radar contact`
  - Radio / comm check: `radio check`, `comm check`, `com check`, `how do you read`
  - Vertical: `climb` / `descend` / `maintain` + `flight level` or `altitude ... feet`
  - Lateral: `turn left` / `turn right` / `fly` + `heading`
  - Direct routing: `proceed direct` / `direct` + ICAO fix ID or spoken fix name
    (e.g. `Spessart` → `PSA`, `Koenig` → `KNG`, `Taunus` → `TAU`, `Gedern` →
    `GED`)
  - Speed: `reduce` / `increase` / `speed` + knots

---

### Layer 2 — Authoritative Kinematics, Contact State & Readback Generation
**Source**: [`server/sim/kinematics.ts`](../server/sim/kinematics.ts)

Hard operational rules enforced unconditionally before any aircraft state is
mutated:
- **Initial Contact / Identification Gate (`VC-11`)**:
  - Entering aircraft (`checkinTimeSec` configured) begin in `identified: false`
    until radar identification is established.
  - Control clearances (`FL`, `HDG`, `DCT`, `SPD`) issued before identification
    are **rejected** with `"<spokenCallsign>, confirm identified?"`.
  - Any premature or hallucinated control parameters attached to an initial
    `"identified"` transmission are stripped so only identification executes.
  - Aircraft already established inside the sector at scenario start begin with
    `identified: true`.
- **Atomic Compound Validation**:
  - Every parameter in a compound clearance is validated (`FL 0–600`,
    `HDG 0–360`, `SPD 120–600 kt`, fix exists in active XML map) before mutating
    any target; invalid clearances return `"Unable ..."` without partial state
    changes.
- **Guaranteed-Faithful ICAO Pilot Readbacks**:
  - Accepted clearances always generate their spoken readback deterministically
    from the applied physics (`speakAviationDigits`, e.g., `090` → `"zero niner
    zero"`), ending with the aircraft's spoken callsign:
    - Check-in: `"Langen Radar, Air France three two four, flight level two four zero"`
    - Identification: `"Roger, Air France three two four"`
    - Radio check: `"Readability five, Air France three two four"`
    - Clearance: `"Climbing flight level two eight zero, Turning right heading zero niner zero, Air France three two four"`
  - This guarantees that what the trainee hears on TTS **never contradicts** what
    the aircraft actually flies on the radar scope.

---

### Layer 3 — Local Gemma 4 Pseudo-Pilot, Constrained Schema & Validation Barrier
**Source**: [`server/ai/ollama-nlu.ts`](../server/ai/ollama-nlu.ts)

When local Ollama (`gemma4:e4b` / `gemma4:e4b-mlx`) is running, ICAO rules are
enforced at three checkpoints:

1. **Pseudo-Pilot System Prompt (`buildSystemPrompt`)**:
   - Assigns Gemma 4 the persona of an **ICAO Doc 4444 / Doc 9432 pseudo-pilot**
     working with an ATC student at Langen Radar (`EDGG`).
   - Provides live sector context (active callsigns, spoken callsigns, FL,
     heading, speed, contact status `awaiting identification` vs. `identified`,
     and active XML map fixes) — intentionally omitting active `DCT` routes to
     prevent route-echo hallucinations.
   - **Climb/descend contradiction check**: Compares the spoken verb (`climb`
     vs. `descend`) against the aircraft's live flight level (e.g., ordering
     `"climb flight level one eight zero"` to an aircraft at `FL240` triggers:
     *"Negative, we are at flight level two four zero, confirm descend flight
     level one eight zero, Air France three two four?"*).
   - **Incomplete clearance handling**: Missing parameters (e.g., `"turn left"`
     with no heading) produce callsign-specific queries (*"Say heading,
     Lufthansa one five x-ray"*).
   - **Optional Strict ICAO Mode (`OLLAMA_STRICT_ICAO=true`)**: Appends
     `STRICT_ICAO_ADDENDUM`, rejecting casual/conversational phrasing (*"go up
     to 280"*, *"slow down"*) and asking the trainee to restate using standard
     ICAO phraseology while still forgiving genuine STT homophones (*"special"*
     → `PSA`, *"to 80"* → `FL280`).
2. **Constrained JSON Schema (`CLEARANCE_JSON_SCHEMA` / `AUDIO_CLEARANCE_JSON_SCHEMA`)**:
   - Passed to Ollama `/api/chat` (`format`) and `/v1/chat/completions`
     (`response_format` with `input_audio`) so the model can only emit strictly
     typed clearance fields.
3. **Post-LLM Validation Barrier (`validateOllamaClearanceJson`)**:
   - Verifies the callsign matches an active aircraft, resolves `directFix`
     strictly against the active sector XML map, enforces numeric bounds,
     strips premature control fields on unidentified flights, and normalizes
     feet to flight levels before returning a `ClearanceCommand`.

---

### Layer 4 — Trainee Reference UI
**Source**: [`client/index.html`](../client/index.html) &
[`client/ui/cheat-sheet.ts`](../client/ui/cheat-sheet.ts)

- A draggable, theme-aware floating **ICAO Doc 4444 Phraseology Cheat Sheet**
  (toggled via the **Phraseology** toolbar button or `h` / `?` hotkey) gives
  trainees immediate reference for Identification, Radio Check, Heading, Flight
  Level, Altitude, Direct to Fix (with Langen fixes), Speed, Compound
  clearances, and ICAO digit pronunciation.

---

## 3. Supported Phraseology Matrix

| Category | Standard ICAO Example | Compact Text | Pilot Response |
| :--- | :--- | :--- | :--- |
| **Radar Identification** | `"Air France three two four, identified"` / `"radar contact"` | `AFR324 identified` | `"Roger, Air France three two four"` (`IDENT`) |
| **Radio / Comm Check** | `"Air France three two four, radio check"` / `"How do you read?"` | `AFR324 radio check` | `"Readability five, Air France three two four"` (`RADIO CHECK`) |
| **Flight Level** | `"Climb flight level two eight zero"` / `"Descend..."` / `"Maintain..."` | `AFR324 FL280` | `"Climbing flight level two eight zero, ..."` (`FL280`) |
| **Altitude** | `"Climb altitude five thousand feet"` | `AFR324 altitude 5000` | `"Descending/Climbing flight level zero five zero, ..."` (`FL050`) |
| **Heading** | `"Turn left heading two one zero"` / `"Turn right..."` / `"Fly heading..."` | `DLH15X left HDG 210` | `"Turning left heading two one zero, ..."` (`HDG 210`) |
| **Direct to Fix** | `"Proceed direct Spessart"` | `BER8113 DCT PSA` | `"Proceeding direct Spessart, ..."` (`DCT PSA`) |
| **Speed** | `"Reduce speed two five zero knots"` / `"Increase speed..."` | `LOT121 SPD 250` | `"Reducing speed two five zero knots, ..."` (`SPD 250`) |
| **Compound** | `"Climb flight level two eight zero, turn right heading zero niner zero"` | `AFR324 FL280 right HDG 090` | Combined readback of all applied instructions |

---

## 4. Hard-Enforced vs. AI-Enforced Rules

| Rule | Enforcement Mechanism | Guaranteed Even Without AI? |
| :--- | :--- | :---: |
| Callsign exists in active sector | Deterministic validator + Kinematics | Yes |
| Initial contact required before clearances (`VC-11`) | `validateOllamaClearanceJson` + `KinematicExerciseSource` | Yes |
| Flight level (`0–600`), heading (`0–360`), speed (`120–600 kt`) bounds | `validateOllamaClearanceJson` + `KinematicExerciseSource` | Yes |
| Waypoint/fix exists on active sector XML map | `validateOllamaClearanceJson` + `KinematicExerciseSource` | Yes |
| Readback matches applied radar physics | Deterministic readback synthesis in `KinematicExerciseSource` | Yes |
| Climb vs. descend verb contradiction against current FL | Gemma 4 pseudo-pilot prompt | AI mode only |
| Callsign-specific missing-parameter queries (`"Say heading..."`) | Gemma 4 pseudo-pilot prompt | AI mode only |
| Strict rejection of casual phrasing (`OLLAMA_STRICT_ICAO=true`) | Gemma 4 strict ICAO addendum | AI mode only |
| Acoustic/STT homophone repair (`"special"` → `PSA`, `"to 80"` → `280`) | Gemma 4 NLU & native audio STT | AI mode only |

---

## 5. Current Scope & Extensibility

This prototype models the **enroute and approach radar vectoring subset** of
ICAO Doc 4444 / Doc 9432 (identification, radio checks, vertical, heading,
direct-to-fix, and speed clearances) rather than embedding the full 400+ page
ICAO manual via RAG.

Additional ICAO procedures can be added cleanly following the same vertical
slice pattern used for `identified` and `radioCheck` (extend
`ClearanceCommand` → `KinematicExerciseSource` → `clearance-parser.ts` →
`ollama-nlu.ts` JSON schema & prompt → cheat sheet & tests):
- Frequency handoffs (`"Contact Frankfurt Arrival on one two zero decimal eight"`)
- Transponder / SSR squawk assignments (`"Squawk one zero zero zero"`, `"Squawk ident"`)
- QNH / altimeter settings and transition level handling
- Holding patterns and ILS / approach clearances
- Optional CLI phraseology coaching notes (`[COACH]`) for trainee debriefing
