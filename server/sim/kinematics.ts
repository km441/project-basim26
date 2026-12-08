import {
  NAUTICAL_MILE_METERS,
  WGS84_SEMI_MAJOR_AXIS_M,
} from "../../shared/projection/stereographic.ts";
import type {
  AircraftState,
  ExerciseSummary,
  LatLonDeg,
  MapFixElement,
  VerticalTrend,
} from "../../shared/types.ts";
import type {
  ClearanceCommand,
  ClearanceResult,
  ExerciseSource,
  PilotTransmission,
  TurnDirection,
} from "./exercise-source.ts";

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export const TURN_RATE_DEG_PER_SEC = 3;
export const CLIMB_RATE_FPM = 1500;
export const DESCENT_RATE_FPM = 1200;
export const SPEED_ACCEL_KT_PER_SEC = 3;
export const HISTORY_SWEEP_INTERVAL_SEC = 4;
export const HISTORY_MAX_POINTS = 4;
export const WAYPOINT_CAPTURE_RADIUS_M = 2 * NAUTICAL_MILE_METERS;

export interface KinematicAircraftDefinition {
  readonly callsign: string;
  readonly spokenCallsign: string;
  readonly type: string;
  readonly destination: string;
  readonly sector: string;
  readonly lat: number;
  readonly lon: number;
  readonly headingDeg: number;
  readonly groundSpeedKt: number;
  readonly flightLevel: number;
  readonly targetFlightLevel?: number;
  readonly targetSpeedKt?: number;
  readonly route?: readonly string[];
  readonly checkinTimeSec?: number;
}

export interface KinematicExerciseDefinition extends ExerciseSummary {
  readonly kind: "kinematic";
  readonly aircraft: readonly KinematicAircraftDefinition[];
}

interface MutableAircraft {
  readonly callsign: string;
  readonly spokenCallsign: string;
  readonly type: string;
  readonly destination: string;
  readonly sector: string;
  lat: number;
  lon: number;
  headingDeg: number;
  targetHeadingDeg: number;
  turnDirection: TurnDirection;
  groundSpeedKt: number;
  targetSpeedKt: number;
  altitudeFt: number;
  targetAltitudeFt: number;
  verticalRateFpm: number;
  verticalTrend: VerticalTrend;
  directFix: string | null;
  route: string[];
  history: LatLonDeg[];
  readonly checkinTimeSec: number | null;
  checkedIn: boolean;
  identified: boolean;
}

// ---------------------------------------------------------------------------
// Geodesic & Aviation Helpers
// ---------------------------------------------------------------------------

export function normalizeHeadingDeg(deg: number): number {
  const mod = ((deg % 360) + 360) % 360;
  return mod === 0 ? 0 : mod;
}

/** Signed shortest angular difference fromDeg -> toDeg in (-180, 180]. */
export function shortestAngleDeltaDeg(fromDeg: number, toDeg: number): number {
  let diff = ((toDeg - fromDeg + 540) % 360) - 180;
  if (diff <= -180) diff += 360;
  return diff === 0 ? 0 : diff;
}

/** Spherical great-circle forward step by `distanceMeters` along `headingDeg`. */
export function stepGeodesic(
  latDeg: number,
  lonDeg: number,
  headingDeg: number,
  distanceMeters: number,
): LatLonDeg {
  if (distanceMeters === 0) {
    return { lat: latDeg, lon: lonDeg };
  }
  const phi1 = latDeg * DEG_TO_RAD;
  const lambda1 = lonDeg * DEG_TO_RAD;
  const theta = headingDeg * DEG_TO_RAD;
  const delta = distanceMeters / WGS84_SEMI_MAJOR_AXIS_M;

  const sinPhi1 = Math.sin(phi1);
  const cosPhi1 = Math.cos(phi1);
  const sinDelta = Math.sin(delta);
  const cosDelta = Math.cos(delta);

  const sinPhi2 = Math.max(
    -1,
    Math.min(1, sinPhi1 * cosDelta + cosPhi1 * sinDelta * Math.cos(theta)),
  );
  const phi2 = Math.asin(sinPhi2);
  const lambda2 = lambda1 +
    Math.atan2(
      Math.sin(theta) * sinDelta * cosPhi1,
      cosDelta - sinPhi1 * sinPhi2,
    );

  return {
    lat: phi2 * RAD_TO_DEG,
    lon: (((lambda2 * RAD_TO_DEG) + 540) % 360) - 180,
  };
}

