import { assertAlmostEquals, assertEquals, assertExists } from "@std/assert";
import {
  type AdsbLiveExerciseDefinition,
  AdsbLiveExerciseSource,
  buildOpenSkyStatesUrl,
  type OpenSkyApiResponse,
} from "../server/sim/adsb-live.ts";
import { HISTORY_MAX_POINTS } from "../server/sim/kinematics.ts";

function makeLiveDef(): AdsbLiveExerciseDefinition {
  return {
    id: "ADSB_EDDF_LIVE",
    name: "ADS-B Live — Frankfurt (EDDF)",
    description: "Test live feed",
    kind: "adsb-live",
    mapId: "langen-training",
    defaultVoiceModel: "en-US",
    defaultLevelBand: { lowFL: 50, highFL: 450 },
    bounds: {
      lamin: 48.9,
      lomin: 6.8,
      lamax: 51.2,
      lomax: 10.6,
    },
    pollIntervalSec: 10,
  };
}

function makeMockOpenSkyPayload(
  states: OpenSkyApiResponse["states"],
): Response {
  return new Response(
    JSON.stringify({ time: 1733569200, states }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

Deno.test("AdsbLiveExerciseSource: builds OpenSky bounding-box URL, filters airborne tracks, and dead-reckons", async () => {
  const def = makeLiveDef();
  const url = buildOpenSkyStatesUrl(def.bounds);
  assertEquals(
    url,
    "https://opensky-network.org/api/states/all?lamin=48.9&lomin=6.8&lamax=51.2&lomax=10.6",
  );

  let requestedUrl = "";
  let callCount = 0;

  const src = new AdsbLiveExerciseSource(def, {
    fetchFn: (input) => {
      requestedUrl = String(input);
      callCount++;
      if (callCount === 1) {
        return Promise.resolve(
          makeMockOpenSkyPayload([
            // Airborne Lufthansa flight heading North at 200 m/s (~389 kt), climbing at 5 m/s
            [
              "3c6441",
              "DLH401  ",
              "Germany",
              1733569199,
              1733569200,
              8.6,
              50.0,
              6096,
              false,
              200,
              0,
              5.0,
              null,
              6200,
              "2214",
              false,
              0,
            ],
            // On-ground aircraft -> must be filtered out
            [
              "3c0000",
              "DLH000  ",
              "Germany",
              1733569199,
              1733569200,
              8.57,
              50.03,
              110,
              true,
              5,
              90,
              0,
              null,
              110,
              "1000",
              false,
              0,
            ],
            // Missing position -> must be filtered out
            [
              "400000",
              "BAW123  ",
              "United Kingdom",
              null,
              1733569200,
              null,
              null,
              8000,
              false,
              210,
              180,
              0,
              null,
              8000,
              null,
              false,
              0,
            ],
          ]),
        );
      }
      // Second & third polls: aircraft left sector -> pruned after 2 missed polls
      return Promise.resolve(makeMockOpenSkyPayload([]));
    },
  });

  const notices: { level: string; text: string }[] = [];
  await src.prefetch((level, text) => notices.push({ level, text }));

  assertEquals(requestedUrl, url);
  assertEquals(notices.length, 1);
  assertEquals(notices[0].level, "info");

  const initial = src.getAircraft();
  assertEquals(initial.length, 1);
  const dlh = initial[0];
  assertEquals(dlh.callsign, "DLH401");
  assertEquals(dlh.type, "LIVE");
  assertEquals(dlh.destination, "SQ2214");
  assertEquals(dlh.flightLevel, 200);
  assertAlmostEquals(dlh.groundSpeedKt, 389, 2);
  assertEquals(dlh.verticalTrend, "climbing");
  assertEquals(dlh.history.length, HISTORY_MAX_POINTS);

  // Step 4 seconds -> dead-reckons north & records new history point
  for (let i = 0; i < 4; i++) {
    assertEquals(src.step(1).length, 0);
  }
  const moved = src.getAircraft()[0];
  assertEquals(moved.lat > dlh.lat, true);
  assertEquals(moved.history.length, HISTORY_MAX_POINTS);

  // Clearances disabled gracefully
  const clr = src.applyClearance({
    callsign: "DLH401",
    targetFlightLevel: 280,
  });
  assertEquals(clr.accepted, false);
  assertEquals(
    clr.pilotText,
    "ADS-B live monitoring mode — clearances disabled",
  );

  // 2 consecutive empty polls prune the disappeared aircraft
  await src.pollNow();
  assertEquals(src.getAircraft().length, 1);
  await src.pollNow();
  assertEquals(src.getAircraft().length, 0);

  src.dispose();
});

Deno.test("AdsbLiveExerciseSource: handles HTTP 429 rate limits and network errors gracefully", async () => {
  const notices: { level: string; text: string }[] = [];

  const rateLimitedSrc = new AdsbLiveExerciseSource(makeLiveDef(), {
    fetchFn: () =>
      Promise.resolve(new Response("Too Many Requests", { status: 429 })),
  });
  await rateLimitedSrc.prefetch((level, text) => notices.push({ level, text }));
  assertEquals(rateLimitedSrc.getAircraft().length, 0);
  assertExists(
    notices.find((n) => n.level === "warn" && n.text.includes("429")),
  );
  rateLimitedSrc.dispose();

  const offlineNotices: { level: string; text: string }[] = [];
  const offlineSrc = new AdsbLiveExerciseSource(makeLiveDef(), {
    fetchFn: () => Promise.reject(new TypeError("dns error")),
  });
  await offlineSrc.prefetch((level, text) =>
    offlineNotices.push({ level, text })
  );
  assertEquals(offlineSrc.getAircraft().length, 0);
  assertExists(
    offlineNotices.find((n) =>
      n.level === "warn" && n.text.includes("unreachable")
    ),
  );
  offlineSrc.dispose();
});
