import { parseAtcClearance } from "../../shared/clearance-parser.ts";
import {
  type ClientMessage,
  createMessage,
  type ServerMessage,
} from "../../shared/protocol.ts";
import type {
  AircraftState,
  MapFixElement,
  SimState,
} from "../../shared/types.ts";
import type {
  AudioClearanceResolverFn,
  ClearanceResolverFn,
} from "../ai/ollama-nlu.ts";
import type { ExerciseLoader } from "./exercise-loader.ts";
import type {
  ClearanceCommand,
  ClearanceResult,
  ExerciseSource,
} from "./exercise-source.ts";

export type ClearanceParserFn = (
  text: string,
  activeCallsigns: readonly string[],
) => ClearanceCommand | null;

export interface ClearanceLogEntry {
  readonly sessionId: string;
  readonly source: "speech" | "text" | "ai-audio";
  readonly inputText: string;
  readonly engine: "deterministic" | "ollama";
  readonly durationMs: number;
  readonly command: ClearanceCommand | null;
  readonly rawResponse?: string;
  readonly result: ClearanceResult;
}

export interface SimulationSessionOptions {
  readonly sessionId: string;
  readonly loader: ExerciseLoader;
  readonly onSend: (msg: ServerMessage) => void;
  /** Base simulated 1-second tick interval in ms (defaults to 1000; lower in tests). */
  readonly tickBaseMs?: number;
  /** Simulated exercise load delay in ms so client shows Loading banner (defaults to 350; 0 in tests). */
  readonly loadDelayMs?: number;
  /** Optional synchronous ATC clearance parser (defaults to deterministic ICAO parser). */
  readonly parseClearance?: ClearanceParserFn;
  /** Optional async/context-aware clearance resolver (e.g. local Ollama Gemma 4 NLU). */
  readonly resolveClearance?: ClearanceResolverFn;
  /** Optional async multimodal audio clearance resolver (e.g. local Ollama Gemma 4 audio). */
  readonly resolveAudioClearance?: AudioClearanceResolverFn;
  /** Optional callback invoked after each resolved clearance (e.g. CLI logging when AI NLU is active). */
  readonly onClearanceLog?: (entry: ClearanceLogEntry) => void;
}

/**
 * Per-connection authoritative ATC simulation session (SimControlD + ATCoach equivalent).
 */
export class SimulationSession {
  readonly #sessionId: string;
  readonly #loader: ExerciseLoader;
  readonly #onSend: (msg: ServerMessage) => void;
  readonly #tickBaseMs: number;
  readonly #loadDelayMs: number;
  readonly #parseClearance: ClearanceParserFn;
  readonly #resolveClearance: ClearanceResolverFn | undefined;
  readonly #resolveAudioClearance: AudioClearanceResolverFn | undefined;
  readonly #onClearanceLog: ((entry: ClearanceLogEntry) => void) | undefined;

  #state: SimState = "connected";
  #exerciseId: string | null = null;
  #source: ExerciseSource | null = null;
  #simTimeSec = 0;
  #speed = 1;
  #tickTimer: ReturnType<typeof globalThis.setInterval> | undefined;
  #loadTimer: ReturnType<typeof globalThis.setTimeout> | undefined;
  #disposed = false;

  constructor(options: SimulationSessionOptions) {
    this.#sessionId = options.sessionId;
    this.#loader = options.loader;
    this.#onSend = options.onSend;
    this.#tickBaseMs = options.tickBaseMs ?? 1000;
    this.#loadDelayMs = options.loadDelayMs ?? 350;
    this.#parseClearance = options.parseClearance ?? parseAtcClearance;
    this.#resolveClearance = options.resolveClearance;
    this.#resolveAudioClearance = options.resolveAudioClearance;
    this.#onClearanceLog = options.onClearanceLog;
  }

  get sessionId(): string {
    return this.#sessionId;
  }

  get state(): SimState {
    return this.#state;
  }

  get simTimeSec(): number {
    return this.#simTimeSec;
  }

  get speed(): number {
    return this.#speed;
  }

  get exerciseId(): string | null {
    return this.#exerciseId;
  }

