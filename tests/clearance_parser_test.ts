import { assertEquals, assertExists } from "@std/assert";
import { parseAtcClearance } from "../shared/clearance-parser.ts";

const ACTIVE_CALLSIGNS = [
  "AFR324",
  "DLH15X",
  "BER8113",
  "LOT121",
  "SWR5593",
  "AUA6MY",
  "DEPOR",
  "DIEWA",
] as const;

Deno.test("Clearance parser: spoken ICAO altitude, heading, direct-to-fix, and speed clearances", () => {
  // Altitude (spoken airline + digits + "climb flight level")
  const fl = parseAtcClearance(
    "Air France three two four climb flight level two eight zero",
    ACTIVE_CALLSIGNS,
  );
  assertExists(fl);
  assertEquals(fl.callsign, "AFR324");
  assertEquals(fl.targetFlightLevel, 280);

  // "climb to flight level ..." must NOT treat "to" as digit 2
  const flWithTo = parseAtcClearance(
    "Air France three two four climb to flight level two eight zero",
    ACTIVE_CALLSIGNS,
  );
  assertExists(flWithTo);
  assertEquals(flWithTo.callsign, "AFR324");
  assertEquals(flWithTo.targetFlightLevel, 280);

  // Heading with NATO phonetic suffix & turn direction
  const hdg = parseAtcClearance(
    "Lufthansa one five x-ray turn left heading two one zero",
    ACTIVE_CALLSIGNS,
  );
  assertExists(hdg);
  assertEquals(hdg.callsign, "DLH15X");
  assertEquals(hdg.targetHeadingDeg, 210);
  assertEquals(hdg.turnDirection, "left");

  // Hyphenated leading-zero heading ("zero-three-zero" -> 30)
  const hdgZero = parseAtcClearance(
    "Air Berlin eight one one three turn right heading zero-three-zero",
    ACTIVE_CALLSIGNS,
  );
  assertExists(hdgZero);
  assertEquals(hdgZero.callsign, "BER8113");
  assertEquals(hdgZero.targetHeadingDeg, 30);
  assertEquals(hdgZero.turnDirection, "right");

  // Direct to spoken fix name -> ICAO fix ID
  const dct = parseAtcClearance(
    "Air Berlin eight one one three proceed direct Spessart",
    ACTIVE_CALLSIGNS,
  );
  assertExists(dct);
  assertEquals(dct.callsign, "BER8113");
  assertEquals(dct.directFix, "PSA");

  // Speed with spoken digits + "knots"
  const spd = parseAtcClearance(
    "LOT one two one reduce speed two five zero knots",
    ACTIVE_CALLSIGNS,
  );
  assertExists(spd);
  assertEquals(spd.callsign, "LOT121");
  assertEquals(spd.targetSpeedKt, 250);

  // Spoken GA phonetic callsign + leading zero flight level + niner
  const ga = parseAtcClearance(
    "Delta Echo Papa Oscar Romeo descend flight level zero niner zero",
    ACTIVE_CALLSIGNS,
  );
  assertExists(ga);
  assertEquals(ga.callsign, "DEPOR");
  assertEquals(ga.targetFlightLevel, 90);
  assertEquals(ga.altitudeAction, "descend");

  // "descent" spelling + glued airline callsign + hyphenated leading-zero FL
  const dlhDescent = parseAtcClearance(
    "Lufthansa15X-Ray descent flight level zero-eight-zero",
    ACTIVE_CALLSIGNS,
  );
  assertExists(dlhDescent);
  assertEquals(dlhDescent.callsign, "DLH15X");
  assertEquals(dlhDescent.targetFlightLevel, 80);
  assertEquals(dlhDescent.altitudeAction, "descend");

  // "stop climb" maps to maintain action
  const stopClimb = parseAtcClearance(
    "Lufthansa one five x-ray stop climb flight level zero eight zero",
    ACTIVE_CALLSIGNS,
  );
  assertExists(stopClimb);
  assertEquals(stopClimb.callsign, "DLH15X");
  assertEquals(stopClimb.targetFlightLevel, 80);
  assertEquals(stopClimb.altitudeAction, "maintain");

  // Spoken multi-letter phonetic suffix (Austrian 6MY) + spoken hundreds
  const aua = parseAtcClearance(
    "Austrian six mike yankee reduce speed two hundred forty knots",
    ACTIVE_CALLSIGNS,
  );
  assertExists(aua);
  assertEquals(aua.callsign, "AUA6MY");
  assertEquals(aua.targetSpeedKt, 240);
});

