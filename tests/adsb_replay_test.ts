import { assertAlmostEquals, assertEquals, assertExists } from "@std/assert";
import {
  type AdsbReplayExerciseDefinition,
  AdsbReplayExerciseSource,
} from "../server/sim/adsb-replay.ts";
import { HISTORY_MAX_POINTS } from "../server/sim/kinematics.ts";

Deno.test("AdsbReplayExerciseSource: loads OpenSky sample, interpolates, loops, and rejects clearances", async () => {
  const raw = await Deno.readTextFile("exercises/adsb-eddf-sample.json");
  const def = JSON.parse(raw) as AdsbReplayExerciseDefinition;

  const src = new AdsbReplayExerciseSource(def);
  assertEquals(src.summary.id, "ADSB_EDDF_REPLAY");
  assertEquals(src.summary.kind, "adsb-replay");
  assertEquals(src.durationSec, 240);

  const initial = src.getAircraft();
  assertEquals(initial.length, 8);

  const dlh = initial.find((a) => a.callsign === "DLH401");
  assertExists(dlh);
  // 5486 m -> ~18000 ft -> FL180; 185 m/s -> ~360 kt; -6.1 m/s -> descending
  assertEquals(dlh.flightLevel, 180);
  assertAlmostEquals(dlh.groundSpeedKt, 360, 2);
  assertEquals(dlh.verticalTrend, "descending");
  assertEquals(dlh.history.length, HISTORY_MAX_POINTS);

  // Step 15 seconds (exact midpoint between snapshot 0 and snapshot 1 at +30s)
  for (let i = 0; i < 15; i++) {
    assertEquals(src.step(1).length, 0);
  }
  const midDlh = src.getAircraft().find((a) => a.callsign === "DLH401");
  assertExists(midDlh);
  assertAlmostEquals(midDlh.lat, (50.14 + 50.1229) / 2, 1e-4);
  assertAlmostEquals(midDlh.lon, (9.25 + 9.1771) / 2, 1e-4);
  assertEquals(midDlh.history.length, HISTORY_MAX_POINTS);

  // Clearances must be gracefully disabled in ADS-B replay mode
  const res = src.applyClearance({
    callsign: "DLH401",
    targetFlightLevel: 280,
  });
  assertEquals(res.accepted, false);
  assertEquals(res.pilotText, "ADS-B replay mode — clearances disabled");

  // Step past recording duration (240s) -> loops cleanly back to beginning
  for (let i = 0; i < 230; i++) {
    src.step(1);
  }
  const loopedDlh = src.getAircraft().find((a) => a.callsign === "DLH401");
  assertExists(loopedDlh);
  assertEquals(loopedDlh.lat > 50.13, true);
  assertEquals(loopedDlh.history.length, HISTORY_MAX_POINTS);
});
