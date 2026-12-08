import { assertEquals, assertExists } from "@std/assert";
import {
  formatAircraftLabelLines,
  formatSimClock,
} from "../client/radar/dynamic-radar-renderer.ts";
import { HitRegistry } from "../client/radar/hit-registry.ts";
import {
  deriveControlStates,
  transitionSupervisorState,
} from "../client/supervisor/fsm.ts";
import type { AircraftState, SimState } from "../shared/types.ts";

Deno.test("Supervisor FSM: executes full lifecycle transitions accurately", () => {
  let state: SimState = "disconnected";

  state = transitionSupervisorState(state, { type: "CONNECT_CLICK" });
  assertEquals(state, "connecting");

  state = transitionSupervisorState(state, { type: "WS_WELCOME" });
  assertEquals(state, "connected");

  state = transitionSupervisorState(state, { type: "LOAD_CLICK" });
  assertEquals(state, "loading");

  state = transitionSupervisorState(state, {
    type: "SERVER_STATE",
    state: "ready",
  });
  assertEquals(state, "ready");

  // Changing exercise from Ready returns to Connected so Load activates
  const afterChange = transitionSupervisorState(state, {
    type: "SELECT_EXERCISE",
  });
  assertEquals(afterChange, "connected");

  // Running -> Paused -> Running -> Terminated -> Loading
  state = transitionSupervisorState(state, {
    type: "SERVER_STATE",
    state: "running",
  });
  assertEquals(state, "running");

  state = transitionSupervisorState(state, {
    type: "SERVER_STATE",
    state: "paused",
  });
  assertEquals(state, "paused");

  state = transitionSupervisorState(state, {
    type: "SERVER_STATE",
    state: "running",
  });
  assertEquals(state, "running");

  state = transitionSupervisorState(state, {
    type: "SERVER_STATE",
    state: "terminated",
  });
  assertEquals(state, "terminated");

  state = transitionSupervisorState(state, { type: "LOAD_CLICK" });
  assertEquals(state, "loading");

  // Server load error returns Loading -> Connected
  state = transitionSupervisorState(state, { type: "SERVER_LOAD_ERROR" });
  assertEquals(state, "connected");

  // Disconnect from any state returns Disconnected
  state = transitionSupervisorState(state, { type: "DISCONNECT_CLICK" });
  assertEquals(state, "disconnected");

  // Late server states while disconnected are ignored
  assertEquals(
    transitionSupervisorState("disconnected", {
      type: "SERVER_STATE",
      state: "running",
    }),
    "disconnected",
  );
});

Deno.test("Supervisor FSM: button-enable matrix matches docs/ARCHITECTURE.md Section 3.2", () => {
  const fullCtx = { hasSelectedExercise: true, hasStoredRecording: true };

  // Disconnected
  const disc = deriveControlStates("disconnected", fullCtx);
  assertEquals(disc.connectEnabled, true);
  assertEquals(disc.connectLabel, "Connect");
  assertEquals(disc.exerciseSelectEnabled, false);
  assertEquals(disc.voiceSelectEnabled, false);
  assertEquals(disc.loadEnabled, false);
  assertEquals(disc.runEnabled, false);
  assertEquals(disc.speedEnabled, false);
  assertEquals(disc.pauseEnabled, false);
  assertEquals(disc.terminateEnabled, false);
  assertEquals(disc.fullscreenEnabled, false);
  assertEquals(disc.playbackEnabled, false);
  assertEquals(disc.commandInputEnabled, false);

  // Connected & Terminated
  for (const st of ["connected", "terminated"] as const) {
    const c = deriveControlStates(st, fullCtx);
    assertEquals(c.connectLabel, "Disconnect");
    assertEquals(c.exerciseSelectEnabled, true);
    assertEquals(c.voiceSelectEnabled, true);
    assertEquals(c.loadEnabled, true);
    assertEquals(c.runEnabled, false);
    assertEquals(c.speedEnabled, false);
    assertEquals(c.pauseEnabled, false);
    assertEquals(c.terminateEnabled, false);
    assertEquals(c.fullscreenEnabled, false);
    assertEquals(c.playbackEnabled, true);
    assertEquals(c.commandInputEnabled, false);

    // Load disabled if no exercise selected
    const noEx = deriveControlStates(st, {
      hasSelectedExercise: false,
      hasStoredRecording: false,
    });
    assertEquals(noEx.loadEnabled, false);
    assertEquals(noEx.playbackEnabled, false);
  }

  // Loading: all exercise controls locked
  const load = deriveControlStates("loading", fullCtx);
  assertEquals(load.connectLabel, "Disconnect");
  assertEquals(load.exerciseSelectEnabled, false);
  assertEquals(load.loadEnabled, false);
  assertEquals(load.runEnabled, false);
  assertEquals(load.pauseEnabled, false);
  assertEquals(load.terminateEnabled, false);
  assertEquals(load.playbackEnabled, false);

  // Ready
  const ready = deriveControlStates("ready", fullCtx);
  assertEquals(ready.exerciseSelectEnabled, true);
  assertEquals(ready.loadEnabled, false);
  assertEquals(ready.runEnabled, true);
  assertEquals(ready.runLabel, "Run");
  assertEquals(ready.speedEnabled, true);
  assertEquals(ready.pauseEnabled, false);
  assertEquals(ready.terminateEnabled, true);
  assertEquals(ready.fullscreenEnabled, true);
  assertEquals(ready.commandInputEnabled, false);

  // Running
  const run = deriveControlStates("running", fullCtx);
  assertEquals(run.exerciseSelectEnabled, false);
  assertEquals(run.loadEnabled, false);
  assertEquals(run.runEnabled, false);
  assertEquals(run.speedEnabled, true);
  assertEquals(run.pauseEnabled, true);
  assertEquals(run.terminateEnabled, true);
  assertEquals(run.fullscreenEnabled, true);
  assertEquals(run.commandInputEnabled, true);

  // Paused
  const pause = deriveControlStates("paused", fullCtx);
  assertEquals(pause.runEnabled, true);
  assertEquals(pause.runLabel, "Resume");
  assertEquals(pause.speedEnabled, true);
  assertEquals(pause.pauseEnabled, false);
  assertEquals(pause.terminateEnabled, true);
  assertEquals(pause.fullscreenEnabled, true);
  assertEquals(pause.commandInputEnabled, false);
});

