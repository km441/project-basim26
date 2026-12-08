import {
  extractSpokenAltitude,
  extractSpokenHeading,
  parseAtcClearance,
} from "../../shared/clearance-parser.ts";
import type { AircraftState, MapFixElement } from "../../shared/types.ts";
import type {
  AltitudeAction,
  ClearanceCommand,
  TurnDirection,
} from "../sim/exercise-source.ts";
import { speakAviationDigits } from "../sim/kinematics.ts";

export type OllamaNluMode = "hybrid" | "fallback" | "always";

export interface OllamaNluConfig {
  readonly enabled: boolean;
  readonly host: string;
  readonly model: string;
  readonly mode: OllamaNluMode;
  readonly timeoutMs: number;
  readonly strictIcao: boolean;
}

export interface OllamaNluStatus {
  readonly enabled: boolean;
  readonly available: boolean;
  readonly audioCapable: boolean;
  readonly host: string;
  readonly model: string;
  readonly mode: OllamaNluMode;
  readonly strictIcao: boolean;
  readonly reason?: string;
}

export interface ClearanceParseContext {
  readonly text: string;
  readonly source: "speech" | "text";
  readonly aircraft: readonly AircraftState[];
  readonly fixes: readonly MapFixElement[];
}

export interface AudioClearanceContext {
  readonly audioBase64: string;
  readonly format: "wav";
  readonly aircraft: readonly AircraftState[];
  readonly fixes: readonly MapFixElement[];
}

export interface ClearanceParseOutcome {
  readonly command: ClearanceCommand | null;
  /** Matched active callsign when the pseudo-pilot rejects/queries a clearance. */
  readonly rejectedCallsign?: string;
  /** Optional realistic pilot readback or ICAO clarification query. */
  readonly pilotText?: string;
  /** Verbatim transcript when resolved from raw audio input. */
  readonly transcript?: string;
  /** Which engine resolved the clearance. */
  readonly engine: "deterministic" | "ollama";
  /** Raw JSON text returned by Ollama when the AI engine was queried. */
  readonly rawResponse?: string;
}

export type ClearanceResolverFn = (
  ctx: ClearanceParseContext,
) => Promise<ClearanceParseOutcome> | ClearanceParseOutcome;

export type AudioClearanceResolverFn = (
  ctx: AudioClearanceContext,
) => Promise<ClearanceParseOutcome>;

export interface OllamaNluOptions {
  readonly config: OllamaNluConfig;
  readonly fetchFn?: typeof fetch;
  readonly onWarn?: (message: string) => void;
}

export const DEFAULT_OLLAMA_HOST = "http://127.0.0.1:11434";
export const DEFAULT_OLLAMA_MODEL = "gemma4:e4b";
export const DEFAULT_OLLAMA_TIMEOUT_MS = 10_000;
const PROBE_TIMEOUT_MS = 1500;
const OLLAMA_KEEP_ALIVE = "10m";

const DISABLED_VALUES: ReadonlySet<string> = new Set([
  "0",
  "false",
  "off",
  "no",
  "none",
  "disabled",
]);

const ENABLED_VALUES: ReadonlySet<string> = new Set([
  "1",
  "true",
  "on",
  "yes",
  "strict",
]);

/** JSON Schema passed to Ollama `/api/chat` `format` for strict structured output. */
const CLEARANCE_JSON_SCHEMA = {
  type: "object",
  properties: {
    recognized: { type: "boolean" },
    callsign: { type: ["string", "null"] },
    identified: { type: ["boolean", "null"] },
    radioCheck: { type: ["boolean", "null"] },
    targetFlightLevel: { type: ["integer", "null"] },
    targetHeadingDeg: { type: ["integer", "null"] },
    turnDirection: {
      type: ["string", "null"],
      enum: ["left", "right", "shortest", null],
    },
    directFix: { type: ["string", "null"] },
    targetSpeedKt: { type: ["integer", "null"] },
    pilotReply: { type: ["string", "null"] },
  },
  required: ["recognized", "callsign"],
} as const;

/** JSON Schema for single-shot multimodal audio transcription + clearance extraction. */
const AUDIO_CLEARANCE_JSON_SCHEMA = {
  type: "object",
  properties: {
    transcript: { type: "string" },
    recognized: { type: "boolean" },
    callsign: { type: ["string", "null"] },
    identified: { type: ["boolean", "null"] },
    radioCheck: { type: ["boolean", "null"] },
    targetFlightLevel: { type: ["integer", "null"] },
    targetHeadingDeg: { type: ["integer", "null"] },
    turnDirection: {
      type: ["string", "null"],
      enum: ["left", "right", "shortest", null],
    },
    directFix: { type: ["string", "null"] },
    targetSpeedKt: { type: ["integer", "null"] },
    pilotReply: { type: ["string", "null"] },
  },
  required: ["transcript", "recognized", "callsign"],
} as const;

const BASE_SYSTEM_PROMPT_TEXT_RULE4 =
  `4. Forgive aviation STT number/waypoint homophones using sector context ONLY when an explicit clearance keyword is present:
   - "to 80"/"to eighty" -> 280, "to 40" -> 240, "tree" -> 3, "niner" -> 9, "one eighty" -> 180.
   - If the student says "climb" for an aircraft at FL240 and STT says "to 80", interpret as targetFlightLevel 280 (STT dropped "two").
   - targetFlightLevel must be a flight level integer (0..600), NOT feet (e.g. 280 for FL280, 90 for FL090). Leading-zero flight levels: "zero eight zero" -> 80, "zero niner zero" -> 90 (NEVER add a hundreds digit like 180 or 280 when the speaker says "zero").
   - directFix must be an exact fix ID from ACTIVE FIXES (forgive STT homophones like "special"/"spessart"->PSA, "king"/"koenig"->KNG, "taunus"->TAU, "gedern"->GED, "ried"->RID, "metro"->MTR, "charlie"->CHA, "dinkelsbuhl"->DKB).
   - targetHeadingDeg: integer 1..360 with turnDirection "left", "right", or "shortest" (leading-zero headings: "zero three zero" -> 30, "zero niner zero" -> 90; listen/read carefully for a leading "zero").
   - targetSpeedKt: integer 120..600 knots.`;

