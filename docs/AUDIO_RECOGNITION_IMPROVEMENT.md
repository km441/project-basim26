# Improving ATC Audio Recognition with Real-World Recordings

**Scope**: Technical guide and roadmap for using recorded ATC voice clearances
to systematically measure and improve speech recognition and clearance
extraction accuracy with local multimodal AI (Ollama + Gemma 4).  
**Related Docs**: [`docs/ICAO_4444_INTEGRATION.md`](./ICAO_4444_INTEGRATION.md) ·
[`docs/VIBE_CODING_EXTENSIONS.md`](./VIBE_CODING_EXTENSIONS.md)

---

## 1. Overview: Four-Stage Improvement Strategy

Real recorded controller audio (authentic headsets, speaking cadence, regional
accents, German waypoint pronunciations, and optional VHF radio noise) can be
leveraged across four progressive stages — from immediate, zero-training gains
to full domain fine-tuning:

| Stage | Technique | Dataset Size | Effort | Runtime Latency Impact |
| :--- | :--- | :---: | :---: | :--- |
| **1** | Automated Audio Benchmark & Regression Suite | 15–50 clips | Low | None (offline eval) |
| **2** | Targeted Prompt & WAV Pre-Processing Tuning | 15–50 clips | Low | None (often improves) |
| **3** | In-Context Few-Shot Audio Prompting (KV-cached) | 2–5 reference clips | Medium | Low–Medium (first turn) |
| **4** | Domain Fine-Tuning (LoRA) or Dedicated ATC ASR | 100–500+ clips | High | None / Lower (if 2-stage) |

---

## 2. Stage 1 — Automated Audio Benchmark & Regression Suite *(Highest Immediate ROI)*

Store labeled WAV recordings alongside ground-truth expected outputs in a
dedicated evaluation directory (e.g., `eval/audio/`):

```text
eval/
└── audio/
    ├── cases.json
    ├── 01_afr324_ident.wav
    ├── 02_afr324_climb_fl280.wav
    ├── 03_dlh15x_left_hdg_210.wav
    └── 04_ber8113_dct_spessart.wav
```

### Example `eval/audio/cases.json` Schema

```json
[
  {
    "id": "01_afr324_ident",
    "file": "01_afr324_ident.wav",
    "exerciseId": "SEAM09_LANGEN_BASIC",
    "identifiedBefore": false,
    "expectedTranscript": "Air France three two four identified",
    "expectedCommand": { "callsign": "AFR324", "identified": true }
  },
  {
    "id": "02_afr324_climb_fl280",
    "file": "02_afr324_climb_fl280.wav",
    "exerciseId": "SEAM09_LANGEN_BASIC",
    "identifiedBefore": true,
    "expectedTranscript": "Air France three two four climb flight level two eight zero",
    "expectedCommand": { "callsign": "AFR324", "targetFlightLevel": 280 }
  }
]
```

### Metrics Tracked
- **Exact Command Accuracy (%)**: Parsed `ClearanceCommand` exactly matches
  ground truth (all fields equal, zero extra/hallucinated fields).
- **Callsign Accuracy (%)**: Correctly resolved active sector callsign.
- **Rejection / Pseudo-Pilot Accuracy (%)**: Correctly rejects intentional
  controller errors (e.g., climb/descend contradictions, premature clearances
  before identification, casual phrasing in `OLLAMA_STRICT_ICAO=true`).
- **Hallucination Rate (%)**: Any unrequested clearance field emitted.
- **Latency (`p50` / `p95` ms)**: Objective comparison across models
  (`gemma4:e4b`, `gemma4:e4b-mlx`, `gemma4:e2b-mlx`) and prompt revisions.

---

## 3. Stage 2 — Targeted Prompt & WAV Pre-Processing Tuning *(Zero Extra Latency)*

Inspecting Stage 1 failure logs exposes concrete real-world acoustic and UX
bottlenecks that can be fixed directly in code:

### A. Acoustic & Accent Confusion Tuning (`server/ai/ollama-nlu.ts`)
- Add observed accent/homophone repairs (e.g., German-accented English
  pronunciations of local waypoints such as `Spessart`, `Koenig`,
  `Dinkelsbühl`, `Gedern`, or rapid airline callsigns) to the NLU prompt and
  deterministic fallback dictionary.
- Tune negative examples to eliminate recurring false positives or field
  hallucinations.

### B. Client-Side Audio Pipeline Improvements (`client/audio/`)
- **PTT Release Tail (~150–200 ms)**: Continue recording briefly after `Space`
  is released in [`sim-audio.ts`](../client/audio/sim-audio.ts) so fast
  operators do not clip the final digit of a flight level or heading.
