import type {
  AircraftState,
  ExerciseSummary,
  ServerDefaults,
  SimState,
} from "./types.ts";

export const PROTOCOL_VERSION = 1 as const;

export class ProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProtocolError";
  }
}

export interface MessageEnvelope<TType extends string, TPayload> {
  readonly version: typeof PROTOCOL_VERSION;
  readonly type: TType;
  readonly timestamp: number;
  readonly payload: TPayload;
}

// ---------------------------------------------------------------------------
// Client -> Server Messages
// ---------------------------------------------------------------------------

export type SimLoadMessage = MessageEnvelope<
  "sim:load",
  { readonly exerciseId: string; readonly voiceModel: string }
>;
export type SimStartMessage = MessageEnvelope<
  "sim:start",
  Record<string, never>
>;
export type SimPauseMessage = MessageEnvelope<
  "sim:pause",
  Record<string, never>
>;
export type SimResumeMessage = MessageEnvelope<
  "sim:resume",
  Record<string, never>
>;
export type SimTerminateMessage = MessageEnvelope<
  "sim:terminate",
  Record<string, never>
>;
export type SimSpeedMessage = MessageEnvelope<
  "sim:speed",
  { readonly multiplier: number }
>;
export type VoiceClearanceMessage = MessageEnvelope<
  "voice:clearance",
  {
    readonly text: string;
    readonly source: "speech" | "text";
    readonly voiceModel: string;
  }
>;
export type VoiceAudioMessage = MessageEnvelope<
  "voice:audio",
  {
    readonly audioBase64: string;
    readonly format: "wav";
    readonly voiceModel: string;
  }
>;

export type ClientMessage =
  | SimLoadMessage
  | SimStartMessage
  | SimPauseMessage
  | SimResumeMessage
  | SimTerminateMessage
  | SimSpeedMessage
  | VoiceClearanceMessage
  | VoiceAudioMessage;

// ---------------------------------------------------------------------------
// Server -> Client Messages
// ---------------------------------------------------------------------------

export type SessionWelcomeMessage = MessageEnvelope<
  "session:welcome",
  {
    readonly sessionId: string;
    readonly exercises: readonly ExerciseSummary[];
    readonly defaults: ServerDefaults;
  }
>;
export type SimStateMessage = MessageEnvelope<
  "sim:state",
  {
    readonly state: SimState;
    readonly exerciseId: string | null;
    readonly simTimeSec: number;
    readonly speed: number;
    readonly message?: string;
  }
>;
export type RadarTracksMessage = MessageEnvelope<
  "radar:tracks",
  {
    readonly simTimeSec: number;
    readonly aircraft: readonly AircraftState[];
  }
>;
export type VoiceReadbackMessage = MessageEnvelope<
  "voice:readback",
  {
    readonly callsign: string | null;
    readonly accepted: boolean;
    readonly commandSummary?: string;
    readonly pilotText: string;
    /** Optional verbatim transcript heard by the AI audio backend. */
    readonly transcript?: string;
  }
>;
export type SimNoticeMessage = MessageEnvelope<
  "sim:notice",
  {
    readonly level: "info" | "warn" | "error";
    readonly text: string;
    readonly displayOnCanvas?: boolean;
  }
>;

export type ServerMessage =
  | SessionWelcomeMessage
  | SimStateMessage
  | RadarTracksMessage
  | VoiceReadbackMessage
  | SimNoticeMessage;

// ---------------------------------------------------------------------------
// Message Factory
// ---------------------------------------------------------------------------

export function createMessage<TType extends string, const TPayload>(
  type: TType,
  payload: TPayload,
  timestamp = Date.now(),
): MessageEnvelope<TType, TPayload> {
  return {
    version: PROTOCOL_VERSION,
    type,
    timestamp,
    payload,
  };
}