const BASE_SYSTEM_PROMPT_AUDIO_RULE4 =
  `4. Strict audio transcription & conservative extraction:
   - Write ONLY the verbatim words you actually hear in "transcript". If the clip is silence, static, mic noise, or unintelligible, set "transcript" to "" and recognized=false.
   - Do NOT guess or invent clearances from ACTIVE AIRCRAFT or ACTIVE FIXES when audio is unclear, mumbled, or clipped — always prefer recognized=false with "say again".
   - targetFlightLevel must be a flight level integer (0..600), NOT feet (e.g. 280 for FL280, 90 for FL090). Leading-zero flight levels: "zero eight zero" -> 80, "zero niner zero" -> 90 (NEVER add a hundreds digit like 180 or 280 when the speaker says "zero").
   - directFix must be an exact fix ID from ACTIVE FIXES only when that waypoint/direct instruction was clearly spoken.
   - targetHeadingDeg: integer 1..360 with turnDirection "left", "right", or "shortest" (leading-zero headings: "zero three zero" -> 30, "zero niner zero" -> 90; listen/read carefully for a leading "zero").
   - targetSpeedKt: integer 120..600 knots.`;

function buildBaseSystemPrompt(inputKind: "text" | "audio"): string {
  const rule4 = inputKind === "audio"
    ? BASE_SYSTEM_PROMPT_AUDIO_RULE4
    : BASE_SYSTEM_PROMPT_TEXT_RULE4;

  return `You are an ICAO Doc 4444 / Doc 9432 compliant pseudo-pilot for Langen Radar (EDGG) training an Air Traffic Control (ATC) student.
Evaluate the student controller's voice transcript or text clearance and return a single JSON object matching the schema.

Rules:
1. Callsign matching: Match callsign strictly to one of the ACTIVE AIRCRAFT. Forgive minor aviation pronunciation/STT variants (e.g. "Air France 3 24"->AFR324, "Lufthansa"->DLH, "Speedbird"/"British Airways"->BAW, "Air Berlin"->BER, "Swiss"->SWR, "Austrian"->AUA, "KLM"->KLM, "LOT"->LOT), but NEVER guess a callsign if none was clearly spoken.
2. When in doubt, DO NOT guess or hallucinate a clearance. Extract ONLY instructions explicitly spoken by the controller. NEVER invent, guess, or copy an aircraft's current state (FL, heading, speed, or any waypoint) into output fields. Leave every unmentioned field strictly null.
   - If no clear clearance instruction was detected, set recognized=false, leave all instruction fields null, and ask to say again ("<spokenCallsign>, say again" if the callsign was clearly heard, or "Station calling Langen Radar, say again" if not).
   - Radar identification: When the student says "<callsign> identified" or "<callsign> radar contact", set identified=true and recognized=true, and keep all other instruction fields null unless explicitly spoken.
   - Radio / comm check: When the student says "<callsign> radio check", "<callsign> comm check", or "<callsign> how do you read", set radioCheck=true and recognized=true.
3. Initial contact rule: For an aircraft with status "awaiting identification", initial contact is NOT done yet. ONLY accept radar identification ("identified" / "radar contact") or "radio check". Do NOT accept flight level, heading, direct-fix, or speed clearances before initial contact is completed — if the student issues a clearance before identification, set recognized=false, keep callsign, and set pilotReply to "<spokenCallsign>, confirm identified?".
${rule4}
5. Catch genuine ATC student logic mistakes as a realistic pseudo-pilot:
   - Climb/descend contradiction: Even if the aircraft is currently climbing or descending, compare the commanded verb ("climb" vs "descend"/"descent") strictly against the aircraft's CURRENT flight level. If the student explicitly orders "climb" to a flight level clearly BELOW current FL (e.g. aircraft at FL240 ordered "climb flight level one eight zero"), OR "descend"/"descent" to a level clearly ABOVE current FL (e.g. aircraft at FL240 ordered "descend flight level three zero zero"), do NOT accept it. Set recognized=false, keep the matched callsign, and set pilotReply to a concise ICAO query ending with the aircraft's spokenCallsign (e.g. "Negative, we are at flight level two four zero, confirm descend flight level one eight zero, Air France three two four?").
   - Incomplete clearance: If an active aircraft is addressed with a missing parameter (e.g. "turn left" with no heading, "climb" with no level, "proceed direct" with no fix), set recognized=false, keep callsign, and set pilotReply to a brief ICAO query (e.g. "Say heading, Lufthansa one five x-ray").
   - Hesitant / partial / unclear transmission with known callsign (e.g. "<callsign>, uh..."): Set recognized=false, keep callsign, leave all instruction fields null, and set pilotReply="<spokenCallsign>, say again".
   - Unknown, missing, or unintelligible callsign / noise / silence: Set recognized=false, callsign=null, leave all instruction fields null, and set pilotReply="Station calling Langen Radar, say again".
6. When recognized=true, set pilotReply=null (the simulator generates the exact readback).

Example (standalone radar identification — NO other instructions):
Input: "Lufthansa one five x-ray identified" (DLH15X, status: awaiting identification)
Output: {"recognized":true,"callsign":"DLH15X","identified":true,"radioCheck":null,"targetFlightLevel":null,"targetHeadingDeg":null,"turnDirection":null,"directFix":null,"targetSpeedKt":null,"pilotReply":null}

Example (accepted clearance after identification):
Input: "Air France three two four direct Spessart climb flight level two eight zero" (AFR324 at FL240, status: identified, PSA=SPESSART)
Output: {"recognized":true,"callsign":"AFR324","identified":null,"radioCheck":null,"targetFlightLevel":280,"targetHeadingDeg":null,"turnDirection":null,"directFix":"PSA","targetSpeedKt":null,"pilotReply":null}

Example (leading-zero heading turn):
Input: "Air Berlin eight one one three turn right heading zero three zero" (BER8113 at FL350, status: identified)
Output: {"recognized":true,"callsign":"BER8113","identified":null,"radioCheck":null,"targetFlightLevel":null,"targetHeadingDeg":30,"turnDirection":"right","directFix":null,"targetSpeedKt":null,"pilotReply":null}

Example (hesitant / partial call with no clear instruction — DO NOT hallucinate):
Input: "Air France three two four, uh..." (AFR324 at FL240, status: identified)
Output: {"recognized":false,"callsign":"AFR324","identified":null,"radioCheck":null,"targetFlightLevel":null,"targetHeadingDeg":null,"turnDirection":null,"directFix":null,"targetSpeedKt":null,"pilotReply":"Air France three two four, say again"}

Example (unclear / noise / no callsign — DO NOT hallucinate):
Input: "uh... standby..."
Output: {"recognized":false,"callsign":null,"identified":null,"radioCheck":null,"targetFlightLevel":null,"targetHeadingDeg":null,"turnDirection":null,"directFix":null,"targetSpeedKt":null,"pilotReply":"Station calling Langen Radar, say again"}

Example (climb/descend contradiction):
Input: "Air France three two four climb flight level one eight zero" (AFR324 at FL240, status: identified)
Output: {"recognized":false,"callsign":"AFR324","identified":null,"radioCheck":null,"targetFlightLevel":null,"targetHeadingDeg":null,"turnDirection":null,"directFix":null,"targetSpeedKt":null,"pilotReply":"Negative, we are at flight level two four zero, confirm descend flight level one eight zero, Air France three two four?"}`;
}

