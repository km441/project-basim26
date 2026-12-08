import { NAUTICAL_MILE_METERS } from "../../shared/projection/stereographic.ts";
import type {
  AircraftState,
  ExerciseSummary,
  LatLonDeg,
  VerticalTrend,
} from "../../shared/types.ts";
import type { OpenSkyStateVector } from "./adsb-replay.ts";
import type {
  ClearanceCommand,
  ClearanceResult,
  ExerciseSource,
  PilotTransmission,
  SourceNoticeHandler,
} from "./exercise-source.ts";
import {
  HISTORY_MAX_POINTS,
  HISTORY_SWEEP_INTERVAL_SEC,
  normalizeHeadingDeg,
  stepGeodesic,
} from "./kinematics.ts";

const METERS_TO_FEET = 3.280839895;
const MPS_TO_FPM = 196.8503937;
const MPS_TO_KNOTS = 3600 / NAUTICAL_MILE_METERS;
const DEFAULT_OPENSKY_STATES_URL = "https://opensky-network.org/api/states/all";
const OPENSKY_TOKEN_URL =
  "https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token";
const DEFAULT_POLL_INTERVAL_SEC = 10;
const REQUEST_TIMEOUT_MS = 6000;
const MAX_TRACKED_AIRCRAFT = 120;
const MAX_MISSED_POLLS = 2;

export interface GeoBoundingBox {
  readonly lamin: number;
  readonly lomin: number;
  readonly lamax: number;
  readonly lomax: number;
}

export interface AdsbLiveExerciseDefinition extends ExerciseSummary {
  readonly kind: "adsb-live";
  readonly bounds: GeoBoundingBox;
  readonly pollIntervalSec?: number;
}

export interface OpenSkyApiResponse {
  readonly time: number;
  readonly states: readonly OpenSkyStateVector[] | null;
}

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export interface AdsbLiveOptions {
  readonly fetchFn?: FetchLike;
  readonly endpointUrl?: string;
  readonly requestTimeoutMs?: number;
}

interface LiveTrack {
  readonly icao24: string;
  callsign: string;
  originCountry: string;
  squawk: string | null;
  lat: number;
  lon: number;
  altitudeMeters: number;
  velocityMps: number;
  headingDeg: number;
  verticalRateMps: number;
  history: LatLonDeg[];
  missedPolls: number;
}

function readEnvSafe(name: string): string | undefined {
  try {
    return Deno.env.get(name);
  } catch {
    return undefined;
  }
}

function abbreviateCountry(country: string): string {
  const cleaned = country.trim().toUpperCase().replace(/[^A-Z]/g, "");
  return cleaned.slice(0, 4) || "LIVE";
}

function seedHistoryForLiveTrack(
  lat: number,
  lon: number,
  headingDeg: number,
  velocityMps: number,
): LatLonDeg[] {
  const reciprocal = normalizeHeadingDeg(headingDeg + 180);
  const points: LatLonDeg[] = [];
  for (let i = 1; i <= HISTORY_MAX_POINTS; i++) {
    points.push(
      stepGeodesic(
        lat,
        lon,
        reciprocal,
        velocityMps * HISTORY_SWEEP_INTERVAL_SEC * i,
      ),
    );
  }
  return points;
}

export function buildOpenSkyStatesUrl(
  bounds: GeoBoundingBox,
  baseUrl = DEFAULT_OPENSKY_STATES_URL,
): string {
  const url = new URL(baseUrl);
  url.searchParams.set("lamin", String(bounds.lamin));
  url.searchParams.set("lomin", String(bounds.lomin));
  url.searchParams.set("lamax", String(bounds.lamax));
  url.searchParams.set("lomax", String(bounds.lomax));
  return url.toString();
}

/**
 * Live real-time OpenSky Network ADS-B monitoring pseudo-exercise (Thesis Ch. 13, fn. 36).
 *
 * Polls OpenSky `/api/states/all` for the sector bounding box, dead-reckons airborne
 * traffic smoothly at 1 Hz between polls, maintains 4-dot sweep history trails,
 * backs off automatically on HTTP 429 / network errors, and disables ATC clearances.
 */
export class AdsbLiveExerciseSource implements ExerciseSource {
  readonly #definition: AdsbLiveExerciseDefinition;
  readonly #fetchFn: FetchLike;
  readonly #statesUrl: string;
  readonly #basePollMs: number;
  readonly #requestTimeoutMs: number;

