import { type LatLonDeg, latLonDeg, type WorldXY, worldXY } from "../types.ts";

/** WGS84 equatorial semi-major axis in meters (Thesis Fig. 3). */
export const WGS84_SEMI_MAJOR_AXIS_M = 6_378_137;

/** Exact ICAO nautical mile definition in meters. */
export const NAUTICAL_MILE_METERS = 1_852;

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const POLE_EPSILON = 1e-12;
const ANTIPODE_EPSILON = 1e-12;

export interface StereographicOptions {
  /** Tangent point latitude in decimal degrees (phi_1). */
  readonly centerLatDeg: number;
  /** Tangent point longitude in decimal degrees (lambda_0). */
  readonly centerLonDeg: number;
  /** Sphere radius R (defaults to WGS84 semi-major axis in meters; use 1 for unit-sphere Snyder tests). */
  readonly radius?: number;
  /** Central scale factor k_0 (defaults to 1). */
  readonly scaleFactor?: number;
}

function normalizeZero(n: number): number {
  return n === 0 ? 0 : n;
}

function clampUnit(n: number): number {
  if (n > 1) return 1;
  if (n < -1) return -1;
  return n;
}

function normalizeLonDeg(lonDeg: number): number {
  let lon = ((lonDeg + 180) % 360 + 360) % 360 - 180;
  if (lon === -180 && lonDeg > 0) {
    lon = 180;
  }
  return normalizeZero(lon);
}

/**
 * Spherical conformal stereographic projection (Thesis Ch. 3.1.1, Eqs. 1-3; Snyder 1987, pp. 155-158).
 */
export class StereographicProjection {
  readonly #centerLatDeg: number;
  readonly #centerLonDeg: number;
  readonly #centerLatRad: number;
  readonly #centerLonRad: number;
  readonly #sinPhi1: number;
  readonly #cosPhi1: number;
  readonly #radius: number;
  readonly #k0: number;

  constructor(options: StereographicOptions) {
    const radius = options.radius ?? WGS84_SEMI_MAJOR_AXIS_M;
    const scaleFactor = options.scaleFactor ?? 1;

    if (
      !Number.isFinite(options.centerLatDeg) || options.centerLatDeg < -90 ||
      options.centerLatDeg > 90
    ) {
      throw new RangeError(`Invalid centerLatDeg: ${options.centerLatDeg}`);
    }
    if (
      !Number.isFinite(options.centerLonDeg) || options.centerLonDeg < -180 ||
      options.centerLonDeg > 180
    ) {
      throw new RangeError(`Invalid centerLonDeg: ${options.centerLonDeg}`);
    }
    if (!Number.isFinite(radius) || radius <= 0) {
      throw new RangeError(`Invalid sphere radius: ${radius}`);
    }
    if (!Number.isFinite(scaleFactor) || scaleFactor <= 0) {
      throw new RangeError(`Invalid scaleFactor: ${scaleFactor}`);
    }

    this.#centerLatDeg = options.centerLatDeg;
    this.#centerLonDeg = options.centerLonDeg;
    this.#centerLatRad = options.centerLatDeg * DEG_TO_RAD;
    this.#centerLonRad = options.centerLonDeg * DEG_TO_RAD;
    this.#sinPhi1 = Math.sin(this.#centerLatRad);
    this.#cosPhi1 = Math.cos(this.#centerLatRad);
    this.#radius = radius;
    this.#k0 = scaleFactor;
  }

  get center(): LatLonDeg {
    return latLonDeg(this.#centerLatDeg, this.#centerLonDeg);
  }

  get radius(): number {
    return this.#radius;
  }

  get scaleFactor(): number {
    return this.#k0;
  }

  /**
   * Forward spherical stereographic projection: (lat, lon) -> (x, y).
   * Thesis Eqs. 1-3:
   *   k = 2*k0 / [1 + sin(phi1)*sin(phi) + cos(phi1)*cos(phi)*cos(lambda - lambda0)]
   *   x = R * k * cos(phi) * sin(lambda - lambda0)
   *   y = R * k * [cos(phi1)*sin(phi) - sin(phi1)*cos(phi)*cos(lambda - lambda0)]
   */
  toCartesian(latDeg: number, lonDeg: number): WorldXY {
    const phi = latDeg * DEG_TO_RAD;
    const dLambda = (lonDeg - this.#centerLonDeg) * DEG_TO_RAD;

    const sinPhi = Math.sin(phi);
    const cosPhi = Math.cos(phi);
    const sinDL = Math.sin(dLambda);
    const cosDL = Math.cos(dLambda);

    const denom = 1 + this.#sinPhi1 * sinPhi + this.#cosPhi1 * cosPhi * cosDL;
    if (Math.abs(denom) < ANTIPODE_EPSILON) {
      throw new RangeError(
        `Coordinate (${latDeg}, ${lonDeg}) is antipodal to projection center (${this.#centerLatDeg}, ${this.#centerLonDeg})`,
      );
    }

    const k = (2 * this.#k0) / denom;
    const x = this.#radius * k * cosPhi * sinDL;
    const y = this.#radius * k *
      (this.#cosPhi1 * sinPhi - this.#sinPhi1 * cosPhi * cosDL);

    return worldXY(normalizeZero(x), normalizeZero(y));
  }

  /** Convenience overload taking a LatLonDeg object. */
  project(geo: LatLonDeg): WorldXY {
    return this.toCartesian(geo.lat, geo.lon);
  }

  /**
   * Inverse spherical stereographic projection: (x, y) -> (lat, lon) (Snyder 1987, p. 157).
   */
  toGeo(x: number, y: number): LatLonDeg {
    const rho = Math.hypot(x, y);
    if (rho < POLE_EPSILON) {
      return this.center;
    }

    const c = 2 * Math.atan(rho / (2 * this.#radius * this.#k0));
    const sinC = Math.sin(c);
    const cosC = Math.cos(c);

    const sinPhi = clampUnit(
      cosC * this.#sinPhi1 + (y * sinC * this.#cosPhi1) / rho,
    );
    const phi = Math.asin(sinPhi);

    let lambda: number;
    if (Math.abs(this.#centerLatRad - Math.PI / 2) < POLE_EPSILON) {
      lambda = this.#centerLonRad + Math.atan2(x, -y);
    } else if (Math.abs(this.#centerLatRad + Math.PI / 2) < POLE_EPSILON) {
      lambda = this.#centerLonRad + Math.atan2(x, y);
    } else {
      lambda = this.#centerLonRad +
        Math.atan2(
          x * sinC,
          rho * this.#cosPhi1 * cosC - y * this.#sinPhi1 * sinC,
        );
    }

    return latLonDeg(
      normalizeZero(phi * RAD_TO_DEG),
      normalizeLonDeg(lambda * RAD_TO_DEG),
    );
  }

  /** Convenience overload taking a WorldXY object. */
  unproject(point: WorldXY): LatLonDeg {
    return this.toGeo(point.x, point.y);
  }
}