const STRICT_ICAO_ADDENDUM = `

STRICT ICAO PHRASEOLOGY MODE (ENABLED):
You are evaluating an ATC student on strict ICAO Doc 4444 / Doc 9432 radio phraseology.
- Require standard ICAO action terms: "identified" / "radar contact", "radio check" / "how do you read", "climb/descend/maintain flight level ...", "turn left/right heading ..." or "fly heading ...", "proceed direct ...", "reduce/increase/maintain speed ...".
- REJECT casual, conversational, or non-ICAO phrasing such as "go up to 280", "drop down to 200", "head over to Spessart", "slow down to 240", "go left 210", or "tell <airline> to ...".
- When rejecting for non-standard phraseology, set recognized=false, set callsign to the matched aircraft, and set pilotReply to a concise ICAO pseudo-pilot query asking the student to restate with standard phraseology (e.g. "Say again using standard phraseology, confirm climb flight level two eight zero, Air France three two four?").
- Still forgive genuine STT homophones (e.g. "special" for Spessart, "to 80" for two eight zero, "tree"/"niner") whenever standard ICAO structure ("climb flight level", "turn left heading", "proceed direct", "reduce speed") is present.`;

export function buildSystemPrompt(
  strictIcao: boolean,
  inputKind: "text" | "audio" = "text",
): string {
  const base = buildBaseSystemPrompt(inputKind);
  return strictIcao ? `${base}${STRICT_ICAO_ADDENDUM}` : base;
}

function readEnvSafe(name: string): string | undefined {
  try {
    return Deno.env.get(name);
  } catch {
    return undefined;
  }
}

function normalizeHost(raw: string | undefined): string {
  const trimmed = (raw ?? DEFAULT_OLLAMA_HOST).trim().replace(/\/+$/, "");
  return trimmed.length > 0 ? trimmed : DEFAULT_OLLAMA_HOST;
}

function parseMode(raw: string | undefined): OllamaNluMode {
  const val = (raw ?? "hybrid").trim().toLowerCase();
  if (val === "fallback" || val === "always" || val === "hybrid") {
    return val;
  }
  return "hybrid";
}

function parseTimeoutMs(raw: string | undefined): number {
  if (!raw) return DEFAULT_OLLAMA_TIMEOUT_MS;
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_OLLAMA_TIMEOUT_MS;
  return Math.max(500, Math.min(30_000, Math.round(n)));
}

/**
 * Load Ollama NLU configuration from environment variables:
 * - `OLLAMA_AI` (set to `off`/`false`/`0` to disable)
 * - `OLLAMA_HOST` (default `http://127.0.0.1:11434`)
 * - `OLLAMA_MODEL` (default `gemma4:e4b`; set to `off`/`none` to disable)
 * - `OLLAMA_MODE` (`hybrid` | `fallback` | `always`, default `hybrid`)
 * - `OLLAMA_TIMEOUT_MS` (default `10000`)
 * - `OLLAMA_STRICT_ICAO` (`true`/`1`/`on` to reject non-standard casual phraseology)
 */
export function readOllamaConfigFromEnv(): OllamaNluConfig {
  const aiFlag = readEnvSafe("OLLAMA_AI")?.trim().toLowerCase();
  const modelEnv = readEnvSafe("OLLAMA_MODEL")?.trim();
  const model = modelEnv && modelEnv.length > 0
    ? modelEnv
    : DEFAULT_OLLAMA_MODEL;
  const strictFlag = readEnvSafe("OLLAMA_STRICT_ICAO")?.trim().toLowerCase();

  const enabled = !(aiFlag !== undefined && DISABLED_VALUES.has(aiFlag)) &&
    !DISABLED_VALUES.has(model.toLowerCase());

  return {
    enabled,
    host: normalizeHost(readEnvSafe("OLLAMA_HOST")),
    model,
    mode: parseMode(readEnvSafe("OLLAMA_MODE")),
    timeoutMs: parseTimeoutMs(readEnvSafe("OLLAMA_TIMEOUT_MS")),
    strictIcao: strictFlag !== undefined && ENABLED_VALUES.has(strictFlag),
  };
}