  #tracks = new Map<string, LiveTrack>();
  #sweepAccumulatorSec = 0;
  #running = false;
  #disposed = false;
  #onNotice: SourceNoticeHandler | undefined;
  #pollTimer: ReturnType<typeof globalThis.setTimeout> | undefined;
  #activeAbort: AbortController | null = null;
  #consecutiveFailures = 0;
  #cachedOAuthToken:
    | { readonly token: string; readonly expiresAt: number }
    | null = null;

  constructor(
    definition: AdsbLiveExerciseDefinition,
    options: AdsbLiveOptions = {},
  ) {
    this.#definition = definition;
    this.#fetchFn = options.fetchFn ?? fetch;
    this.#statesUrl = buildOpenSkyStatesUrl(
      definition.bounds,
      options.endpointUrl ?? DEFAULT_OPENSKY_STATES_URL,
    );
    const pollSec = Math.max(
      5,
      definition.pollIntervalSec ?? DEFAULT_POLL_INTERVAL_SEC,
    );
    this.#basePollMs = pollSec * 1000;
    this.#requestTimeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
  }

  get summary(): ExerciseSummary {
    return {
      id: this.#definition.id,
      name: this.#definition.name,
      description: this.#definition.description,
      kind: "adsb-live",
      mapId: this.#definition.mapId,
      defaultVoiceModel: this.#definition.defaultVoiceModel,
      defaultLevelBand: this.#definition.defaultLevelBand,
    };
  }

  get statesUrl(): string {
    return this.#statesUrl;
  }

  /** Perform an initial live poll during `sim:load` so targets appear right away on `Run`. */
  async prefetch(onNotice?: SourceNoticeHandler): Promise<void> {
    this.#onNotice = onNotice;
    this.#disposed = false;
    await this.pollNow();
  }

  start(onNotice?: SourceNoticeHandler): void {
    if (onNotice) {
      this.#onNotice = onNotice;
    }
    this.#disposed = false;
    if (this.#running) return;
    this.#running = true;
    this.#scheduleNextPoll(this.#nextDelayMs());
  }

  stop(): void {
    this.#running = false;
    this.#clearPollTimer();
    this.#abortActiveFetch();
  }

  dispose(): void {
    this.#disposed = true;
    this.stop();
    this.#tracks.clear();
  }

  reset(): void {
    this.stop();
    this.#tracks.clear();
    this.#sweepAccumulatorSec = 0;
    this.#consecutiveFailures = 0;
  }

  /** Execute one live fetch from OpenSky Network and reconcile airborne tracks. */
  async pollNow(): Promise<boolean> {
    if (this.#disposed) return false;

    this.#abortActiveFetch();
    const controller = new AbortController();
    this.#activeAbort = controller;
    const timeoutId = globalThis.setTimeout(
      () => controller.abort(),
      this.#requestTimeoutMs,
    );

    try {
      const headers = await this.#buildAuthHeaders(controller.signal);
      const res = await this.#fetchFn(this.#statesUrl, {
        headers,
        signal: controller.signal,
      });

      if (res.status === 429) {
        this.#consecutiveFailures++;
        const retrySec = Math.round(this.#nextDelayMs() / 1000);
        this.#onNotice?.(
          "warn",
          `OpenSky rate-limited (HTTP 429) — retrying in ${retrySec}s`,
        );
        return false;
      }

      if (!res.ok) {
        this.#consecutiveFailures++;
        const retrySec = Math.round(this.#nextDelayMs() / 1000);
        this.#onNotice?.(
          "warn",
          `OpenSky live feed error (HTTP ${res.status}) — retrying in ${retrySec}s`,
        );
        return false;
      }

      const data = (await res.json()) as OpenSkyApiResponse;
      const hadZero = this.#tracks.size === 0;
      const count = this.#reconcileStates(data.states ?? []);
      const recovered = this.#consecutiveFailures > 0;
      this.#consecutiveFailures = 0;

      if (hadZero || recovered) {
        this.#onNotice?.(
          "info",
          `OpenSky live feed: tracking ${count} airborne aircraft over Langen/EDDF`,
        );
      }
      return true;
    } catch (err) {
      if (this.#disposed) return false;
      this.#consecutiveFailures++;
      const retrySec = Math.round(this.#nextDelayMs() / 1000);
      const reason = err instanceof DOMException && err.name === "AbortError"
        ? "request timeout"
        : err instanceof Error
        ? err.message
        : "network error";
      this.#onNotice?.(
        "warn",
        `OpenSky live feed unreachable (${reason}) — retrying in ${retrySec}s`,
      );
      return false;
    } finally {
      globalThis.clearTimeout(timeoutId);
      if (this.#activeAbort === controller) {
        this.#activeAbort = null;
      }
    }
  }

  /**
   * 1 Hz dead-reckoning step between live OpenSky polls so aircraft glide smoothly
   * and update their 4-dot radar sweep history every 4 seconds.
   */
  step(dtSec: number): readonly PilotTransmission[] {
    if (dtSec <= 0) return [];

    this.#sweepAccumulatorSec += dtSec;
    const recordSweep = this.#sweepAccumulatorSec >= HISTORY_SWEEP_INTERVAL_SEC;
    if (recordSweep) {
      this.#sweepAccumulatorSec %= HISTORY_SWEEP_INTERVAL_SEC;
    }

    for (const track of this.#tracks.values()) {
      if (recordSweep) {
        track.history.unshift({ lat: track.lat, lon: track.lon });
        if (track.history.length > HISTORY_MAX_POINTS) {
          track.history.length = HISTORY_MAX_POINTS;
        }
      }

      if (track.velocityMps > 0) {
        const nextPos = stepGeodesic(
          track.lat,
          track.lon,
          track.headingDeg,
          track.velocityMps * dtSec,
        );
        track.lat = nextPos.lat;
        track.lon = nextPos.lon;
      }

      if (track.verticalRateMps !== 0) {
        track.altitudeMeters = Math.max(
          0,
          track.altitudeMeters + track.verticalRateMps * dtSec,
        );
      }
    }

    return [];
  }

  getAircraft(): readonly AircraftState[] {
    const result: AircraftState[] = [];
    for (const track of this.#tracks.values()) {
      const groundSpeedKt = Math.round(track.velocityMps * MPS_TO_KNOTS);
      const flightLevel = Math.max(
        0,
        Math.round((track.altitudeMeters * METERS_TO_FEET) / 100),
      );
      const verticalRateFpm = Math.round(
        Math.abs(track.verticalRateMps) * MPS_TO_FPM,
      );
      const verticalTrend: VerticalTrend = track.verticalRateMps > 0.5
        ? "climbing"
        : track.verticalRateMps < -0.5
        ? "descending"
        : "level";

      result.push({
        callsign: track.callsign,
        spokenCallsign: track.callsign,
        type: "LIVE",
        destination: track.squawk
          ? `SQ${track.squawk}`
          : abbreviateCountry(track.originCountry),
        sector: "OPSK",
        lat: track.lat,
        lon: track.lon,
        headingDeg: Math.round(track.headingDeg * 10) / 10,
        targetHeadingDeg: Math.round(track.headingDeg * 10) / 10,
        groundSpeedKt,
        targetSpeedKt: groundSpeedKt,
        flightLevel,
        targetFlightLevel: flightLevel,
        verticalRateFpm: verticalTrend === "level" ? 0 : verticalRateFpm,
        verticalTrend,
        directFix: null,
        history: track.history.map((pt) => ({ lat: pt.lat, lon: pt.lon })),
      });
    }
    return result;
  }

  applyClearance(cmd: ClearanceCommand): ClearanceResult {
    return {
      callsign: cmd.callsign.trim() ? cmd.callsign.trim().toUpperCase() : null,
      accepted: false,
      pilotText: "ADS-B live monitoring mode — clearances disabled",
    };
  }

  #reconcileStates(states: readonly OpenSkyStateVector[]): number {
    const centerLat = (this.#definition.bounds.lamin +
      this.#definition.bounds.lamax) / 2;
    const centerLon = (this.#definition.bounds.lomin +
      this.#definition.bounds.lomax) / 2;

    const airborne = states.filter((row) => {
      const lon = row[5];
      const lat = row[6];
      const onGround = row[8];
      return lon !== null && lat !== null && !onGround;
    });

    // If very dense traffic, keep the closest MAX_TRACKED_AIRCRAFT to sector center
    if (airborne.length > MAX_TRACKED_AIRCRAFT) {
      airborne.sort((a, b) => {
        const da = Math.hypot((a[6] ?? 0) - centerLat, (a[5] ?? 0) - centerLon);
        const db = Math.hypot((b[6] ?? 0) - centerLat, (b[5] ?? 0) - centerLon);
        return da - db;
      });
      airborne.length = MAX_TRACKED_AIRCRAFT;
    }

    const seenIcao = new Set<string>();

    for (const row of airborne) {
      const icao24 = row[0].trim().toLowerCase();
      const rawCs = row[1]?.trim().toUpperCase();
      const callsign = rawCs && rawCs.length > 0 ? rawCs : icao24.toUpperCase();
      const originCountry = row[2] ?? "";
      const lon = row[5]!;
      const lat = row[6]!;
      const altM = row[7] ?? row[13] ?? 0;
      const velMps = row[9] ?? 0;
      const headingDeg = normalizeHeadingDeg(row[10] ?? 0);
      const vrMps = row[11] ?? 0;
      const squawk = row[14]?.trim() || null;

      seenIcao.add(icao24);
      const existing = this.#tracks.get(icao24);
      if (existing) {
        existing.callsign = callsign;
        existing.originCountry = originCountry;
        existing.squawk = squawk;
        existing.lat = lat;
        existing.lon = lon;
        existing.altitudeMeters = Math.max(0, altM);
        existing.velocityMps = Math.max(0, velMps);
        existing.headingDeg = headingDeg;
        existing.verticalRateMps = vrMps;
        existing.missedPolls = 0;
      } else {
        this.#tracks.set(icao24, {
          icao24,
          callsign,
          originCountry,
          squawk,
          lat,
          lon,
          altitudeMeters: Math.max(0, altM),
          velocityMps: Math.max(0, velMps),
          headingDeg,
          verticalRateMps: vrMps,
          history: seedHistoryForLiveTrack(lat, lon, headingDeg, velMps),
          missedPolls: 0,
        });
      }
    }

    // Prune tracks missing for MAX_MISSED_POLLS consecutive polls
    for (const [icao, track] of this.#tracks) {
      if (!seenIcao.has(icao)) {
        track.missedPolls++;
        if (track.missedPolls >= MAX_MISSED_POLLS) {
          this.#tracks.delete(icao);
        }
      }
    }

    return this.#tracks.size;
  }

  #scheduleNextPoll(delayMs: number): void {
    this.#clearPollTimer();
    if (!this.#running || this.#disposed) return;
    this.#pollTimer = globalThis.setTimeout(async () => {
      if (!this.#running || this.#disposed) return;
      await this.pollNow();
      if (this.#running && !this.#disposed) {
        this.#scheduleNextPoll(this.#nextDelayMs());
      }
    }, delayMs);
  }

  #nextDelayMs(): number {
    if (this.#consecutiveFailures <= 0) {
      return this.#basePollMs;
    }
    // Exponential backoff capped at 120s on HTTP 429 or transient network errors
    const factor = Math.min(12, Math.pow(2, this.#consecutiveFailures));
    return Math.min(120_000, this.#basePollMs * factor);
  }

  async #buildAuthHeaders(signal: AbortSignal): Promise<HeadersInit> {
    const headers: Record<string, string> = {
      accept: "application/json",
    };

    // Optional OpenSky OAuth2 client credentials flow
    const clientId = readEnvSafe("OPENSKY_CLIENT_ID");
    const clientSecret = readEnvSafe("OPENSKY_CLIENT_SECRET");
    if (clientId && clientSecret) {
      const now = Date.now();
      if (
        this.#cachedOAuthToken &&
        this.#cachedOAuthToken.expiresAt > now + 30_000
      ) {
        headers.authorization = `Bearer ${this.#cachedOAuthToken.token}`;
        return headers;
      }
      try {
        const body = new URLSearchParams({
          grant_type: "client_credentials",
          client_id: clientId,
          client_secret: clientSecret,
        });
        const tokenRes = await this.#fetchFn(OPENSKY_TOKEN_URL, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body,
          signal,
        });
        if (tokenRes.ok) {
          const json = (await tokenRes.json()) as {
            access_token?: string;
            expires_in?: number;
          };
          if (json.access_token) {
            const ttlMs = (json.expires_in ?? 1800) * 1000;
            this.#cachedOAuthToken = {
              token: json.access_token,
              expiresAt: now + ttlMs,
            };
            headers.authorization = `Bearer ${json.access_token}`;
            return headers;
          }
        }
      } catch {
        // Fall back to anonymous request if OAuth token fetch fails
      }
    }

    // Optional legacy Basic Auth credentials
    const user = readEnvSafe("OPENSKY_USERNAME");
    const pass = readEnvSafe("OPENSKY_PASSWORD");
    if (user && pass) {
      headers.authorization = `Basic ${btoa(`${user}:${pass}`)}`;
    }

    return headers;
  }

  #clearPollTimer(): void {
    if (this.#pollTimer !== undefined) {
      globalThis.clearTimeout(this.#pollTimer);
      this.#pollTimer = undefined;
    }
  }

  #abortActiveFetch(): void {
    if (this.#activeAbort) {
      this.#activeAbort.abort();
      this.#activeAbort = null;
    }
  }
}
