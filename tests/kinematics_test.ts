import { assertAlmostEquals, assertEquals, assertExists } from "@std/assert";
import {
  MinimalXmlAdapter,
  parseRadarMapXml,
} from "../client/map/xml-map-parser.ts";
import {
  HISTORY_MAX_POINTS,
  initialBearingDeg,
  type KinematicExerciseDefinition,
  KinematicExerciseSource,
} from "../server/sim/kinematics.ts";

function makeTestExercise(): KinematicExerciseDefinition {
  return {
    id: "TEST_KINEMATICS",
    name: "Unit Test Kinematics",
    description: "Deterministic physics test exercise",
    kind: "kinematic",
    mapId: "langen-training",
    defaultVoiceModel: "en-US",
    defaultLevelBand: { lowFL: 100, highFL: 350 },
    aircraft: [
      {
        callsign: "AFR324",
        spokenCallsign: "Air France three two four",
        type: "B733",
        destination: "EDDF",
        sector: "S1",
        lat: 50.0,
        lon: 8.5,
        headingDeg: 10,
        groundSpeedKt: 360,
        flightLevel: 240,
        targetFlightLevel: 240,
        checkinTimeSec: 2,
      },
    ],
  };
}

Deno.test("KinematicExerciseSource: shortest, left, and right heading turns at 3 deg/s", () => {
  const src = new KinematicExerciseSource(makeTestExercise());

  // Initial contact required before control clearances on entering aircraft
  const premature = src.applyClearance({
    callsign: "AFR324",
    targetHeadingDeg: 350,
  });
  assertEquals(premature.accepted, false);
  assertEquals(
    premature.pilotText,
    "Air France three two four, confirm identified?",
  );

  // Establish initial contact first
  const ident = src.applyClearance({ callsign: "AFR324", identified: true });
  assertEquals(ident.accepted, true);
  assertEquals(ident.pilotText, "Roger, Air France three two four");

  // Shortest turn from 010 to 350 goes counter-clockwise (-20 deg -> ~7 sec at 3 deg/s)
  const r1 = src.applyClearance({
    callsign: "AFR324",
    targetHeadingDeg: 350,
    turnDirection: "shortest",
  });
  assertEquals(r1.accepted, true);
  src.step(1);
  assertAlmostEquals(src.getAircraft()[0].headingDeg, 7, 0.1);
  for (let i = 0; i < 6; i++) src.step(1);
  assertAlmostEquals(src.getAircraft()[0].headingDeg, 350, 0.1);

  // Explicit RIGHT turn from 350 to 330 must turn clockwise (increasing heading through 000)
  const r2 = src.applyClearance({
    callsign: "AFR324",
    targetHeadingDeg: 330,
    turnDirection: "right",
  });
  assertEquals(r2.accepted, true);
  src.step(5); // +15 deg -> 005
  assertAlmostEquals(src.getAircraft()[0].headingDeg, 5, 0.1);

  // Explicit LEFT turn from 005 to 020 must turn counter-clockwise (decreasing through 360)
  const r3 = src.applyClearance({
    callsign: "AFR324",
    targetHeadingDeg: 20,
    turnDirection: "left",
  });
  assertEquals(r3.accepted, true);
  src.step(5); // -15 deg -> 350
  assertAlmostEquals(src.getAircraft()[0].headingDeg, 350, 0.1);
});

Deno.test("KinematicExerciseSource: altitude ROC/ROD convergence, speed, and check-ins", () => {
  const src = new KinematicExerciseSource(makeTestExercise());

  // Step 2 seconds -> triggers initial check-in
  const tx1 = src.step(1);
  assertEquals(tx1.length, 0);
  const tx2 = src.step(1);
  assertEquals(tx2.length, 1);
  assertEquals(tx2[0].callsign, "AFR324");

  // Complete initial contact, then climb 240 -> 245 (500 ft at 1500 fpm = 25 ft/s -> 20 seconds)
  assertEquals(
    src.applyClearance({ callsign: "AFR324", identified: true }).accepted,
    true,
  );
  const climb = src.applyClearance({
    callsign: "AFR324",
    targetFlightLevel: 245,
    targetSpeedKt: 300,
  });
  assertEquals(climb.accepted, true);
  assertEquals(src.getAircraft()[0].verticalTrend, "climbing");

  // Step 20 seconds -> reaches FL245 and levels off; speed converges 360 -> 300 in 20s
  for (let i = 0; i < 20; i++) {
    assertEquals(src.step(1).length, 0); // Check-in does not repeat
  }
  const ac = src.getAircraft()[0];
  assertEquals(ac.flightLevel, 245);
  assertEquals(ac.verticalTrend, "level");
  assertEquals(ac.verticalRateFpm, 0);
  assertEquals(ac.groundSpeedKt, 300);

  // Descend 245 -> 240 (500 ft at 1200 fpm = 20 ft/s -> 25 seconds)
  src.applyClearance({ callsign: "AFR324", targetFlightLevel: 240 });
  assertEquals(src.getAircraft()[0].verticalTrend, "descending");
  for (let i = 0; i < 25; i++) src.step(1);
  assertEquals(src.getAircraft()[0].flightLevel, 240);
  assertEquals(src.getAircraft()[0].verticalTrend, "level");

  // Explicit altitudeAction direction contradiction must be rejected (never silently flipped)
  const badDescendAbove = src.applyClearance({
    callsign: "AFR324",
    targetFlightLevel: 280,
    altitudeAction: "descend",
  });
  assertEquals(badDescendAbove.accepted, false);
  assertEquals(
    badDescendAbove.pilotText,
    "Negative, we are at flight level two four zero, confirm climb flight level two eight zero, Air France three two four?",
  );
  assertEquals(src.getAircraft()[0].verticalTrend, "level");

  const badClimbBelow = src.applyClearance({
    callsign: "AFR324",
    targetFlightLevel: 180,
    altitudeAction: "climb",
  });
  assertEquals(badClimbBelow.accepted, false);
  assertEquals(
    badClimbBelow.pilotText,
    "Negative, we are at flight level two four zero, confirm descend flight level one eight zero, Air France three two four?",
  );

  // Valid descend while currently climbing reverses vertical trend cleanly
  assertEquals(
    src.applyClearance({
      callsign: "AFR324",
      targetFlightLevel: 280,
      altitudeAction: "climb",
    }).accepted,
    true,
  );
  assertEquals(src.getAircraft()[0].verticalTrend, "climbing");
  const reverseDescend = src.applyClearance({
    callsign: "AFR324",
    targetFlightLevel: 80,
    altitudeAction: "descend",
  });
  assertEquals(reverseDescend.accepted, true);
  assertEquals(src.getAircraft()[0].verticalTrend, "descending");
  assertEquals(
    reverseDescend.pilotText,
    "Descending flight level zero eight zero, Air France three two four",
  );
});

