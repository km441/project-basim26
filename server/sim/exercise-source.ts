import type { AircraftState, ExerciseSummary } from "../../shared/types.ts";

export type TurnDirection = "left" | "right" | "shortest";
export type AltitudeAction = "climb" | "descend" | "maintain";

export interface ClearanceCommand {
  readonly callsign: string;
  readonly identified?: boolean;
  readonly radioCheck?: boolean;
  readonly targetFlightLevel?: number;
  readonly altitudeAction?: AltitudeAction;
  readonly targetHeadingDeg?: number;
  readonly turnDirection?: TurnDirection;
  readonly directFix?: string;
  readonly targetSpeedKt?: number;
  readonly summary?: string;
}

export interface ClearanceResult {
  readonly callsign: string | null;
  readonly accepted: boolean;
  readonly commandSummary?: string;
  readonly pilotText: string;
}

export interface PilotTransmission {
  readonly callsign: string;
  readonly pilotText: string;
}

export type SourceNoticeHandler = (
  level: "info" | "warn" | "error",
  text: string,
) => void;

/**
 * Unified backend exercise driver implemented by `KinematicExerciseSource`,
 * `AdsbReplayExerciseSource`, and `AdsbLiveExerciseSource` (Thesis Ch. 13, fn. 36).
 */
export interface ExerciseSource {
  readonly summary: ExerciseSummary;
  /** Optional async initialization (e.g., initial OpenSky live fetch during `sim:load`). */
  prefetch?(onNotice?: SourceNoticeHandler): Promise<void>;
  /** Optional hook invoked when simulation starts or resumes (e.g., start live polling). */
  start?(onNotice?: SourceNoticeHandler): void;
  /** Optional hook invoked when simulation pauses (e.g., pause live polling). */
  stop?(): void;
  /** Optional hook invoked on terminate or session disconnect to cancel timers/requests. */
  dispose?(): void;
  /** Advance simulation by `dtSec` simulated seconds; returns any triggered pilot check-ins. */
  step(dtSec: number): readonly PilotTransmission[];
  /** Return immutable snapshot of all currently active aircraft. */
  getAircraft(): readonly AircraftState[];
  /** Apply an ATC clearance command and return pilot readback / rejection. */
  applyClearance(cmd: ClearanceCommand): ClearanceResult;
  /** Reset the exercise to t = 0. */
  reset(): void;
}
