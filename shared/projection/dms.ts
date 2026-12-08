import { type LatLonDeg, latLonDeg } from "../types.ts";

/** Structured error thrown when a sexagesimal DMS coordinate string is invalid. */
export class CoordinateParseError extends Error {
  readonly input: string;

  constructor(message: string, input: string) {
    super(message);
    this.name = "CoordinateParseError";
    this.input = input;
  }
}

export interface ParsedDmsComponent {
  readonly value: number;
  readonly axis: "lat" | "lon";
}

const SINGLE_DMS_RE =
  /^([NSEW])\s*(\d{1,3})\s+(\d{1,2})\s+(\d{1,2}(?:\.\d+)?)$/i;

const PAIR_DMS_RE =
  /^([NS]\s*\d{1,3}\s+\d{1,2}\s+\d{1,2}(?:\.\d+)?)\s+([EW]\s*\d{1,3}\s+\d{1,2}\s+\d{1,2}(?:\.\d+)?)$/i;

/**
 * Parse a single sexagesimal DMS coordinate such as `"N48 11 13.00"` or `"W151 12 33.50"`.
 * Formula (Thesis Ch. 4.1, Fig. 6):
 *   decimal = sign * (deg + min / 60 + sec / 3600)
 */
export function parseDmsSingle(
  input: string,
  expectedAxis?: "lat" | "lon",
): ParsedDmsComponent {
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    throw new CoordinateParseError("Empty DMS coordinate string", input);
  }

  const match = SINGLE_DMS_RE.exec(trimmed);
  if (!match) {
    throw new CoordinateParseError(
      `Invalid DMS coordinate format: "${trimmed}"`,
      input,
    );
  }

  const hemisphere = match[1].toUpperCase();
  const deg = Number(match[2]);
  const min = Number(match[3]);
  const sec = Number(match[4]);

  const axis: "lat" | "lon" = hemisphere === "N" || hemisphere === "S"
    ? "lat"
    : "lon";
  if (expectedAxis && axis !== expectedAxis) {
    throw new CoordinateParseError(
      `Expected ${expectedAxis} hemisphere but got "${hemisphere}" in "${trimmed}"`,
      input,
    );
  }

  if (
    !Number.isInteger(deg) || !Number.isInteger(min) || !Number.isFinite(sec)
  ) {
    throw new CoordinateParseError(
      `Non-numeric DMS component in "${trimmed}"`,
      input,
    );
  }

  if (min < 0 || min >= 60) {
    throw new CoordinateParseError(
      `DMS minutes out of range [0, 60): ${min} in "${trimmed}"`,
      input,
    );
  }

  if (sec < 0 || sec >= 60) {
    throw new CoordinateParseError(
      `DMS seconds out of range [0, 60): ${sec} in "${trimmed}"`,
      input,
    );
  }

  const maxDeg = axis === "lat" ? 90 : 180;
  const magnitude = deg + min / 60 + sec / 3600;
  if (magnitude > maxDeg) {
    throw new CoordinateParseError(
      `DMS ${axis} magnitude ${
        magnitude.toFixed(6)
      } exceeds maximum ${maxDeg}° in "${trimmed}"`,
      input,
    );
  }

  const sign = hemisphere === "S" || hemisphere === "W" ? -1 : 1;
  const signed = sign * magnitude;
  return {
    value: signed === 0 ? 0 : signed,
    axis,
  };
}

/** Parse a latitude DMS string (N/S), returning signed decimal degrees in [-90, 90]. */
export function parseDmsLat(input: string): number {
  return parseDmsSingle(input, "lat").value;
}

/** Parse a longitude DMS string (E/W), returning signed decimal degrees in [-180, 180]. */
export function parseDmsLon(input: string): number {
  return parseDmsSingle(input, "lon").value;
}

/**
 * Parse a combined latitude + longitude DMS pair such as `"N48 11 13.00 E012 20 20.00"`.
 */
export function parseDmsPair(input: string): LatLonDeg {
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    throw new CoordinateParseError("Empty DMS coordinate pair", input);
  }

  const match = PAIR_DMS_RE.exec(trimmed);
  if (!match) {
    throw new CoordinateParseError(
      `Invalid DMS coordinate pair format: "${trimmed}"`,
      input,
    );
  }

  const lat = parseDmsLat(match[1]);
  const lon = parseDmsLon(match[2]);
  return latLonDeg(lat, lon);
}