/** Initial great-circle bearing from (lat1, lon1) to (lat2, lon2) in [0, 360). */
export function initialBearingDeg(
  lat1Deg: number,
  lon1Deg: number,
  lat2Deg: number,
  lon2Deg: number,
): number {
  const phi1 = lat1Deg * DEG_TO_RAD;
  const phi2 = lat2Deg * DEG_TO_RAD;
  const dLambda = (lon2Deg - lon1Deg) * DEG_TO_RAD;

  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x = Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
  return normalizeHeadingDeg(Math.atan2(y, x) * RAD_TO_DEG);
}

/** Spherical haversine distance in meters between two geographic points. */
export function haversineDistanceMeters(
  lat1Deg: number,
  lon1Deg: number,
  lat2Deg: number,
  lon2Deg: number,
): number {
  const phi1 = lat1Deg * DEG_TO_RAD;
  const phi2 = lat2Deg * DEG_TO_RAD;
  const dPhi = (lat2Deg - lat1Deg) * DEG_TO_RAD;
  const dLambda = (lon2Deg - lon1Deg) * DEG_TO_RAD;

  const a = Math.sin(dPhi / 2) ** 2 +
    Math.cos(phi1) * Math.cos(phi2) * Math.sin(dLambda / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return WGS84_SEMI_MAJOR_AXIS_M * c;
}

const DIGIT_WORDS = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "niner",
] as const;

export function speakAviationDigits(value: number, padLength = 3): string {
  const str = String(Math.max(0, Math.round(value))).padStart(padLength, "0");
  return [...str]
    .map((ch) => DIGIT_WORDS[Number(ch)] ?? ch)
    .join(" ");
}

function buildSeededHistory(def: KinematicAircraftDefinition): LatLonDeg[] {
  const speedMps = (def.groundSpeedKt * NAUTICAL_MILE_METERS) / 3600;
  const reciprocal = normalizeHeadingDeg(def.headingDeg + 180);
  const points: LatLonDeg[] = [];
  for (let i = 1; i <= HISTORY_MAX_POINTS; i++) {
    points.push(
      stepGeodesic(
        def.lat,
        def.lon,
        reciprocal,
        speedMps * HISTORY_SWEEP_INTERVAL_SEC * i,
      ),
    );
  }
  return points;
}

function advanceHeading(
  current: number,
  target: number,
  direction: TurnDirection,
  maxDelta: number,
): { readonly heading: number; readonly converged: boolean } {
  const normCurrent = normalizeHeadingDeg(current);
  const normTarget = normalizeHeadingDeg(target);

  if (direction === "left") {
    const ccwDist = ((normCurrent - normTarget) % 360 + 360) % 360;
    if (ccwDist <= maxDelta || ccwDist === 0) {
      return { heading: normTarget, converged: true };
    }
    return {
      heading: normalizeHeadingDeg(normCurrent - maxDelta),
      converged: false,
    };
  }

  if (direction === "right") {
    const cwDist = ((normTarget - normCurrent) % 360 + 360) % 360;
    if (cwDist <= maxDelta || cwDist === 0) {
      return { heading: normTarget, converged: true };
    }
    return {
      heading: normalizeHeadingDeg(normCurrent + maxDelta),
      converged: false,
    };
  }

  const delta = shortestAngleDeltaDeg(normCurrent, normTarget);
  if (Math.abs(delta) <= maxDelta) {
    return { heading: normTarget, converged: true };
  }
  return {
    heading: normalizeHeadingDeg(normCurrent + Math.sign(delta) * maxDelta),
    converged: false,
  };
}

/**
 * Interactive training-grade 1 Hz ATC kinematic simulation engine (Thesis Ch. 5 & 7.3).
 */
export class KinematicExerciseSource implements ExerciseSource {
  readonly #definition: KinematicExerciseDefinition;
  readonly #fixesById: Readonly<Record<string, MapFixElement>>;
  readonly #fixesByName: Readonly<Record<string, MapFixElement>>;
  #aircraft: MutableAircraft[] = [];
  #simTimeSec = 0;
  #sweepAccumulatorSec = 0;