Deno.test("KinematicExerciseSource: direct-to-fix bearing capture and 4-dot history buffer", async () => {
  const xml = await Deno.readTextFile("maps/langen-training.xml");
  const { map } = parseRadarMapXml(xml, new MinimalXmlAdapter());
  const psa = map.fixesById["PSA"];
  assertExists(psa);

  const src = new KinematicExerciseSource(makeTestExercise(), map.fixesById);
  const initialHistory0 = src.getAircraft()[0].history[0];
  assertEquals(src.getAircraft()[0].history.length, HISTORY_MAX_POINTS);

  // Premature clearance attached to initial identification must be ignored (VC-11)
  const identWithExtra = src.applyClearance({
    callsign: "AFR324",
    identified: true,
    directFix: "PSA",
  });
  assertEquals(identWithExtra.accepted, true);
  assertEquals(identWithExtra.commandSummary, "IDENT");
  assertEquals(identWithExtra.pilotText, "Roger, Air France three two four");
  assertEquals(src.getAircraft()[0].directFix, null);

  // Now identified -> Direct to PSA (Spessart) succeeds
  const res = src.applyClearance({ callsign: "AFR324", directFix: "PSA" });
  assertEquals(res.accepted, true);
  assertEquals(src.getAircraft()[0].directFix, "PSA");

  const expectedBearing = initialBearingDeg(
    50.0,
    8.5,
    psa.geo.lat,
    psa.geo.lon,
  );
  assertAlmostEquals(
    src.getAircraft()[0].targetHeadingDeg,
    expectedBearing,
    0.2,
  );

  // Step 4 seconds -> history ring buffer shifts while staying capped at 4
  for (let i = 0; i < 4; i++) src.step(1);
  const acAfter4 = src.getAircraft()[0];
  assertEquals(acAfter4.history.length, HISTORY_MAX_POINTS);
  assertEquals(
    acAfter4.history[0].lat !== initialHistory0.lat ||
      acAfter4.history[0].lon !== initialHistory0.lon,
    true,
  );

  // Reject unknown fix & unknown callsign
  const badFix = src.applyClearance({ callsign: "AFR324", directFix: "NOFIX" });
  assertEquals(badFix.accepted, false);
  const badCs = src.applyClearance({
    callsign: "ZZZ999",
    targetFlightLevel: 200,
  });
  assertEquals(badCs.accepted, false);

  // Radar identification: standalone & compound
  const identOnly = src.applyClearance({
    callsign: "AFR324",
    identified: true,
  });
  assertEquals(identOnly.accepted, true);
  assertEquals(identOnly.commandSummary, "IDENT");
  assertEquals(identOnly.pilotText, "Roger, Air France three two four");

  const identCompound = src.applyClearance({
    callsign: "AFR324",
    identified: true,
    targetFlightLevel: 280,
  });
  assertEquals(identCompound.accepted, true);
  assertEquals(identCompound.commandSummary, "IDENT, FL280");
  assertEquals(
    identCompound.pilotText,
    "Climbing flight level two eight zero, Air France three two four",
  );

  // Radio / comm check
  const radioCheck = src.applyClearance({
    callsign: "AFR324",
    radioCheck: true,
  });
  assertEquals(radioCheck.accepted, true);
  assertEquals(radioCheck.commandSummary, "RADIO CHECK");
  assertEquals(
    radioCheck.pilotText,
    "Readability five, Air France three two four",
  );
});