Deno.test("HitRegistry: top-most overlapping label wins and bringToFront updates render order", () => {
  const reg = new HitRegistry();
  reg.register({
    callsign: "AFR324",
    labelRect: { x: 100, y: 100, width: 70, height: 42 },
    headRect: { x: 70, y: 130, width: 10, height: 10 },
  });
  reg.register({
    callsign: "DLH15X",
    labelRect: { x: 120, y: 110, width: 70, height: 42 },
    headRect: { x: 200, y: 140, width: 10, height: 10 },
  });

  // Overlapping point (130, 120) must hit top-most registered target DLH15X
  const hitOverlap = reg.hitTest(130, 120);
  assertExists(hitOverlap);
  assertEquals(hitOverlap.callsign, "DLH15X");
  assertEquals(hitOverlap.part, "label");

  // Non-overlapping head point hits AFR324 head
  const hitHead = reg.hitTest(75, 135);
  assertExists(hitHead);
  assertEquals(hitHead.callsign, "AFR324");
  assertEquals(hitHead.part, "head");

  // Miss returns null
  assertEquals(reg.hitTest(10, 10), null);

  // bringToFront promotes AFR324 to end of render list (drawn last = top-most)
  reg.bringToFront("AFR324");
  const sorted = reg.sortForRender([
    { callsign: "AFR324" },
    { callsign: "DLH15X" },
  ]);
  assertEquals(sorted.map((x) => x.callsign), ["DLH15X", "AFR324"]);
});

Deno.test("DynamicRadarRenderer formatters: clock and 3-line Thesis Figs. 32/39 label", () => {
  assertEquals(formatSimClock(0), "00:00:00");
  assertEquals(formatSimClock(65), "00:01:05");
  assertEquals(formatSimClock(3661), "01:01:01");

  const climbingAc: AircraftState = {
    callsign: "AFR324",
    spokenCallsign: "Air France three two four",
    type: "B733",
    destination: "EDDF",
    sector: "S1",
    lat: 50.1,
    lon: 8.8,
    headingDeg: 245,
    targetHeadingDeg: 245,
    groundSpeedKt: 420,
    targetSpeedKt: 420,
    flightLevel: 245,
    targetFlightLevel: 280,
    verticalRateFpm: 1500,
    verticalTrend: "climbing",
    directFix: null,
    history: [],
  };
  assertEquals(formatAircraftLabelLines(climbingAc), [
    "AFR324 42",
    "245↑ 15",
    "B733 EDDF",
  ]);

  const levelAc: AircraftState = {
    ...climbingAc,
    callsign: "BER8113",
    type: "B738",
    destination: "EDLP",
    groundSpeedKt: 460,
    flightLevel: 350,
    verticalRateFpm: 0,
    verticalTrend: "level",
  };
  assertEquals(formatAircraftLabelLines(levelAc), [
    "BER8113 46",
    "350",
    "B738 EDLP",
  ]);
});