  constructor(
    definition: KinematicExerciseDefinition,
    fixesById: Readonly<Record<string, MapFixElement>> = {},
  ) {
    this.#definition = definition;
    this.#fixesById = fixesById;

    const byName: Record<string, MapFixElement> = {};
    for (const fix of Object.values(fixesById)) {
      byName[fix.id.toUpperCase()] = fix;
      byName[fix.name.toUpperCase()] = fix;
    }
    this.#fixesByName = byName;
    this.reset();
  }

  get summary(): ExerciseSummary {
    return {
      id: this.#definition.id,
      name: this.#definition.name,
      description: this.#definition.description,
      kind: "kinematic",
      mapId: this.#definition.mapId,
      defaultVoiceModel: this.#definition.defaultVoiceModel,
      defaultLevelBand: this.#definition.defaultLevelBand,
    };
  }

  reset(): void {
    this.#simTimeSec = 0;
    this.#sweepAccumulatorSec = 0;
    this.#aircraft = this.#definition.aircraft.map((def) => {
      const targetFL = def.targetFlightLevel ?? def.flightLevel;
      const altitudeFt = def.flightLevel * 100;
      const targetAltitudeFt = targetFL * 100;
      const route = def.route ? [...def.route] : [];
      const firstFix = route.length > 0 ? route[0] : null;
      const verticalTrend: VerticalTrend = targetAltitudeFt > altitudeFt
        ? "climbing"
        : targetAltitudeFt < altitudeFt
        ? "descending"
        : "level";
      const verticalRateFpm = verticalTrend === "climbing"
        ? CLIMB_RATE_FPM
        : verticalTrend === "descending"
        ? DESCENT_RATE_FPM
        : 0;

      return {
        callsign: def.callsign.toUpperCase(),
        spokenCallsign: def.spokenCallsign,
        type: def.type,
        destination: def.destination,
        sector: def.sector,
        lat: def.lat,
        lon: def.lon,
        headingDeg: normalizeHeadingDeg(def.headingDeg),
        targetHeadingDeg: normalizeHeadingDeg(def.headingDeg),
        turnDirection: "shortest",
        groundSpeedKt: def.groundSpeedKt,
        targetSpeedKt: def.targetSpeedKt ?? def.groundSpeedKt,
        altitudeFt,
        targetAltitudeFt,
        verticalRateFpm,
        verticalTrend,
        directFix: firstFix && this.#resolveFix(firstFix) ? firstFix : null,
        route,
        history: buildSeededHistory(def),
        checkinTimeSec: def.checkinTimeSec ?? null,
        checkedIn: def.checkinTimeSec === undefined,
        identified: def.checkinTimeSec === undefined,
      };
    });
  }

  step(dtSec: number): readonly PilotTransmission[] {
    if (dtSec <= 0) return [];

    this.#simTimeSec += dtSec;
    this.#sweepAccumulatorSec += dtSec;

    const recordSweep = this.#sweepAccumulatorSec >= HISTORY_SWEEP_INTERVAL_SEC;
    if (recordSweep) {
      this.#sweepAccumulatorSec %= HISTORY_SWEEP_INTERVAL_SEC;
    }

    const transmissions: PilotTransmission[] = [];

    for (const ac of this.#aircraft) {
      // 1. Record radar sweep history dot before stepping
      if (recordSweep) {
        ac.history.unshift({ lat: ac.lat, lon: ac.lon });
        if (ac.history.length > HISTORY_MAX_POINTS) {
          ac.history.length = HISTORY_MAX_POINTS;
        }
      }

      // 2. Waypoint / direct-to-fix bearing capture
      if (ac.directFix) {
        const fix = this.#resolveFix(ac.directFix);
        if (fix) {
          const distM = haversineDistanceMeters(
            ac.lat,
            ac.lon,
            fix.geo.lat,
            fix.geo.lon,
          );
          if (distM <= WAYPOINT_CAPTURE_RADIUS_M) {
            if (
              ac.route.length > 0 &&
              ac.route[0].toUpperCase() === fix.id.toUpperCase()
            ) {
              ac.route.shift();
            }
            const nextFixId = ac.route.length > 0 ? ac.route[0] : null;
            ac.directFix = nextFixId && this.#resolveFix(nextFixId)
              ? nextFixId
              : null;
          }
          if (ac.directFix) {
            const activeFix = this.#resolveFix(ac.directFix);
            if (activeFix) {
              ac.targetHeadingDeg = initialBearingDeg(
                ac.lat,
                ac.lon,
                activeFix.geo.lat,
                activeFix.geo.lon,
              );
              ac.turnDirection = "shortest";
            }
          }
        } else {
          ac.directFix = null;
        }
      }

      // 3. Heading turn dynamics (3 deg/s)
      const turn = advanceHeading(
        ac.headingDeg,
        ac.targetHeadingDeg,
        ac.turnDirection,
        TURN_RATE_DEG_PER_SEC * dtSec,
      );
      ac.headingDeg = turn.heading;
      if (turn.converged) {
        ac.turnDirection = "shortest";
      }

      // 4. Speed dynamics (3 kt/s)
      const speedDiff = ac.targetSpeedKt - ac.groundSpeedKt;
      const maxSpeedStep = SPEED_ACCEL_KT_PER_SEC * dtSec;
      if (Math.abs(speedDiff) <= maxSpeedStep) {
        ac.groundSpeedKt = ac.targetSpeedKt;
      } else {
        ac.groundSpeedKt += Math.sign(speedDiff) * maxSpeedStep;
      }

      // 5. Vertical ROC/ROD dynamics
      const altDiff = ac.targetAltitudeFt - ac.altitudeFt;
      if (Math.abs(altDiff) < 1) {
        ac.altitudeFt = ac.targetAltitudeFt;
        ac.verticalRateFpm = 0;
        ac.verticalTrend = "level";
      } else if (altDiff > 0) {
        const stepFt = (CLIMB_RATE_FPM / 60) * dtSec;
        if (altDiff <= stepFt) {
          ac.altitudeFt = ac.targetAltitudeFt;
          ac.verticalRateFpm = 0;
          ac.verticalTrend = "level";
        } else {
          ac.altitudeFt += stepFt;
          ac.verticalRateFpm = CLIMB_RATE_FPM;
          ac.verticalTrend = "climbing";
        }
      } else {
        const stepFt = (DESCENT_RATE_FPM / 60) * dtSec;
        if (Math.abs(altDiff) <= stepFt) {
          ac.altitudeFt = ac.targetAltitudeFt;
          ac.verticalRateFpm = 0;
          ac.verticalTrend = "level";
        } else {
          ac.altitudeFt -= stepFt;
          ac.verticalRateFpm = DESCENT_RATE_FPM;
          ac.verticalTrend = "descending";
        }
      }

      // 6. Geodesic position advance
      const speedMps = (ac.groundSpeedKt * NAUTICAL_MILE_METERS) / 3600;
      const nextPos = stepGeodesic(
        ac.lat,
        ac.lon,
        ac.headingDeg,
        speedMps * dtSec,
      );
      ac.lat = nextPos.lat;
      ac.lon = nextPos.lon;

      // 7. Staggered initial pilot check-ins (Req. 6)
      if (
        !ac.checkedIn &&
        ac.checkinTimeSec !== null &&
        this.#simTimeSec >= ac.checkinTimeSec
      ) {
        ac.checkedIn = true;
        const fl = Math.round(ac.altitudeFt / 100);
        const targetFl = Math.round(ac.targetAltitudeFt / 100);
        const levelPhrase = ac.verticalTrend === "climbing"
          ? `passing flight level ${
            speakAviationDigits(fl)
          } climbing flight level ${speakAviationDigits(targetFl)}`
          : ac.verticalTrend === "descending"
          ? `passing flight level ${
            speakAviationDigits(fl)
          } descending flight level ${speakAviationDigits(targetFl)}`
          : `flight level ${speakAviationDigits(fl)}`;
        transmissions.push({
          callsign: ac.callsign,
          pilotText: `Langen Radar, ${ac.spokenCallsign}, ${levelPhrase}`,
        });
      }
    }

    return transmissions;
  }

  getAircraft(): readonly AircraftState[] {
    return this.#aircraft.map((ac) => ({
      callsign: ac.callsign,
      spokenCallsign: ac.spokenCallsign,
      type: ac.type,
      destination: ac.destination,
      sector: ac.sector,
      lat: ac.lat,
      lon: ac.lon,
      headingDeg: Math.round(ac.headingDeg * 10) / 10,
      targetHeadingDeg: Math.round(ac.targetHeadingDeg * 10) / 10,
      groundSpeedKt: Math.round(ac.groundSpeedKt),
      targetSpeedKt: Math.round(ac.targetSpeedKt),
      flightLevel: Math.round(ac.altitudeFt / 100),
      targetFlightLevel: Math.round(ac.targetAltitudeFt / 100),
      verticalRateFpm: ac.verticalRateFpm,
      verticalTrend: ac.verticalTrend,
      directFix: ac.directFix,
      identified: ac.identified,
      history: ac.history.map((pt) => ({ lat: pt.lat, lon: pt.lon })),
    }));
  }

  applyClearance(cmd: ClearanceCommand): ClearanceResult {
    const cs = cmd.callsign.trim().toUpperCase();
    const ac = this.#aircraft.find((a) => a.callsign === cs);
    if (!ac) {
      return {
        callsign: null,
        accepted: false,
        pilotText: "Station calling, say again",
      };
    }

    const hasControlClearance = cmd.targetFlightLevel !== undefined ||
      cmd.targetHeadingDeg !== undefined ||
      cmd.directFix !== undefined ||
      cmd.targetSpeedKt !== undefined;

    const hasInstruction = cmd.identified === true ||
      cmd.radioCheck === true ||
      hasControlClearance;

    if (!hasInstruction) {
      return {
        callsign: ac.callsign,
        accepted: false,
        pilotText: `${ac.spokenCallsign}, say again`,
      };
    }

    // VRR Rule (VC-11): Do not accept control clearances before initial contact
    // (radar identification) has been established for entering aircraft.
    if (!ac.identified) {
      if (cmd.identified !== true && cmd.radioCheck !== true) {
        return {
          callsign: ac.callsign,
          accepted: false,
          pilotText: `${ac.spokenCallsign}, confirm identified?`,
        };
      }

      const initSummary: string[] = [];
      const initReply: string[] = [];
      if (cmd.identified === true) {
        ac.identified = true;
        ac.checkedIn = true;
        initSummary.push("IDENT");
      }
      if (cmd.radioCheck === true) {
        initSummary.push("RADIO CHECK");
        initReply.push("Readability five");
      }
      if (initReply.length === 0) {
        initReply.push("Roger");
      }
      return {
        callsign: ac.callsign,
        accepted: true,
        commandSummary: cmd.summary ?? initSummary.join(", "),
        pilotText: `${initReply.join(", ")}, ${ac.spokenCallsign}`,
      };
    }

    // Validate all fields before mutating (atomic compound clearance)
    if (cmd.targetFlightLevel !== undefined) {
      if (
        !Number.isFinite(cmd.targetFlightLevel) ||
        cmd.targetFlightLevel < 0 ||
        cmd.targetFlightLevel > 600
      ) {
        return {
          callsign: ac.callsign,
          accepted: false,
          pilotText:
            `${ac.spokenCallsign}, unable flight level ${cmd.targetFlightLevel}`,
        };
      }

      const targetFl = Math.round(cmd.targetFlightLevel);
      const currentFl = Math.round(ac.altitudeFt / 100);
      if (cmd.altitudeAction === "climb" && targetFl < currentFl) {
        return {
          callsign: ac.callsign,
          accepted: false,
          pilotText: `Negative, we are at flight level ${
            speakAviationDigits(currentFl)
          }, confirm descend flight level ${
            speakAviationDigits(targetFl)
          }, ${ac.spokenCallsign}?`,
        };
      }
      if (cmd.altitudeAction === "descend" && targetFl > currentFl) {
        return {
          callsign: ac.callsign,
          accepted: false,
          pilotText: `Negative, we are at flight level ${
            speakAviationDigits(currentFl)
          }, confirm climb flight level ${
            speakAviationDigits(targetFl)
          }, ${ac.spokenCallsign}?`,
        };
      }
    }

    if (cmd.targetHeadingDeg !== undefined) {
      if (
        !Number.isFinite(cmd.targetHeadingDeg) ||
        cmd.targetHeadingDeg < 0 ||
        cmd.targetHeadingDeg > 360
      ) {
        return {
          callsign: ac.callsign,
          accepted: false,
          pilotText: `${ac.spokenCallsign}, unable heading, say again`,
        };
      }
    }

    if (cmd.targetSpeedKt !== undefined) {
      if (
        !Number.isFinite(cmd.targetSpeedKt) ||
        cmd.targetSpeedKt < 120 ||
        cmd.targetSpeedKt > 600
      ) {
        return {
          callsign: ac.callsign,
          accepted: false,
          pilotText: `${ac.spokenCallsign}, unable speed ${cmd.targetSpeedKt}`,
        };
      }
    }

    let resolvedFix: MapFixElement | undefined;
    if (cmd.directFix !== undefined) {
      resolvedFix = this.#resolveFix(cmd.directFix);
      if (!resolvedFix) {
        return {
          callsign: ac.callsign,
          accepted: false,
          pilotText:
            `${ac.spokenCallsign}, unable direct ${cmd.directFix}, say again`,
        };
      }
    }

    // Apply validated instructions and compose authentic pilot readback
    const readbackParts: string[] = [];
    const summaryParts: string[] = [];

    if (cmd.identified === true) {
      ac.identified = true;
      summaryParts.push("IDENT");
    }

    if (cmd.radioCheck === true) {
      summaryParts.push("RADIO CHECK");
      readbackParts.push("Readability five");
    }

    if (cmd.targetFlightLevel !== undefined) {
      const targetFt = Math.round(cmd.targetFlightLevel) * 100;
      const action = targetFt > ac.altitudeFt
        ? "Climbing"
        : targetFt < ac.altitudeFt
        ? "Descending"
        : "Maintaining";
      ac.targetAltitudeFt = targetFt;
      if (targetFt > ac.altitudeFt) {
        ac.verticalTrend = "climbing";
        ac.verticalRateFpm = CLIMB_RATE_FPM;
      } else if (targetFt < ac.altitudeFt) {
        ac.verticalTrend = "descending";
        ac.verticalRateFpm = DESCENT_RATE_FPM;
      } else {
        ac.verticalTrend = "level";
        ac.verticalRateFpm = 0;
      }
      const flInt = Math.round(cmd.targetFlightLevel);
      readbackParts.push(
        `${action} flight level ${speakAviationDigits(flInt)}`,
      );
      summaryParts.push(`FL${String(flInt).padStart(3, "0")}`);
    }

    if (cmd.targetHeadingDeg !== undefined) {
      const hdg = normalizeHeadingDeg(cmd.targetHeadingDeg);
      const displayHdg = hdg === 0 ? 360 : Math.round(hdg);
      ac.directFix = null;
      ac.route = [];
      ac.targetHeadingDeg = hdg;
      ac.turnDirection = cmd.turnDirection ?? "shortest";
      const turnWord = cmd.turnDirection === "left"
        ? "Turning left"
        : cmd.turnDirection === "right"
        ? "Turning right"
        : "Fly";
      readbackParts.push(
        `${turnWord} heading ${speakAviationDigits(displayHdg)}`,
      );
      summaryParts.push(`HDG ${String(displayHdg).padStart(3, "0")}`);
    }

    if (resolvedFix) {
      ac.directFix = resolvedFix.id;
      ac.route = [resolvedFix.id];
      ac.turnDirection = "shortest";
      ac.targetHeadingDeg = initialBearingDeg(
        ac.lat,
        ac.lon,
        resolvedFix.geo.lat,
        resolvedFix.geo.lon,
      );
      const spokenFix = resolvedFix.name.length > 0
        ? resolvedFix.name[0] + resolvedFix.name.slice(1).toLowerCase()
        : resolvedFix.id;
      readbackParts.push(`Proceeding direct ${spokenFix}`);
      summaryParts.push(`DCT ${resolvedFix.id}`);
    }

    if (cmd.targetSpeedKt !== undefined) {
      const spd = Math.round(cmd.targetSpeedKt);
      const action = spd < ac.groundSpeedKt
        ? "Reducing speed"
        : spd > ac.groundSpeedKt
        ? "Increasing speed"
        : "Maintaining speed";
      ac.targetSpeedKt = spd;
      readbackParts.push(`${action} ${speakAviationDigits(spd)} knots`);
      summaryParts.push(`SPD ${spd}`);
    }

    if (cmd.identified === true && readbackParts.length === 0) {
      readbackParts.push("Roger");
    }

    return {
      callsign: ac.callsign,
      accepted: true,
      commandSummary: cmd.summary ?? summaryParts.join(", "),
      pilotText: `${readbackParts.join(", ")}, ${ac.spokenCallsign}`,
    };
  }

  #resolveFix(query: string): MapFixElement | undefined {
    const key = query.trim().toUpperCase();
    return this.#fixesById[key] ?? this.#fixesByName[key];
  }
}