interface OllamaTagsResponse {
  readonly models?: readonly { readonly name?: string }[];
}

interface OllamaShowResponse {
  readonly capabilities?: readonly string[];
}

interface OllamaChatResponse {
  readonly message?: { readonly content?: string };
}

interface OpenAiChatCompletionsResponse {
  readonly choices?: readonly {
    readonly message?: { readonly content?: string };
  }[];
}

function matchesInstalledModel(
  requested: string,
  installedNames: readonly string[],
): boolean {
  const reqLower = requested.toLowerCase();
  for (const name of installedNames) {
    const lower = name.toLowerCase();
    if (lower === reqLower) return true;
    if (!reqLower.includes(":") && lower === `${reqLower}:latest`) return true;
  }
  return false;
}

/**
 * Check whether the configured local Ollama daemon is reachable and has the
 * requested model installed. Never throws.
 */
export async function probeOllamaAvailability(
  config: OllamaNluConfig,
  fetchFn: typeof fetch = fetch,
): Promise<OllamaNluStatus> {
  if (!config.enabled) {
    return {
      enabled: false,
      available: false,
      audioCapable: false,
      host: config.host,
      model: config.model,
      mode: config.mode,
      strictIcao: config.strictIcao,
      reason: "Disabled via configuration",
    };
  }

  const controller = new AbortController();
  const timer = globalThis.setTimeout(
    () => controller.abort(),
    PROBE_TIMEOUT_MS,
  );

  try {
    const res = await fetchFn(`${config.host}/api/tags`, {
      method: "GET",
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        enabled: true,
        available: false,
        audioCapable: false,
        host: config.host,
        model: config.model,
        mode: config.mode,
        strictIcao: config.strictIcao,
        reason: `Ollama /api/tags returned HTTP ${res.status}`,
      };
    }

    const body = (await res.json()) as OllamaTagsResponse;
    const names = (body.models ?? [])
      .map((m) => m.name)
      .filter((n): n is string => typeof n === "string" && n.length > 0);

    if (!matchesInstalledModel(config.model, names)) {
      const hint = names.length > 0
        ? `installed: ${names.slice(0, 6).join(", ")}`
        : "no models installed";
      return {
        enabled: true,
        available: false,
        audioCapable: false,
        host: config.host,
        model: config.model,
        mode: config.mode,
        strictIcao: config.strictIcao,
        reason: `Model "${config.model}" not found in Ollama (${hint})`,
      };
    }

    // Detect native audio input capability via /api/show (e.g. gemma4:e4b / e2b)
    let audioCapable = false;
    try {
      const showRes = await fetchFn(`${config.host}/api/show`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({ model: config.model }),
      });
      if (showRes.ok) {
        const showBody = (await showRes.json()) as OllamaShowResponse;
        audioCapable = Array.isArray(showBody.capabilities) &&
          showBody.capabilities.includes("audio");
      }
    } catch {
      audioCapable = false;
    }

    return {
      enabled: true,
      available: true,
      audioCapable,
      host: config.host,
      model: config.model,
      mode: config.mode,
      strictIcao: config.strictIcao,
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      enabled: true,
      available: false,
      audioCapable: false,
      host: config.host,
      model: config.model,
      mode: config.mode,
      strictIcao: config.strictIcao,
      reason: `Ollama unreachable at ${config.host}: ${detail}`,
    };
  } finally {
    globalThis.clearTimeout(timer);
  }
}

function buildSectorPromptBlock(
  aircraft: readonly AircraftState[],
  fixes: readonly MapFixElement[],
): string {
  // Include only state required by rules (callsign, current FL for climb/descend
  // checks, and identification status). Omit current heading, speed, and type to
  // avoid numeric anchoring (e.g. HDG328 biasing "zero three zero" toward 330).
  const aircraftLines = aircraft.map((ac) => {
    const fl = `FL${String(Math.round(ac.flightLevel)).padStart(3, "0")}`;
    const status = ac.identified === false
      ? "awaiting identification"
      : "identified";
    return `- ${ac.callsign} (spoken: "${ac.spokenCallsign}", ${fl}, status: ${status})`;
  });

  const fixList = fixes.map((f) => `${f.id} (${f.name})`).join(", ");

  return [
    "ACTIVE AIRCRAFT:",
    aircraftLines.length > 0 ? aircraftLines.join("\n") : "(none)",
    "",
    `ACTIVE FIXES: ${fixList || "(none)"}`,
  ].join("\n");
}

function buildUserPrompt(ctx: ClearanceParseContext): string {
  return [
    buildSectorPromptBlock(ctx.aircraft, ctx.fixes),
    "",
    `INPUT SOURCE: ${ctx.source}`,
    `TRANSCRIPT: ${JSON.stringify(ctx.text)}`,
  ].join("\n");
}

function buildAudioUserPrompt(ctx: AudioClearanceContext): string {
  return [
    buildSectorPromptBlock(ctx.aircraft, ctx.fixes),
    "",
    "Listen to the attached ATC radio audio clip. Write ONLY the verbatim words you actually hear in 'transcript' (empty string if silence, background noise, or unintelligible). If no clear ATC clearance is spoken, set recognized=false, all instruction fields null, and ask to say again.",
  ].join("\n");
}

