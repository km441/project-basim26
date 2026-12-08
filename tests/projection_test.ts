import { assertAlmostEquals, assertEquals, assertThrows } from "@std/assert";
import {
  StereographicProjection,
  WGS84_SEMI_MAJOR_AXIS_M,
} from "../shared/projection/stereographic.ts";

/**
 * Complete Snyder (1987, p. 158) equatorial spherical stereographic table
 * reproduced as Fig. 7 (p. 21) in the Master's Thesis:
 * R = 1, k0 = 1, phi1 = 0 deg, lambda0 = 0 deg.
 */
const SNYDER_FIG7_LONS = [0, 10, 20, 30, 40] as const;

const SNYDER_FIG7_ROWS: readonly {
  readonly lat: number;
  readonly expected: readonly (readonly [number, number])[];
}[] = [
  {
    lat: 90,
    expected: [
      [0.0, 2.0],
      [0.0, 2.0],
      [0.0, 2.0],
      [0.0, 2.0],
      [0.0, 2.0],
    ],
  },
  {
    lat: 80,
    expected: [
      [0.0, 1.6782],
      [0.0515, 1.68198],
      [0.10212, 1.69331],
      [0.15095, 1.71214],
      [0.19703, 1.73837],
    ],
  },
  {
    lat: 70,
    expected: [
      [0.0, 1.40042],
      [0.08885, 1.40586],
      [0.17705, 1.42227],
      [0.26386, 1.44992],
      [0.34841, 1.48921],
    ],
  },
  {
    lat: 60,
    expected: [
      [0.0, 1.1547],
      [0.11635, 1.16058],
      [0.23269, 1.17839],
      [0.34892, 1.20868],
      [0.46477, 1.25237],
    ],
  },
  {
    lat: 50,
    expected: [
      [0.0, 0.93262],
      [0.1367, 0.93819],
      [0.27412, 0.95515],
      [0.41292, 0.98421],
      [0.55371, 1.02659],
    ],
  },
  {
    lat: 40,
    expected: [
      [0.0, 0.72794],
      [0.15164, 0.73277],
      [0.30468, 0.74749],
      [0.46053, 0.77285],
      [0.62062, 0.81016],
    ],
  },
  {
    lat: 30,
    expected: [
      [0.0, 0.5359],
      [0.16233, 0.5397],
      [0.32661, 0.55133],
      [0.49487, 0.57143],
      [0.66931, 0.60117],
    ],
  },
  {
    lat: 20,
    expected: [
      [0.0, 0.35265],
      [0.1695, 0.35527],
      [0.34136, 0.36327],
      [0.51808, 0.37713],
      [0.70241, 0.39773],
    ],
  },
  {
    lat: 10,
    expected: [
      [0.0, 0.17498],
      [0.17363, 0.17631],
      [0.34987, 0.18037],
      [0.5315, 0.18744],
      [0.72164, 0.19796],
    ],
  },
  {
    lat: 0,
    expected: [
      [0.0, 0.0],
      [0.17498, 0.0],
      [0.35265, 0.0],
      [0.5359, 0.0],
      [0.72794, 0.0],
    ],
  },
];

Deno.test("StereographicProjection: matches full Snyder Fig. 7 table (all 50 entries)", () => {
  const proj = new StereographicProjection({
    centerLatDeg: 0,
    centerLonDeg: 0,
    radius: 1,
    scaleFactor: 1,
  });

  for (const row of SNYDER_FIG7_ROWS) {
    for (let c = 0; c < SNYDER_FIG7_LONS.length; c++) {
      const lon = SNYDER_FIG7_LONS[c];
      const [expX, expY] = row.expected[c];
      const xy = proj.toCartesian(row.lat, lon);
      assertAlmostEquals(
        xy.x,
        expX,
        1e-5,
        `x mismatch at lat=${row.lat}, lon=${lon}`,
      );
      assertAlmostEquals(
        xy.y,
        expY,
        1e-5,
        `y mismatch at lat=${row.lat}, lon=${lon}`,
      );
    }
  }
});

Deno.test("StereographicProjection: inverse round-trip on Frankfurt/Langen oblique aspect", () => {
  const proj = new StereographicProjection({
    centerLatDeg: 50.033333,
    centerLonDeg: 8.570556,
  });
  assertEquals(proj.radius, WGS84_SEMI_MAJOR_AXIS_M);

  const origin = proj.toCartesian(50.033333, 8.570556);
  assertAlmostEquals(origin.x, 0, 1e-6);
  assertAlmostEquals(origin.y, 0, 1e-6);
  assertAlmostEquals(proj.toGeo(0, 0).lat, 50.033333, 1e-9);
  assertAlmostEquals(proj.toGeo(0, 0).lon, 8.570556, 1e-9);

  const samples: readonly (readonly [number, number])[] = [
    [49.920833, 9.348333], // PSA (Spessart)
    [49.775, 8.986667], // KNG (Koenig)
    [50.916667, 7.25], // NW corner
    [48.186944, 12.338889], // Fig. 6 reference
    [52.52, 13.405], // Berlin
    [47.3769, 8.5417], // Zurich
    [51.47, -0.4543], // London Heathrow
    [-33.8688, 151.2093], // Sydney (far hemisphere)
  ];

  for (const [lat, lon] of samples) {
    const xy = proj.toCartesian(lat, lon);
    const back = proj.toGeo(xy.x, xy.y);
    assertAlmostEquals(
      back.lat,
      lat,
      1e-6,
      `lat round-trip failed for (${lat}, ${lon})`,
    );
    assertAlmostEquals(
      back.lon,
      lon,
      1e-6,
      `lon round-trip failed for (${lat}, ${lon})`,
    );
  }
});

Deno.test("StereographicProjection: polar aspect and edge cases", () => {
  const northPolar = new StereographicProjection({
    centerLatDeg: 90,
    centerLonDeg: 0,
    radius: 1,
  });
  const p = northPolar.toCartesian(60, 45);
  const backN = northPolar.toGeo(p.x, p.y);
  assertAlmostEquals(backN.lat, 60, 1e-6);
  assertAlmostEquals(backN.lon, 45, 1e-6);

  const southPolar = new StereographicProjection({
    centerLatDeg: -90,
    centerLonDeg: 10,
    radius: 1,
  });
  const q = southPolar.toCartesian(-70, -120);
  const backS = southPolar.toGeo(q.x, q.y);
  assertAlmostEquals(backS.lat, -70, 1e-6);
  assertAlmostEquals(backS.lon, -120, 1e-6);

  // Antipodal singularity
  const eq = new StereographicProjection({
    centerLatDeg: 0,
    centerLonDeg: 0,
    radius: 1,
  });
  assertThrows(() => eq.toCartesian(0, 180), RangeError);

  // Invalid constructor options
  assertThrows(
    () => new StereographicProjection({ centerLatDeg: 95, centerLonDeg: 0 }),
    RangeError,
  );
  assertThrows(
    () =>
      new StereographicProjection({
        centerLatDeg: 0,
        centerLonDeg: 0,
        radius: 0,
      }),
    RangeError,
  );
});