  handleMessage(msg: ClientMessage): void {
    if (this.#disposed) return;

    switch (msg.type) {
      case "sim:load":
        this.#handleLoad(msg.payload.exerciseId);
        break;
      case "sim:start":
        this.#handleStart();
        break;
      case "sim:pause":
        this.#handlePause();
        break;
      case "sim:resume":
        this.#handleResume();
        break;
      case "sim:terminate":
        this.#handleTerminate();
        break;
      case "sim:speed":
        this.#handleSpeed(msg.payload.multiplier);
        break;
      case "voice:clearance":
        this.#handleClearance(msg.payload.text, msg.payload.source);
        break;
      case "voice:audio":
        this.#handleAudioClearance(
          msg.payload.audioBase64,
          msg.payload.format,
        );
        break;
    }
  }

  dispose(): void {
    this.#disposed = true;
    this.#clearTimers();
    this.#source?.dispose?.();
    this.#source = null;
  }

  #handleLoad(exerciseId: string): void {
    if (
      this.#state !== "connected" &&
      this.#state !== "terminated" &&
      this.#state !== "ready"
    ) {
      this.#sendNotice(
        "warn",
        `Cannot load exercise while session is ${this.#state}`,
      );
      return;
    }

    if (!this.#loader.hasExercise(exerciseId)) {
      this.#sendNotice("error", `Unknown exercise: ${exerciseId}`);
      return;
    }

    this.#clearTimers();
    this.#source?.dispose?.();
    this.#source = null;
    this.#exerciseId = exerciseId;
    this.#simTimeSec = 0;
    this.#state = "loading";
    this.#sendState("Loading exercise...");

    const onSourceNotice = (
      level: "info" | "warn" | "error",
      text: string,
    ) => {
      if (!this.#disposed) {
        this.#sendNotice(level, text);
      }
    };

    const finishLoad = async () => {
      if (this.#disposed || this.#state !== "loading") return;
      try {
        const created = this.#loader.createSource(exerciseId);
        this.#source = created;
        if (created.prefetch) {
          await created.prefetch(onSourceNotice);
        }
        if (
          this.#disposed ||
          this.#state !== "loading" ||
          this.#source !== created
        ) {
          created.dispose?.();
          return;
        }
        this.#simTimeSec = 0;
        this.#state = "ready";
        this.#sendState("Exercise loaded — ready");
      } catch (err) {
        const text = err instanceof Error ? err.message : String(err);
        this.#source?.dispose?.();
        this.#state = "connected";
        this.#exerciseId = null;
        this.#source = null;
        this.#sendState();
        this.#sendNotice("error", `Failed to load exercise: ${text}`);
      }
    };

    if (this.#loadDelayMs <= 0) {
      void finishLoad();
    } else {
      this.#loadTimer = globalThis.setTimeout(
        () => void finishLoad(),
        this.#loadDelayMs,
      );
    }
  }

  #handleStart(): void {
    if (this.#state !== "ready" || !this.#source) {
      this.#sendNotice(
        "warn",
        `Cannot start simulation from state ${this.#state}`,
      );
      return;
    }

    this.#state = "running";
    this.#source.start?.((level, text) => {
      if (!this.#disposed) this.#sendNotice(level, text);
    });
    this.#sendState("Simulation running");
    this.#sendTracks();
    this.#startTickLoop();
  }

  #handlePause(): void {
    if (this.#state !== "running") {
      this.#sendNotice("warn", "Simulation is not running");
      return;
    }

    this.#clearTickTimer();
    this.#source?.stop?.();
    this.#state = "paused";
    this.#sendState("Simulation paused");
  }

  #handleResume(): void {
    if (this.#state !== "paused" || !this.#source) {
      this.#sendNotice("warn", "Simulation is not paused");
      return;
    }

    this.#state = "running";
    this.#source.start?.((level, text) => {
      if (!this.#disposed) this.#sendNotice(level, text);
    });
    this.#sendState("Simulation resumed");
    this.#startTickLoop();
  }

  #handleTerminate(): void {
    if (
      this.#state !== "loading" &&
      this.#state !== "ready" &&
      this.#state !== "running" &&
      this.#state !== "paused"
    ) {
      return;
    }

    this.#clearTimers();
    this.#source?.dispose?.();
    this.#source = null;
    this.#simTimeSec = 0;
    this.#state = "terminated";
    this.#sendState("Exercise terminated");
    this.#onSend(
      createMessage("radar:tracks", {
        simTimeSec: 0,
        aircraft: [],
      }),
    );
  }

  #handleSpeed(multiplier: number): void {
    const clamped = Math.max(1, Math.min(4, Math.round(multiplier)));
    this.#speed = clamped;
    if (this.#state === "running") {
      this.#startTickLoop();
    }
    this.#sendState();
  }

  #handleClearance(text: string, source: "speech" | "text"): void {
    if (this.#state !== "running" || !this.#source) {
      this.#sendNotice("warn", "Start an exercise before issuing clearances");
      return;
    }

    // In ADS-B replay / live monitoring modes, return the graceful disabled notice
    if (
      this.#source.summary.kind === "adsb-replay" ||
      this.#source.summary.kind === "adsb-live"
    ) {
      const res = this.#source.applyClearance({ callsign: "" });
      this.#onSend(createMessage("voice:readback", res));
      return;
    }

    if (this.#resolveClearance) {
      const sourceRef = this.#source;
      const aircraft = sourceRef.getAircraft();
      const fixes = this.#loader.getFixesForMap(sourceRef.summary.mapId);
      void this.#resolveAndApplyClearance(
        text,
        source,
        sourceRef,
        aircraft,
        fixes,
      );
      return;
    }

    const activeCallsigns = this.#source.getAircraft().map((a) => a.callsign);
    const parsed = this.#parseClearance(text, activeCallsigns);
    if (!parsed) {
      this.#onSend(
        createMessage("voice:readback", {
          callsign: null,
          accepted: false,
          pilotText: "Station calling, say again",
        }),
      );
      return;
    }

    const result = this.#source.applyClearance(parsed);
    this.#onSend(createMessage("voice:readback", result));
  }

  async #resolveAndApplyClearance(
    text: string,
    source: "speech" | "text",
    sourceRef: ExerciseSource,
    aircraft: readonly AircraftState[],
    fixes: readonly MapFixElement[],
  ): Promise<void> {
    if (!this.#resolveClearance) return;
    const t0 = performance.now();
    let outcome;
    try {
      outcome = await this.#resolveClearance({
        text,
        source,
        aircraft,
        fixes,
      });
    } catch {
      const activeCallsigns = aircraft.map((a) => a.callsign);
      outcome = {
        command: this.#parseClearance(text, activeCallsigns),
        engine: "deterministic" as const,
      };
    }
    const durationMs = Math.round(performance.now() - t0);

    // Guard against session disconnect, pause, or exercise swap while awaiting NLU
    if (
      this.#disposed ||
      this.#state !== "running" ||
      this.#source !== sourceRef
    ) {
      return;
    }

    if (!outcome.command) {
      const rejected: ClearanceResult = {
        callsign: outcome.rejectedCallsign ?? null,
        accepted: false,
        pilotText: outcome.pilotText ?? "Station calling, say again",
      };
      this.#onClearanceLog?.({
        sessionId: this.#sessionId,
        source,
        inputText: text,
        engine: outcome.engine,
        durationMs,
        command: null,
        ...(outcome.rawResponse !== undefined
          ? { rawResponse: outcome.rawResponse }
          : {}),
        result: rejected,
      });
      this.#onSend(createMessage("voice:readback", rejected));
      return;
    }

    const result = sourceRef.applyClearance(outcome.command);
    const finalResult: ClearanceResult = result.accepted && outcome.pilotText
      ? { ...result, pilotText: outcome.pilotText }
      : result;

    this.#onClearanceLog?.({
      sessionId: this.#sessionId,
      source,
      inputText: text,
      engine: outcome.engine,
      durationMs,
      command: outcome.command,
      ...(outcome.rawResponse !== undefined
        ? { rawResponse: outcome.rawResponse }
        : {}),
      result: finalResult,
    });
    this.#onSend(createMessage("voice:readback", finalResult));
  }

  #handleAudioClearance(audioBase64: string, format: "wav"): void {
    if (this.#state !== "running" || !this.#source) {
      this.#sendNotice("warn", "Start an exercise before issuing clearances");
      return;
    }

    if (
      this.#source.summary.kind === "adsb-replay" ||
      this.#source.summary.kind === "adsb-live"
    ) {
      const res = this.#source.applyClearance({ callsign: "" });
      this.#onSend(createMessage("voice:readback", res));
      return;
    }

    if (!this.#resolveAudioClearance) {
      this.#sendNotice(
        "warn",
        "Local AI audio transcription is not available on this server",
      );
      return;
    }

    const sourceRef = this.#source;
    const aircraft = sourceRef.getAircraft();
    const fixes = this.#loader.getFixesForMap(sourceRef.summary.mapId);
    void this.#resolveAndApplyAudioClearance(
      audioBase64,
      format,
      sourceRef,
      aircraft,
      fixes,
    );
  }

  async #resolveAndApplyAudioClearance(
    audioBase64: string,
    format: "wav",
    sourceRef: ExerciseSource,
    aircraft: readonly AircraftState[],
    fixes: readonly MapFixElement[],
  ): Promise<void> {
    if (!this.#resolveAudioClearance) return;
    const t0 = performance.now();
    let outcome;
    try {
      outcome = await this.#resolveAudioClearance({
        audioBase64,
        format,
        aircraft,
        fixes,
      });
    } catch {
      outcome = {
        command: null,
        pilotText: "Station calling, say again",
        engine: "ollama" as const,
      };
    }
    const durationMs = Math.round(performance.now() - t0);

    if (
      this.#disposed ||
      this.#state !== "running" ||
      this.#source !== sourceRef
    ) {
      return;
    }

    const heardText = outcome.transcript ?? "(unintelligible audio)";

    if (!outcome.command) {
      const rejected: ClearanceResult = {
        callsign: outcome.rejectedCallsign ?? null,
        accepted: false,
        pilotText: outcome.pilotText ?? "Station calling, say again",
      };
      this.#onClearanceLog?.({
        sessionId: this.#sessionId,
        source: "ai-audio",
        inputText: heardText,
        engine: outcome.engine,
        durationMs,
        command: null,
        ...(outcome.rawResponse !== undefined
          ? { rawResponse: outcome.rawResponse }
          : {}),
        result: rejected,
      });
      this.#onSend(
        createMessage("voice:readback", {
          ...rejected,
          ...(outcome.transcript !== undefined
            ? { transcript: outcome.transcript }
            : {}),
        }),
      );
      return;
    }

    const result = sourceRef.applyClearance(outcome.command);
    const finalResult: ClearanceResult = result.accepted && outcome.pilotText
      ? { ...result, pilotText: outcome.pilotText }
      : result;

    this.#onClearanceLog?.({
      sessionId: this.#sessionId,
      source: "ai-audio",
      inputText: heardText,
      engine: outcome.engine,
      durationMs,
      command: outcome.command,
      ...(outcome.rawResponse !== undefined
        ? { rawResponse: outcome.rawResponse }
        : {}),
      result: finalResult,
    });
    this.#onSend(
      createMessage("voice:readback", {
        ...finalResult,
        ...(outcome.transcript !== undefined
          ? { transcript: outcome.transcript }
          : {}),
      }),
    );
  }

  #startTickLoop(): void {
    this.#clearTickTimer();
    const intervalMs = Math.max(10, Math.round(this.#tickBaseMs / this.#speed));
    this.#tickTimer = globalThis.setInterval(() => {
      this.#tickOnce();
    }, intervalMs);
  }

  #tickOnce(): void {
    if (this.#disposed || this.#state !== "running" || !this.#source) return;
    this.#simTimeSec += 1;
    const checkins = this.#source.step(1);
    this.#sendTracks();

    for (const tx of checkins) {
      this.#onSend(
        createMessage("voice:readback", {
          callsign: tx.callsign,
          accepted: true,
          commandSummary: "CHECK-IN",
          pilotText: tx.pilotText,
        }),
      );
    }
  }

  #sendState(message?: string): void {
    this.#onSend(
      createMessage("sim:state", {
        state: this.#state,
        exerciseId: this.#exerciseId,
        simTimeSec: this.#simTimeSec,
        speed: this.#speed,
        ...(message !== undefined ? { message } : {}),
      }),
    );
  }

  #sendTracks(): void {
    this.#onSend(
      createMessage("radar:tracks", {
        simTimeSec: this.#simTimeSec,
        aircraft: this.#source ? this.#source.getAircraft() : [],
      }),
    );
  }

  #sendNotice(
    level: "info" | "warn" | "error",
    text: string,
    displayOnCanvas?: boolean,
  ): void {
    this.#onSend(
      createMessage("sim:notice", {
        level,
        text,
        ...(displayOnCanvas !== undefined ? { displayOnCanvas } : {}),
      }),
    );
  }

  #clearTickTimer(): void {
    if (this.#tickTimer !== undefined) {
      globalThis.clearInterval(this.#tickTimer);
      this.#tickTimer = undefined;
    }
  }

  #clearTimers(): void {
    this.#clearTickTimer();
    if (this.#loadTimer !== undefined) {
      globalThis.clearTimeout(this.#loadTimer);
      this.#loadTimer = undefined;
    }
  }
}