function resolveFixId(
  query: string,
  fixes: readonly MapFixElement[],
): string | null {
  const key = query.trim().toUpperCase();
  if (!key) return null;
  for (const fix of fixes) {
    if (fix.id.toUpperCase() === key || fix.name.toUpperCase() === key) {
      return fix.id.toUpperCase();
    }
  }
  return null;
}

function isCommandValidForSector(
  cmd: ClearanceCommand,
  ctx: ClearanceParseContext,
): boolean {
  const cs = cmd.callsign.trim().toUpperCase();
  if (!ctx.aircraft.some((a) => a.callsign.toUpperCase() === cs)) {
    return false;
  }

  if (
    cmd.targetFlightLevel !== undefined &&
    (!Number.isFinite(cmd.targetFlightLevel) ||
      cmd.targetFlightLevel < 0 ||
      cmd.targetFlightLevel > 600)
  ) {
    return false;
  }

  if (
    cmd.targetHeadingDeg !== undefined &&
    (!Number.isFinite(cmd.targetHeadingDeg) ||
      cmd.targetHeadingDeg < 0 ||
      cmd.targetHeadingDeg > 360)
  ) {
    return false;
  }

  if (
    cmd.targetSpeedKt !== undefined &&
    (!Number.isFinite(cmd.targetSpeedKt) ||
      cmd.targetSpeedKt < 120 ||
      cmd.targetSpeedKt > 600)
  ) {
    return false;
  }

  if (
    cmd.directFix !== undefined &&
    ctx.fixes.length > 0 &&
    resolveFixId(cmd.directFix, ctx.fixes) === null
  ) {
    return false;
  }

  return (
    cmd.identified === true ||
    cmd.radioCheck === true ||
    cmd.targetFlightLevel !== undefined ||
    cmd.targetHeadingDeg !== undefined ||
    cmd.directFix !== undefined ||
    cmd.targetSpeedKt !== undefined
  );
}

function sanitizePilotReadback(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const cleaned = raw
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^["'`]+|["'`]+$/g, "")
    .trim();
  if (cleaned.length < 4 || cleaned.length > 220) return undefined;
  return cleaned;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseFiniteNumberField(val: unknown): number | undefined {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string") {
    const trimmed = val.trim().replace(/^FL/i, "");
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      const n = Number(trimmed);
      return Number.isFinite(n) ? n : undefined;
    }
  }
  return undefined;
}

const GROUND_IDENT_RE = /\b(ident(?:ified)?|radar(?:\s+contact)?)\b/i;
const GROUND_RADIO_CHECK_RE =
  /\b(radio|comm?|comcheck|commcheck|check|read(?:ability)?)\b/i;
const GROUND_ALTITUDE_RE =
  /\b(climb(?:ing)?|descend(?:ing)?|descent|maintain(?:ing)?|flight|level|fl\d*|altitude|alt|thousand|hundred|feet|ft|up|down|drop|higher|lower)\b/i;
const GROUND_HEADING_RE =
  /\b(head(?:ing)?|hdg|turn(?:ing)?|left|right|fly(?:ing)?|degrees?|deg|vector|steer)\b/i;
const GROUND_DIRECT_RE =
  /\b(direct|dct|proceed|routing|route|waypoint|fix|track|via)\b/i;
const GROUND_SPEED_RE =
  /\b(speed|spd|knots?|kts?|reduce|increase|slow(?:er)?|fast(?:er)?|mach|accelerate|decelerate)\b/i;

