import { NAUTICAL_MILE_METERS } from "../../shared/projection/stereographic.ts";
import type {
  AircraftState,
  ExerciseSummary,
  LatLonDeg,
  VerticalTrend,
} from "../../shared/types.ts";
import type {
  ClearanceCommand,
  ClearanceResult,
  ExerciseSource,
  PilotTransmission,
} from "./exercise-source.ts";
import {
  HISTORY_MAX_POINTS,
  HISTORY_SWEEP_INTERVAL_SEC,
  normalizeHeadingDeg,
  shortestAngleDeltaDeg,
  stepGeodesic,
} from "./kinematics.ts";

const METERS_TO_FEET = 3.280839895;
const MPS_TO_FPM = 196.8503937;
const MPS_TO_KNOTS = 3600 / NAUTICAL_MILE_METERS;

/**
 * Standard OpenSky Network REST API `/states/all` 17-element state-vector tuple:
 * [0:icao24, 1:callsign, 2:origin_country, 3:time_position, 4:last_contact,
 *  5:longitude, 6:latitude, 7:baro_altitude, 8:on_ground, 9:velocity,
 *  10:true_track, 11:vertical_rate, 12:sensors, 13:geo_altitude,
 *  14:squawk, 15:spi, 16:position_source]
 */
export type OpenSkyStateVector = readonly [
  string,
  string | null,
  string,
  number | null,
  number,
  number | null,
  number | null,
  number | null,
  boolean,
  number | null,
  number | null,
  number | null,
  readonly number[] | null,
  number | null,
  string | null,
  boolean,
  number,
];

export interface OpenSkySnapshot {
  readonly time: number;
  readonly states: readonly OpenSkyStateVector[];
}

export interface AdsbAircraftMeta {
  readonly type: string;
  readonly destination: string;
}

export interface AdsbReplayExerciseDefinition extends ExerciseSummary {
  readonly kind: "adsb-replay";
  readonly aircraftMeta?: Readonly<Record<string, AdsbAircraftMeta>>;
  readonly snapshots: readonly OpenSkySnapshot[];
}

interface ParsedSnapshotTrack {
  readonly icao24: string;
  readonly callsign: string;
  readonly lat: number;
  readonly lon: number;
  readonly altitudeMeters: number;
  readonly velocityMps: number;
  readonly trueTrackDeg: number;
  readonly verticalRateMps: number;
}

interface ParsedSnapshot {
  readonly time: number;
  readonly tracks: ReadonlyMap<string, ParsedSnapshotTrack>;
}

function parseSnapshot(snap: OpenSkySnapshot): ParsedSnapshot {
  const tracks = new Map<string, ParsedSnapshotTrack>();
  for (const row of snap.states) {
    const icao24 = row[0].trim().toLowerCase();
    const rawCallsign = row[1]?.trim().toUpperCase();
    const lon = row[5];
    const lat = row[6];
    if (lon === null || lat === null) continue;
    const altM = row[7] ?? row[13] ?? 0;
    const velMps = row[9] ?? 0;
    const trackDeg = row[10] ?? 0;
    const vrMps = row[11] ?? 0;
    const callsign = rawCallsign && rawCallsign.length > 0
      ? rawCallsign
      : icao24.toUpperCase();

    tracks.set(icao24, {
      icao24,
      callsign,
      lat,
      lon,
      altitudeMeters: altM,
      velocityMps: velMps,
      trueTrackDeg: normalizeHeadingDeg(trackDeg),
      verticalRateMps: vrMps,
    });
  }
  return { time: snap.time, tracks };
}

function seedHistoryForTrack(track: ParsedSnapshotTrack): LatLonDeg[] {
  const reciprocal = normalizeHeadingDeg(track.trueTrackDeg + 180);
  const history: LatLonDeg[] = [];
  for (let i = 1; i <= HISTORY_MAX_POINTS; i++) {
    history.push(
      stepGeodesic(
        track.lat,
        track.lon,
        reciprocal,
        track.velocityMps * HISTORY_SWEEP_INTERVAL_SEC * i,
      ),
    );
  }
  return history;
}

/**
 * Offline-first OpenSky Network ADS-B state-vector replay source (Thesis Ch. 13, fn. 36).
 * Smoothly interpolates between recorded OpenSky snapshots and loops cleanly.
 */
export class AdsbReplayExerciseSource implements ExerciseSource {
  readonly #definition: AdsbReplayExerciseDefinition;
  readonly #snapshots: readonly ParsedSnapshot[];
  readonly #startTime: number;
  readonly #durationSec: number;
  #simTimeSec = 0;
  #sweepAccumulatorSec = 0;
  #historyByIcao = new Map<string, LatLonDeg[]>();
  #currentTracks: AircraftState[] = [];

  constructor(definition: AdsbReplayExerciseDefinition) {
    if (definition.snapshots.length === 0) {
      throw new Error(
        `ADS-B replay exercise "${definition.id}" must contain at least one snapshot`,
      );
    }
    this.#definition = definition;
    const sorted = [...definition.snapshots].sort((a, b) => a.time - b.time);
    this.#snapshots = sorted.map(parseSnapshot);
    this.#startTime = this.#snapshots[0].time;
    const endTime = this.#snapshots[this.#snapshots.length - 1].time;
    this.#durationSec = Math.max(1, endTime - this.#startTime);
    this.reset();
  }

