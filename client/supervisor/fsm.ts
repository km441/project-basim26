import type { SimState } from "../../shared/types.ts";

export interface SupervisorControlContext {
  readonly hasSelectedExercise: boolean;
  readonly hasStoredRecording: boolean;
}

export interface SupervisorControlStates {
  readonly exerciseSelectEnabled: boolean;
  readonly voiceSelectEnabled: boolean;
  readonly loadEnabled: boolean;
  readonly runEnabled: boolean;
  readonly runLabel: "Run" | "Resume";
  readonly speedEnabled: boolean;
  readonly pauseEnabled: boolean;
  readonly terminateEnabled: boolean;
  readonly connectEnabled: boolean;
  readonly connectLabel: "Connect" | "Disconnect";
  readonly fullscreenEnabled: boolean;
  readonly playbackEnabled: boolean;
  readonly commandInputEnabled: boolean;
}

export type SupervisorEvent =
  | { readonly type: "CONNECT_CLICK" }
  | { readonly type: "WS_WELCOME" }
  | { readonly type: "WS_ERROR" }
  | { readonly type: "WS_CLOSE" }
  | { readonly type: "DISCONNECT_CLICK" }
  | { readonly type: "SELECT_EXERCISE" }
  | { readonly type: "LOAD_CLICK" }
  | { readonly type: "SERVER_STATE"; readonly state: SimState }
  | { readonly type: "SERVER_LOAD_ERROR" };

/**
 * Pure lifecycle transition function matching docs/ARCHITECTURE.md Section 3.1.
 */
export function transitionSupervisorState(
  current: SimState,
  event: SupervisorEvent,
): SimState {
  switch (event.type) {
    case "CONNECT_CLICK":
      return current === "disconnected" ? "connecting" : current;

    case "WS_WELCOME":
      return current === "connecting" ? "connected" : current;

    case "WS_ERROR":
    case "WS_CLOSE":
    case "DISCONNECT_CLICK":
      return "disconnected";

    case "SELECT_EXERCISE":
      // Changing exercise from Ready or Terminated returns to Connected so Load enables
      if (current === "ready" || current === "terminated") {
        return "connected";
      }
      return current;

    case "LOAD_CLICK":
      if (
        current === "connected" ||
        current === "terminated" ||
        current === "ready"
      ) {
        return "loading";
      }
      return current;

    case "SERVER_LOAD_ERROR":
      return current === "loading" ? "connected" : current;

    case "SERVER_STATE":
      if (current === "disconnected") return "disconnected";
      return event.state;
  }
}

/**
 * Strictly derives every Supervisor control's enabled state and label from the FSM state
 * (docs/ARCHITECTURE.md Section 3.2; Thesis Fig. 38; Req. 1-9, 25, 34).
 */
export function deriveControlStates(
  state: SimState,
  ctx: SupervisorControlContext,
): SupervisorControlStates {
  const isConnectedOrTerminated = state === "connected" ||
    state === "terminated";
  const isReady = state === "ready";
  const isRunning = state === "running";
  const isPaused = state === "paused";
  const isActiveExercise = isReady || isRunning || isPaused;

  return {
    exerciseSelectEnabled: isConnectedOrTerminated || isReady,
    voiceSelectEnabled: isConnectedOrTerminated || isReady,
    loadEnabled: isConnectedOrTerminated && ctx.hasSelectedExercise,
    runEnabled: isReady || isPaused,
    runLabel: isPaused ? "Resume" : "Run",
    speedEnabled: isActiveExercise,
    pauseEnabled: isRunning,
    terminateEnabled: isActiveExercise,
    connectEnabled: true,
    connectLabel: state === "disconnected" ? "Connect" : "Disconnect",
    fullscreenEnabled: isActiveExercise,
    playbackEnabled: ctx.hasStoredRecording &&
      (isConnectedOrTerminated || isActiveExercise),
    commandInputEnabled: isRunning,
  };
}