function normalizeForGrounding(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isDirectFixGrounded(
  normalizedText: string,
  fixId: string,
  fixes: readonly MapFixElement[],
): boolean {
  if (GROUND_DIRECT_RE.test(normalizedText)) return true;
  const fix = fixes.find((f) => f.id.toUpperCase() === fixId.toUpperCase());
  const candidates = [
    fixId,
    ...(fix ? [fix.name] : []),
  ].map((s) => normalizeForGrounding(s).trim()).filter((s) => s.length > 0);

  for (const term of candidates) {
    if (new RegExp(`\\b${escapeRegExp(term)}\\b`, "i").test(normalizedText)) {
      return true;
    }
  }
  return false;
}

/**
 * Strictly validate and sanitize raw JSON returned by Ollama/Gemma 4 before it
 * can ever reach `KinematicExerciseSource.applyClearance`.
 *
 * Enforces:
 * - Guard A: Audio clearances require a non-empty spoken transcript.
 * - Guard B: Every extracted clearance field must be grounded by matching
 *   instruction cues in the input/transcript text; ungrounded (hallucinated)
 *   fields are stripped while any grounded part of the clearance is kept.
 */
export function validateOllamaClearanceJson(
  rawJson: string,
  ctx: Pick<ClearanceParseContext, "aircraft" | "fixes"> & {
    readonly text?: string;
    readonly requireTranscript?: boolean;
  },
): ClearanceParseOutcome | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }

  if (!isRecord(parsed)) return null;

  const pilotText = sanitizePilotReadback(
    parsed.pilotReply ?? parsed.pilotReadback,
  );
  const transcript = sanitizePilotReadback(parsed.transcript);

  const matchedAc =
    typeof parsed.callsign === "string" && parsed.callsign.trim() !== ""
      ? ctx.aircraft.find(
        (a) =>
          a.callsign.toUpperCase() ===
            String(parsed.callsign).trim().toUpperCase(),
      )
      : undefined;
  const matchedCallsign = matchedAc?.callsign;

  if (parsed.recognized !== true) {
    const reply = matchedAc?.identified === false
      ? `${matchedAc.spokenCallsign}, confirm identified?`
      : pilotText;
    return {
      command: null,
      ...(matchedCallsign !== undefined
        ? { rejectedCallsign: matchedCallsign }
        : {}),
      ...(reply !== undefined ? { pilotText: reply } : {}),
      ...(transcript !== undefined ? { transcript } : {}),
      engine: "ollama",
    };
  }

  // Guard A: In audio mode, never accept a clearance with an empty/missing transcript
  if (ctx.requireTranscript && !transcript) {
    return {
      command: null,
      pilotText: "Station calling Langen Radar, say again",
      engine: "ollama",
    };
  }

  if (!matchedCallsign) {
    // Reject hallucinated callsigns not active in the sector
    return {
      command: null,
      ...(transcript !== undefined ? { transcript } : {}),
      engine: "ollama",
    };
  }

  // Validate optional targetFlightLevel
  let targetFlightLevel: number | undefined;
  const rawFl = parseFiniteNumberField(parsed.targetFlightLevel);
  if (rawFl !== undefined) {
    const fl = rawFl >= 1000 && rawFl <= 60_000
      ? Math.round(rawFl / 100)
      : Math.round(rawFl);
    if (fl >= 0 && fl <= 600) {
      targetFlightLevel = fl;
    }
  }

  // Validate optional targetHeadingDeg & turnDirection
  let targetHeadingDeg: number | undefined;
  let turnDirection: TurnDirection | undefined;
  const rawHdg = parseFiniteNumberField(parsed.targetHeadingDeg);
  if (rawHdg !== undefined) {
    const hdg = Math.round(rawHdg);
    if (hdg >= 0 && hdg <= 360) {
      targetHeadingDeg = hdg;
      const rawDir = parsed.turnDirection;
      if (rawDir === "left" || rawDir === "right" || rawDir === "shortest") {
        turnDirection = rawDir;
      }
    }
  }

  // Validate optional directFix strictly against sector fixes
  let directFix: string | undefined;
  if (typeof parsed.directFix === "string" && parsed.directFix.trim() !== "") {
    if (ctx.fixes.length > 0) {
      const resolved = resolveFixId(parsed.directFix, ctx.fixes);
      if (resolved !== null) {
        directFix = resolved;
      }
    } else {
      directFix = parsed.directFix.trim().toUpperCase();
    }
  }

  // Validate optional targetSpeedKt
  let targetSpeedKt: number | undefined;
  const rawSpd = parseFiniteNumberField(parsed.targetSpeedKt);
  if (rawSpd !== undefined) {
    const spd = Math.round(rawSpd);
    if (spd >= 120 && spd <= 600) {
      targetSpeedKt = spd;
    }
  }

  let identified = parsed.identified === true ? true : undefined;
  let radioCheck = parsed.radioCheck === true ? true : undefined;

  // Guard B: Strip any extracted field not grounded by an instruction cue in the
  // transcript/input text, while keeping the grounded part(s) of the message.
  const rawGroundingText = ctx.requireTranscript ? transcript : ctx.text;
  let altitudeAction: AltitudeAction | undefined;
  if (
    typeof rawGroundingText === "string" && rawGroundingText.trim().length > 0
  ) {
    const norm = normalizeForGrounding(rawGroundingText);
    if (identified === true && !GROUND_IDENT_RE.test(norm)) {
      identified = undefined;
    }
    if (radioCheck === true && !GROUND_RADIO_CHECK_RE.test(norm)) {
      radioCheck = undefined;
    }
    if (targetFlightLevel !== undefined && !GROUND_ALTITUDE_RE.test(norm)) {
      targetFlightLevel = undefined;
    }
    if (targetHeadingDeg !== undefined && !GROUND_HEADING_RE.test(norm)) {
      targetHeadingDeg = undefined;
      turnDirection = undefined;
    }
    if (
      directFix !== undefined &&
      !isDirectFixGrounded(norm, directFix, ctx.fixes)
    ) {
      directFix = undefined;
    }
    if (targetSpeedKt !== undefined && !GROUND_SPEED_RE.test(norm)) {
      targetSpeedKt = undefined;
    }

    const spokenAlt = extractSpokenAltitude(rawGroundingText);
    altitudeAction = spokenAlt.altitudeAction;

    // Guard C (Audio transcript numeric grounding): When Gemma's verbatim audio
    // transcript contains an explicit flight level or heading (e.g. "zero-eight-zero"
    // or "zero-three-zero"), trust the exact spoken digits over LLM JSON anchoring.
    if (ctx.requireTranscript) {
      if (
        targetFlightLevel !== undefined &&
        spokenAlt.targetFlightLevel !== undefined &&
        spokenAlt.targetFlightLevel >= 0 &&
        spokenAlt.targetFlightLevel <= 600
      ) {
        targetFlightLevel = spokenAlt.targetFlightLevel;
      }
      const spokenHdg = extractSpokenHeading(rawGroundingText);
      if (
        targetHeadingDeg !== undefined &&
        spokenHdg.targetHeadingDeg !== undefined &&
        spokenHdg.targetHeadingDeg >= 0 &&
        spokenHdg.targetHeadingDeg <= 360
      ) {
        targetHeadingDeg = spokenHdg.targetHeadingDeg;
        if (spokenHdg.turnDirection !== undefined) {
          turnDirection = spokenHdg.turnDirection;
        }
      }
    }
  }

  const hasInstruction = identified === true ||
    radioCheck === true ||
    targetFlightLevel !== undefined ||
    targetHeadingDeg !== undefined ||
    directFix !== undefined ||
    targetSpeedKt !== undefined;

  if (!hasInstruction) {
    return {
      command: null,
      rejectedCallsign: matchedCallsign,
      pilotText: pilotText ?? `${matchedAc!.spokenCallsign}, say again`,
      ...(transcript !== undefined ? { transcript } : {}),
      engine: "ollama",
    };
  }

  // VRR Rule (VC-11): Never accept control clearances before initial contact
  // (radar identification) is completed. Strip premature/hallucinated control
  // fields during initial contact, or reject pure clearances until identified.
  if (matchedAc!.identified === false) {
    if (identified !== true && radioCheck !== true) {
      return {
        command: null,
        rejectedCallsign: matchedCallsign,
        pilotText: pilotText ??
          `${matchedAc!.spokenCallsign}, confirm identified?`,
        ...(transcript !== undefined ? { transcript } : {}),
        engine: "ollama",
      };
    }
    return {
      command: {
        callsign: matchedCallsign,
        ...(identified === true ? { identified: true } : {}),
        ...(radioCheck === true ? { radioCheck: true } : {}),
      },
      ...(transcript !== undefined ? { transcript } : {}),
      engine: "ollama",
    };
  }

  // Guard D (Deterministic climb/descend direction check): Never convert an
  // explicit "descend"/"descent" into a climb or an explicit "climb" into a descent.
  if (targetFlightLevel !== undefined && altitudeAction !== undefined) {
    const currentFl = Math.round(matchedAc!.flightLevel);
    if (altitudeAction === "climb" && targetFlightLevel < currentFl) {
      return {
        command: null,
        rejectedCallsign: matchedCallsign,
        pilotText: `Negative, we are at flight level ${
          speakAviationDigits(currentFl)
        }, confirm descend flight level ${
          speakAviationDigits(targetFlightLevel)
        }, ${matchedAc!.spokenCallsign}?`,
        ...(transcript !== undefined ? { transcript } : {}),
        engine: "ollama",
      };
    }
    if (altitudeAction === "descend" && targetFlightLevel > currentFl) {
      return {
        command: null,
        rejectedCallsign: matchedCallsign,
        pilotText: `Negative, we are at flight level ${
          speakAviationDigits(currentFl)
        }, confirm climb flight level ${
          speakAviationDigits(targetFlightLevel)
        }, ${matchedAc!.spokenCallsign}?`,
        ...(transcript !== undefined ? { transcript } : {}),
        engine: "ollama",
      };
    }
  }

  const command: ClearanceCommand = {
    callsign: matchedCallsign,
    ...(identified === true ? { identified: true } : {}),
    ...(radioCheck === true ? { radioCheck: true } : {}),
    ...(targetFlightLevel !== undefined ? { targetFlightLevel } : {}),
    ...(targetFlightLevel !== undefined && altitudeAction !== undefined
      ? { altitudeAction }
      : {}),
    ...(targetHeadingDeg !== undefined ? { targetHeadingDeg } : {}),
    ...(turnDirection !== undefined ? { turnDirection } : {}),
    ...(directFix !== undefined ? { directFix } : {}),
    ...(targetSpeedKt !== undefined ? { targetSpeedKt } : {}),
  };

  // Accepted commands intentionally let KinematicExerciseSource compose the
  // guaranteed-faithful ICAO readback so TTS always matches applied physics.
  return {
    command,
    ...(transcript !== undefined ? { transcript } : {}),
    engine: "ollama",
  };
}