- **Peak Normalization & Silence Trimming**: Normalize quiet headset gain and
  trim dead leading/trailing silence in
  [`wav-encoder.ts`](../client/audio/wav-encoder.ts) before base64 encoding,
  reducing payload size and improving acoustic signal-to-noise ratio.

---

## 4. Stage 3 — In-Context Few-Shot Audio Prompting *(Ollama Multi-Turn `input_audio`)*

Ollama's `/v1/chat/completions` endpoint supports multiple `input_audio` turns
in a single request. A fixed prefix of **2–5 short reference audio clips**
paired with their exact ground-truth JSON outputs can adapt Gemma 4 to a
specific speaker, regional accent, or VHF radio filter without retraining.

### KV-Cache Architecture Tip
To avoid paying the audio-encoding cost on every clearance, keep the static
system prompt and few-shot audio examples **at the very beginning** of the
message array, and place the changing live sector snapshot (`ACTIVE AIRCRAFT`)
in the **final user turn**:

```text
[system]    Static ICAO Doc 4444 pseudo-pilot rules         ┐
[user]      Reference audio clip #1 (e.g. "Spessart")       │ Static prefix
[assistant] Ground-truth JSON #1                            │ (KV-cached by Ollama)
[user]      Reference audio clip #2 (e.g. "Lufthansa 15X")  │
[assistant] Ground-truth JSON #2                            ┘
[user]      Live sector state + Live PTT WAV clip           ← Evaluated per turn
```

Always validate Stage 3 against the Stage 1 benchmark to confirm the net
accuracy gain justifies any latency delta.

---

## 5. Stage 4 — Domain Fine-Tuning (LoRA) or Specialized ATC ASR *(100–500+ Clips)*

When scaling beyond a single workstation or supporting noisy VHF radio channels
and diverse controller accents, two production-grade ML paths are available:

### Option A — LoRA Fine-Tuning of Gemma 4 E2B / E4B (End-to-End)
1. Collect 100–500+ labeled `(audio WAV, sector context) → strict ATC JSON`
   training examples (optionally augmented with bandpass VHF filtering
   300–3400 Hz, mic static, and speed perturbation).
2. Fine-tune a LoRA adapter on `gemma4-e4b` (or `gemma4-e2b` for sub-second
   latency) using MLX-LM, Unsloth, or Hugging Face PEFT.
3. Export the merged/adapted model to GGUF or MLX and register it locally in
   Ollama via a custom `Modelfile`:
   ```bash
   ollama create atc-gemma4 -f Modelfile
   OLLAMA_MODEL=atc-gemma4 deno task start
   ```

### Option B — Two-Stage Specialized ATC ASR + Gemma 4 NLU
1. Run a dedicated low-latency local ASR engine (`mlx-whisper` or `whisper.cpp`
   with `initial_prompt` seeded from active sector callsigns and fixes, or a
   Whisper model fine-tuned on ATC corpora such as ATCO2) for ~200–400 ms
   transcription.
2. Pass the resulting transcript into the existing `OllamaClearanceNlu.resolve`
   pipeline so Gemma 4 focuses exclusively on ICAO Doc 4444 pseudo-pilot logic,
   contradiction detection, and strict JSON extraction.

---

## 6. Recommended Starter Recording Checklist (15–30 Clips)

To establish a strong Stage 1 baseline quickly, record 15–30 short clips
(16 kHz mono WAV, or `.m4a`/`.webm` converted via `afconvert`/`ffmpeg`)
covering:

- **Initial Contact**: 3–4 clips (`"<callsign> identified"`, `"radar contact"`,
  `"radio check"` / `"how do you read"`)
- **Vertical**: 4–5 clips (`climb/descend/maintain flight level ...`,
  `altitude ... thousand feet`)
- **Lateral**: 4–5 clips (`turn left/right heading ...`, `fly heading ...`)
- **Direct Routing**: 4–5 clips targeting local German fixes (`Spessart`,
  `Koenig`, `Taunus`, `Gedern`, `Dinkelsbühl`)
- **Speed & Compound**: 3–4 clips (`reduce/increase speed ... knots`, combined
  level + heading clearances)
- **Negative / Error Cases**: 3–5 clips (climb/descend contradiction against
  current FL, incomplete `"turn left"` without heading, casual non-ICAO
  phrasing, premature clearance before identification, and accidental short
  PTT mic clicks / silence)