Deno.test("Clearance parser: compound spoken and compact text clearances", () => {
  const compoundSpoken = parseAtcClearance(
    "Air France three two four descend flight level one eight zero turn right heading zero nine zero",
    ACTIVE_CALLSIGNS,
  );
  assertExists(compoundSpoken);
  assertEquals(compoundSpoken.callsign, "AFR324");
  assertEquals(compoundSpoken.targetFlightLevel, 180);
  assertEquals(compoundSpoken.targetHeadingDeg, 90);
  assertEquals(compoundSpoken.turnDirection, "right");

  const compactFl = parseAtcClearance("AFR324 FL280", ACTIVE_CALLSIGNS);
  assertEquals(compactFl, { callsign: "AFR324", targetFlightLevel: 280 });

  const compactHdg = parseAtcClearance("DLH15X left HDG 210", ACTIVE_CALLSIGNS);
  assertEquals(compactHdg, {
    callsign: "DLH15X",
    targetHeadingDeg: 210,
    turnDirection: "left",
  });

  const compactDct = parseAtcClearance("BER8113 DCT KNG", ACTIVE_CALLSIGNS);
  assertEquals(compactDct, { callsign: "BER8113", directFix: "KNG" });

  const compactCompound = parseAtcClearance(
    "SWR5593 FL240 HDG 180 SPD 260",
    ACTIVE_CALLSIGNS,
  );
  assertEquals(compactCompound, {
    callsign: "SWR5593",
    targetFlightLevel: 240,
    targetHeadingDeg: 180,
    targetSpeedKt: 260,
  });

  // Radar identification (standalone & compound)
  assertEquals(
    parseAtcClearance("Lufthansa one five x-ray identified", ACTIVE_CALLSIGNS),
    { callsign: "DLH15X", identified: true },
  );
  assertEquals(
    parseAtcClearance("AFR324 radar contact", ACTIVE_CALLSIGNS),
    { callsign: "AFR324", identified: true },
  );
  assertEquals(
    parseAtcClearance(
      "Air France three two four identified climb flight level two eight zero",
      ACTIVE_CALLSIGNS,
    ),
    {
      callsign: "AFR324",
      identified: true,
      targetFlightLevel: 280,
      altitudeAction: "climb",
    },
  );

  // Radio / comm check
  assertEquals(
    parseAtcClearance(
      "Air France three two four radio check",
      ACTIVE_CALLSIGNS,
    ),
    { callsign: "AFR324", radioCheck: true },
  );
  assertEquals(
    parseAtcClearance("DLH15X com check", ACTIVE_CALLSIGNS),
    { callsign: "DLH15X", radioCheck: true },
  );
  assertEquals(
    parseAtcClearance(
      "Lufthansa one five x-ray how do you read",
      ACTIVE_CALLSIGNS,
    ),
    { callsign: "DLH15X", radioCheck: true },
  );
});

Deno.test("Clearance parser: handles unknown callsigns and rejects unparseable text", () => {
  // Unknown callsign with valid instruction still parses so backend replies "Station calling, say again"
  const unknownCs = parseAtcClearance("FOO999 FL280", ACTIVE_CALLSIGNS);
  assertEquals(unknownCs, { callsign: "FOO999", targetFlightLevel: 280 });

  // Unrecognized / empty / gibberish inputs return null
  assertEquals(parseAtcClearance("", ACTIVE_CALLSIGNS), null);
  assertEquals(parseAtcClearance("   ", ACTIVE_CALLSIGNS), null);
  assertEquals(parseAtcClearance("FOO999 magic", ACTIVE_CALLSIGNS), null);
  assertEquals(parseAtcClearance("AFR324", ACTIVE_CALLSIGNS), null);
  assertEquals(parseAtcClearance("hello radar", ACTIVE_CALLSIGNS), null);
});