/**
 * Optional local Ollama (Gemma 4) NLU clearance & readback adapter with
 * deterministic fast-path and automatic fallback to `parseAtcClearance`.
 */
export class OllamaClearanceNlu {
  readonly #config: OllamaNluConfig;
  readonly #fetchFn: typeof fetch;
  readonly #onWarn: ((message: string) => void) | undefined;

  constructor(options: OllamaNluOptions) {
    this.#config = options.config;
    this.#fetchFn = options.fetchFn ?? fetch;
    this.#onWarn = options.onWarn;
  }

  get config(): OllamaNluConfig {
    return this.#config;
  }

  /**
   * Fire-and-forget model pre-load into Ollama memory (`keep_alive`) so the
   * first controller PTT clearance avoids cold-load latency.
   */
  warmup(): void {
    if (!this.#config.enabled) return;
    void this.#fetchFn(`${this.#config.host}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: this.#config.model,
        messages: [],
        keep_alive: OLLAMA_KEEP_ALIVE,
      }),
    }).then((res) => res.body?.cancel()).catch(() => {});
  }

  /**
   * Resolve a controller clearance transcript using the configured hybrid strategy.
   * Always falls back safely to the deterministic parser on error or timeout.
   */
  async resolve(ctx: ClearanceParseContext): Promise<ClearanceParseOutcome> {
    const activeCallsigns = ctx.aircraft.map((a) => a.callsign);
    const deterministicCmd = parseAtcClearance(ctx.text, activeCallsigns);
    const deterministicValid = deterministicCmd !== null &&
      isCommandValidForSector(deterministicCmd, ctx);

    if (!this.#config.enabled) {
      return { command: deterministicCmd, engine: "deterministic" };
    }

    // Fast-path: keep compact/exact text commands instant in "hybrid" mode,
    // and avoid LLM latency for already-valid commands in "fallback" mode.
    const preferFastPath = this.#config.mode === "fallback" ||
      (this.#config.mode === "hybrid" && ctx.source === "text");

    if (preferFastPath && deterministicValid) {
      return { command: deterministicCmd, engine: "deterministic" };
    }

    const aiOutcome = await this.#queryOllama(ctx);
    if (aiOutcome === null) {
      // Transport/timeout/JSON failure -> graceful fallback
      return { command: deterministicCmd, engine: "deterministic" };
    }

    if (aiOutcome.command !== null) {
      return aiOutcome;
    }

    // If the pseudo-pilot intentionally rejected/queried the clearance with a
    // specific ICAO reply (e.g. climb/descend contradiction, missing parameter,
    // or strict ICAO phraseology violation), honor the pseudo-pilot's response.
    if (aiOutcome.pilotText !== undefined) {
      return aiOutcome;
    }

    // Otherwise, if the model simply failed to parse a crystal-clear command
    // that deterministic parsing validated cleanly, accept the deterministic parse.
    if (deterministicValid) {
      return { command: deterministicCmd, engine: "deterministic" };
    }

    // Preserve specific kinematic rejection messages (e.g. "unable direct XYZ")
    // when deterministic parsed an active callsign with an out-of-range value.
    if (
      deterministicCmd !== null &&
      ctx.aircraft.some(
        (a) => a.callsign.toUpperCase() === deterministicCmd.callsign,
      )
    ) {
      return { command: deterministicCmd, engine: "deterministic" };
    }

    return aiOutcome;
  }

  /**
   * Single-shot native audio transcription + ATC clearance extraction using
   * Ollama's OpenAI-compatible `/v1/chat/completions` `input_audio` endpoint
   * (supported by multimodal Gemma 4 E2B / E4B models).
   */
  async resolveAudio(
    ctx: AudioClearanceContext,
  ): Promise<ClearanceParseOutcome> {
    if (!this.#config.enabled) {
      return {
        command: null,
        pilotText: "Local AI audio transcription is disabled",
        engine: "ollama",
      };
    }

    const controller = new AbortController();
    const timer = globalThis.setTimeout(
      () => controller.abort(),
      this.#config.timeoutMs,
    );

    try {
      const res = await this.#fetchFn(
        `${this.#config.host}/v1/chat/completions`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            model: this.#config.model,
            temperature: 0,
            reasoning_effort: "none",
            max_tokens: 180,
            response_format: {
              type: "json_schema",
              json_schema: {
                name: "atc_audio_clearance",
                strict: true,
                schema: AUDIO_CLEARANCE_JSON_SCHEMA,
              },
            },
            messages: [
              {
                role: "system",
                content: buildSystemPrompt(this.#config.strictIcao, "audio"),
              },
              {
                role: "user",
                content: [
                  { type: "text", text: buildAudioUserPrompt(ctx) },
                  {
                    type: "input_audio",
                    input_audio: {
                      data: ctx.audioBase64,
                      format: ctx.format,
                    },
                  },
                ],
              },
            ],
          }),
        },
      );

      if (!res.ok) {
        this.#onWarn?.(`Ollama audio endpoint returned HTTP ${res.status}`);
        return {
          command: null,
          pilotText: "Station calling, say again",
          engine: "ollama",
        };
      }

      const data = (await res.json()) as OpenAiChatCompletionsResponse;
      const content = data.choices?.[0]?.message?.content;
      if (typeof content !== "string" || content.trim().length === 0) {
        this.#onWarn?.("Ollama audio endpoint returned empty content");
        return {
          command: null,
          pilotText: "Station calling, say again",
          engine: "ollama",
        };
      }

      const validated = validateOllamaClearanceJson(content, {
        aircraft: ctx.aircraft,
        fixes: ctx.fixes,
        requireTranscript: true,
      });
      if (!validated) {
        this.#onWarn?.("Ollama audio endpoint returned invalid JSON");
        return {
          command: null,
          pilotText: "Station calling, say again",
          engine: "ollama",
        };
      }

      // If Gemma 4 transcribed clean text without giving an explicit ICAO rejection
      // reply, try deterministic parsing on the transcript as a safety net.
      if (
        validated.command === null &&
        validated.pilotText === undefined &&
        validated.transcript
      ) {
        const fallbackCmd = parseAtcClearance(
          validated.transcript,
          ctx.aircraft.map((a) => a.callsign),
        );
        if (
          fallbackCmd &&
          isCommandValidForSector(fallbackCmd, {
            text: validated.transcript,
            source: "speech",
            aircraft: ctx.aircraft,
            fixes: ctx.fixes,
          })
        ) {
          return {
            command: fallbackCmd,
            transcript: validated.transcript,
            engine: "ollama",
            rawResponse: content.trim(),
          };
        }
      }

      return { ...validated, rawResponse: content.trim() };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      this.#onWarn?.(`Ollama audio request failed (${detail})`);
      return {
        command: null,
        pilotText: "Station calling, say again",
        engine: "ollama",
      };
    } finally {
      globalThis.clearTimeout(timer);
    }
  }

  async #queryOllama(
    ctx: ClearanceParseContext,
  ): Promise<ClearanceParseOutcome | null> {
    const controller = new AbortController();
    const timer = globalThis.setTimeout(
      () => controller.abort(),
      this.#config.timeoutMs,
    );

    try {
      const res = await this.#fetchFn(`${this.#config.host}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          model: this.#config.model,
          stream: false,
          think: false,
          keep_alive: OLLAMA_KEEP_ALIVE,
          format: CLEARANCE_JSON_SCHEMA,
          options: {
            temperature: 0,
            num_predict: 128,
          },
          messages: [
            {
              role: "system",
              content: buildSystemPrompt(this.#config.strictIcao, "text"),
            },
            { role: "user", content: buildUserPrompt(ctx) },
          ],
        }),
      });

      if (!res.ok) {
        this.#onWarn?.(
          `Ollama NLU HTTP ${res.status} — falling back to deterministic parser`,
        );
        return null;
      }

      const data = (await res.json()) as OllamaChatResponse;
      const content = data.message?.content;
      if (typeof content !== "string" || content.trim().length === 0) {
        this.#onWarn?.(
          "Ollama NLU returned empty content — falling back to deterministic parser",
        );
        return null;
      }

      const validated = validateOllamaClearanceJson(content, {
        aircraft: ctx.aircraft,
        fixes: ctx.fixes,
        text: ctx.text,
      });
      if (!validated) {
        this.#onWarn?.(
          "Ollama NLU returned invalid JSON — falling back to deterministic parser",
        );
        return null;
      }

      return { ...validated, rawResponse: content.trim() };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      this.#onWarn?.(
        `Ollama NLU request failed (${detail}) — falling back to deterministic parser`,
      );
      return null;
    } finally {
      globalThis.clearTimeout(timer);
    }
  }
}
