import { assertAlmostEquals, assertEquals, assertThrows } from "@std/assert";
import {
  CoordinateParseError,
  parseDmsLat,
  parseDmsLon,
  parseDmsPair,
  parseDmsSingle,
} from "../shared/projection/dms.ts";

Deno.test("DMS parser: matches Thesis Fig. 6 reference vector", () => {
  const geo = parseDmsPair("N48 11 13.00 E012 20 20.00");
  assertAlmostEquals(geo.lat, 48.186944, 1e-5);
  assertAlmostEquals(geo.lon, 12.338889, 1e-5);
});

Deno.test("DMS parser: handles S/W hemispheres and decimal seconds", () => {
  const geo = parseDmsPair("S33 52 08.00 W151 12 33.50");
  assertAlmostEquals(geo.lat, -(33 + 52 / 60 + 8 / 3600), 1e-9);
  assertAlmostEquals(geo.lon, -(151 + 12 / 60 + 33.5 / 3600), 1e-9);
});

Deno.test("DMS parser: handles whitespace, lowercase, and single components", () => {
  const geo = parseDmsPair("  n50 02 00.00   e008 34 14.00  ");
  assertAlmostEquals(geo.lat, 50 + 2 / 60, 1e-9);
  assertAlmostEquals(geo.lon, 8 + 34 / 60 + 14 / 3600, 1e-9);

  assertEquals(parseDmsSingle("N45 30 00"), { value: 45.5, axis: "lat" });
  assertEquals(parseDmsSingle("W000 30 00"), { value: -0.5, axis: "lon" });
  assertEquals(parseDmsLat("S90 00 00.00"), -90);
  assertEquals(parseDmsLat("N90 00 00.00"), 90);
  assertEquals(parseDmsLon("E180 00 00.00"), 180);
  assertEquals(parseDmsLon("W180 00 00.00"), -180);
  assertEquals(parseDmsPair("N00 00 00.00 E000 00 00.00"), { lat: 0, lon: 0 });
});

Deno.test("DMS parser: rejects malformed or out-of-range coordinates", () => {
  const invalidPairs = [
    "",
    "   ",
    "N48 11 13.00",
    "E012 20 20.00 N48 11 13.00",
    "N48 11 13.00 N12 20 20.00",
    "X48 11 13.00 E012 20 20.00",
    "N91 00 00.00 E012 00 00.00",
    "N90 00 00.01 E012 00 00.00",
    "N48 60 00.00 E012 00 00.00",
    "N48 11 60.00 E012 00 00.00",
    "N48 11 13.00 E180 00 01.00",
    "N48 11 13.00 W181 00 00.00",
    "48.186944 12.338889",
  ];

  for (const input of invalidPairs) {
    assertThrows(
      () => parseDmsPair(input),
      CoordinateParseError,
      undefined,
      `Expected CoordinateParseError for "${input}"`,
    );
  }

  assertThrows(() => parseDmsLat("E012 20 20.00"), CoordinateParseError);
  assertThrows(() => parseDmsLon("N48 11 13.00"), CoordinateParseError);
});