  get summary(): ExerciseSummary {
    return {
      id: this.#definition.id,
      name: this.#definition.name,
      description: this.#definition.description,
      kind: "adsb-replay",
      mapId: this.#definition.mapId,
      defaultVoiceModel: this.#definition.defaultVoiceModel,
      defaultLevelBand: this.#definition.defaultLevelBand,
    };
  }

  get durationSec(): number {
    return this.#durationSec;
  }

  reset(): void {
    this.#simTimeSec = 0;
    this.#sweepAccumulatorSec = 0;
    this.#seedInitialHistories();
    this.#recomputeTracks(false);
  }

  step(dtSec: number): readonly PilotTransmission[] {
    if (dtSec <= 0) return [];

    const prevCycle = Math.floor(this.#simTimeSec / this.#durationSec);
    this.#simTimeSec += dtSec;
    const nextCycle = Math.floor(this.#simTimeSec / this.#durationSec);

    if (nextCycle > prevCycle) {
      // Recording looped cleanly back to start
      this.#seedInitialHistories();
      this.#sweepAccumulatorSec = 0;
      this.#recomputeTracks(false);
      return [];
    }

    this.#sweepAccumulatorSec += dtSec;
    const recordSweep = this.#sweepAccumulatorSec >= HISTORY_SWEEP_INTERVAL_SEC;
    if (recordSweep) {
      this.#sweepAccumulatorSec %= HISTORY_SWEEP_INTERVAL_SEC;
    }

    this.#recomputeTracks(recordSweep);
    return [];
  }

  getAircraft(): readonly AircraftState[] {
    return this.#currentTracks;
  }

  applyClearance(cmd: ClearanceCommand): ClearanceResult {
    return {
      callsign: cmd.callsign.trim() ? cmd.callsign.trim().toUpperCase() : null,
      accepted: false,
      pilotText: "ADS-B replay mode — clearances disabled",
    };
  }

  #seedInitialHistories(): void {
    this.#historyByIcao.clear();
    const first = this.#snapshots[0];
    for (const [icao, track] of first.tracks) {
      this.#historyByIcao.set(icao, seedHistoryForTrack(track));
    }
  }

  #recomputeTracks(recordSweep: boolean): void {
    const relTime = this.#simTimeSec % this.#durationSec;
    const absTime = this.#startTime + relTime;

    let idxA = 0;
    for (let i = 0; i < this.#snapshots.length - 1; i++) {
      if (this.#snapshots[i].time <= absTime) {
        idxA = i;
      } else {
        break;
      }
    }
    const snapA = this.#snapshots[idxA];
    const snapB = this.#snapshots[
      Math.min(idxA + 1, this.#snapshots.length - 1)
    ];
    const span = snapB.time - snapA.time;
    const alpha = span > 0
      ? Math.max(0, Math.min(1, (absTime - snapA.time) / span))
      : 0;

    const metaMap = this.#definition.aircraftMeta ?? {};
    const aircraft: AircraftState[] = [];

    for (const [icao, trackA] of snapA.tracks) {
      const trackB = snapB.tracks.get(icao) ?? trackA;

      const lat = trackA.lat + (trackB.lat - trackA.lat) * alpha;
      const lon = trackA.lon + (trackB.lon - trackA.lon) * alpha;
      const altMeters = trackA.altitudeMeters +
        (trackB.altitudeMeters - trackA.altitudeMeters) * alpha;
      const velMps = trackA.velocityMps +
        (trackB.velocityMps - trackA.velocityMps) * alpha;
      const vrMps = trackA.verticalRateMps +
        (trackB.verticalRateMps - trackA.verticalRateMps) * alpha;
      const hdgDelta = shortestAngleDeltaDeg(
        trackA.trueTrackDeg,
        trackB.trueTrackDeg,
      );
      const headingDeg = normalizeHeadingDeg(
        trackA.trueTrackDeg + hdgDelta * alpha,
      );

      let history = this.#historyByIcao.get(icao);
      if (!history) {
        history = seedHistoryForTrack(trackA);
        this.#historyByIcao.set(icao, history);
      }

      if (recordSweep) {
        history.unshift({ lat, lon });
        if (history.length > HISTORY_MAX_POINTS) {
          history.length = HISTORY_MAX_POINTS;
        }
      }

      const groundSpeedKt = Math.round(velMps * MPS_TO_KNOTS);
      const flightLevel = Math.max(
        0,
        Math.round((altMeters * METERS_TO_FEET) / 100),
      );
      const verticalRateFpm = Math.round(Math.abs(vrMps) * MPS_TO_FPM);
      const verticalTrend: VerticalTrend = vrMps > 0.5
        ? "climbing"
        : vrMps < -0.5
        ? "descending"
        : "level";

      const meta = metaMap[icao];
      aircraft.push({
        callsign: trackA.callsign,
        spokenCallsign: trackA.callsign,
        type: meta?.type ?? "ADSB",
        destination: meta?.destination ?? "OPSK",
        sector: "ADSB",
        lat,
        lon,
        headingDeg: Math.round(headingDeg * 10) / 10,
        targetHeadingDeg: Math.round(headingDeg * 10) / 10,
        groundSpeedKt,
        targetSpeedKt: groundSpeedKt,
        flightLevel,
        targetFlightLevel: flightLevel,
        verticalRateFpm: verticalTrend === "level" ? 0 : verticalRateFpm,
        verticalTrend,
        directFix: null,
        history: history.map((pt) => ({ lat: pt.lat, lon: pt.lon })),
      });
    }

    this.#currentTracks = aircraft;
  }
}