// ---------------------------------------------------------------------------
// Runtime Schema Validators (Thesis Ch. 10.3 Deserialization Integrity)
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseEnvelopeBase(
  raw: string,
): {
  readonly type: string;
  readonly timestamp: number;
  readonly payload: Record<string, unknown>;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ProtocolError("Invalid JSON message");
  }

  if (!isRecord(parsed)) {
    throw new ProtocolError("Protocol message must be a JSON object");
  }
  if (parsed.version !== PROTOCOL_VERSION) {
    throw new ProtocolError(
      `Unsupported protocol version: ${String(parsed.version)}`,
    );
  }
  if (typeof parsed.type !== "string" || parsed.type.length === 0) {
    throw new ProtocolError("Missing or invalid message type");
  }
  if (
    typeof parsed.timestamp !== "number" || !Number.isFinite(parsed.timestamp)
  ) {
    throw new ProtocolError("Missing or invalid message timestamp");
  }
  if (!isRecord(parsed.payload)) {
    throw new ProtocolError("Message payload must be an object");
  }

  return {
    type: parsed.type,
    timestamp: parsed.timestamp,
    payload: parsed.payload,
  };
}

function requireString(
  obj: Record<string, unknown>,
  field: string,
  allowEmpty = false,
): string {
  const val = obj[field];
  if (typeof val !== "string" || (!allowEmpty && val.trim().length === 0)) {
    throw new ProtocolError(`Invalid string field "${field}"`);
  }
  return val;
}

function requireFiniteNumber(
  obj: Record<string, unknown>,
  field: string,
): number {
  const val = obj[field];
  if (typeof val !== "number" || !Number.isFinite(val)) {
    throw new ProtocolError(`Invalid numeric field "${field}"`);
  }
  return val;
}

const VALID_SIM_STATES: ReadonlySet<string> = new Set([
  "disconnected",
  "connecting",
  "connected",
  "loading",
  "ready",
  "running",
  "paused",
  "terminated",
]);

const VALID_NOTICE_LEVELS: ReadonlySet<string> = new Set([
  "info",
  "warn",
  "error",
]);

/** Parse and strictly validate an incoming Client -> Server WebSocket JSON frame. */
export function parseClientMessage(raw: string): ClientMessage {
  const { type, timestamp, payload } = parseEnvelopeBase(raw);

  switch (type) {
    case "sim:load": {
      const exerciseId = requireString(payload, "exerciseId");
      const voiceModel = requireString(payload, "voiceModel");
      return createMessage("sim:load", { exerciseId, voiceModel }, timestamp);
    }
    case "sim:start":
      return createMessage("sim:start", {}, timestamp);
    case "sim:pause":
      return createMessage("sim:pause", {}, timestamp);
    case "sim:resume":
      return createMessage("sim:resume", {}, timestamp);
    case "sim:terminate":
      return createMessage("sim:terminate", {}, timestamp);
    case "sim:speed": {
      const multiplier = requireFiniteNumber(payload, "multiplier");
      if (multiplier < 1 || multiplier > 4) {
        throw new ProtocolError(
          `Speed multiplier out of range [1, 4]: ${multiplier}`,
        );
      }
      return createMessage("sim:speed", { multiplier }, timestamp);
    }
    case "voice:clearance": {
      const text = requireString(payload, "text");
      const source = payload.source;
      if (source !== "speech" && source !== "text") {
        throw new ProtocolError(`Invalid clearance source: ${String(source)}`);
      }
      const validSource: "speech" | "text" = source;
      const voiceModel = requireString(payload, "voiceModel");
      return createMessage(
        "voice:clearance",
        { text, source: validSource, voiceModel },
        timestamp,
      );
    }
    case "voice:audio": {
      const audioBase64 = requireString(payload, "audioBase64");
      if (audioBase64.length > 6_000_000) {
        throw new ProtocolError("Audio payload exceeds maximum allowed size");
      }
      const format = payload.format;
      if (format !== "wav") {
        throw new ProtocolError(`Unsupported audio format: ${String(format)}`);
      }
      const voiceModel = requireString(payload, "voiceModel");
      return createMessage(
        "voice:audio",
        { audioBase64, format: "wav", voiceModel },
        timestamp,
      );
    }
    default:
      throw new ProtocolError(`Unknown client message type: "${type}"`);
  }
}

/** Parse and strictly validate an incoming Server -> Client WebSocket JSON frame. */
export function parseServerMessage(raw: string): ServerMessage {
  const { type, timestamp, payload } = parseEnvelopeBase(raw);

  switch (type) {
    case "session:welcome": {
      const sessionId = requireString(payload, "sessionId");
      if (!Array.isArray(payload.exercises)) {
        throw new ProtocolError('Invalid "exercises" array in session:welcome');
      }
      if (!isRecord(payload.defaults)) {
        throw new ProtocolError('Invalid "defaults" object in session:welcome');
      }
      return createMessage(
        "session:welcome",
        {
          sessionId,
          exercises: payload.exercises as readonly ExerciseSummary[],
          defaults: payload.defaults as unknown as ServerDefaults,
        },
        timestamp,
      );
    }
    case "sim:state": {
      const state = requireString(payload, "state");
      if (!VALID_SIM_STATES.has(state)) {
        throw new ProtocolError(`Invalid sim:state value: "${state}"`);
      }
      const exerciseId = payload.exerciseId === null
        ? null
        : requireString(payload, "exerciseId");
      const simTimeSec = requireFiniteNumber(payload, "simTimeSec");
      const speed = requireFiniteNumber(payload, "speed");
      const message = typeof payload.message === "string"
        ? payload.message
        : undefined;
      return createMessage(
        "sim:state",
        {
          state: state as SimState,
          exerciseId,
          simTimeSec,
          speed,
          ...(message !== undefined ? { message } : {}),
        },
        timestamp,
      );
    }
    case "radar:tracks": {
      const simTimeSec = requireFiniteNumber(payload, "simTimeSec");
      if (!Array.isArray(payload.aircraft)) {
        throw new ProtocolError('Invalid "aircraft" array in radar:tracks');
      }
      return createMessage(
        "radar:tracks",
        {
          simTimeSec,
          aircraft: payload.aircraft as readonly AircraftState[],
        },
        timestamp,
      );
    }
    case "voice:readback": {
      const callsign = payload.callsign === null
        ? null
        : requireString(payload, "callsign");
      if (typeof payload.accepted !== "boolean") {
        throw new ProtocolError('Invalid "accepted" boolean in voice:readback');
      }
      const pilotText = requireString(payload, "pilotText");
      const commandSummary = typeof payload.commandSummary === "string"
        ? payload.commandSummary
        : undefined;
      const transcript = typeof payload.transcript === "string"
        ? payload.transcript
        : undefined;
      return createMessage(
        "voice:readback",
        {
          callsign,
          accepted: payload.accepted,
          pilotText,
          ...(commandSummary !== undefined ? { commandSummary } : {}),
          ...(transcript !== undefined ? { transcript } : {}),
        },
        timestamp,
      );
    }
    case "sim:notice": {
      const level = requireString(payload, "level");
      if (!VALID_NOTICE_LEVELS.has(level)) {
        throw new ProtocolError(`Invalid sim:notice level: "${level}"`);
      }
      const text = requireString(payload, "text");
      const displayOnCanvas = typeof payload.displayOnCanvas === "boolean"
        ? payload.displayOnCanvas
        : undefined;
      return createMessage(
        "sim:notice",
        {
          level: level as "info" | "warn" | "error",
          text,
          ...(displayOnCanvas !== undefined ? { displayOnCanvas } : {}),
        },
        timestamp,
      );
    }
    default:
      throw new ProtocolError(`Unknown server message type: "${type}"`);
  }
}
