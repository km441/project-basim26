/**
 * Core shared domain types for the Web-Based ATC Synthetic Radar Display.
 * Strictly erasable TypeScript (no enums, namespaces, or parameter properties).
 */

/** Geographic coordinate in signed decimal degrees (WGS84 / spherical). */
export interface LatLonDeg {
  readonly lat: number;
  readonly lon: number;
}

/** Projected Cartesian world coordinate in meters (or unit-sphere units). */
export interface WorldXY {
  readonly x: number;
  readonly y: number;
}

/** Screen-space CSS pixel coordinate on the radar canvas (origin top-left, +j down). */
export interface CanvasIJ {
  readonly i: number;
  readonly j: number;
}

/** Generic 2D point in screen or Cartesian space. */
export interface Point2D {
  readonly x: number;
  readonly y: number;
}

/** Axis-aligned bounding box in screen CSS pixels. */
export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Line segment between two 2D points. */
export interface LineSegment {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

/** Axis-aligned visible world bounding box in meters. */
export interface WorldBounds {
  readonly left: number;
  readonly right: number;
  readonly bottom: number;
  readonly top: number;
}

export function latLonDeg(lat: number, lon: number): LatLonDeg {
  return { lat, lon };
}

export function worldXY(x: number, y: number): WorldXY {
  return { x, y };
}

export function canvasIJ(i: number, j: number): CanvasIJ {
  return { i, j };
}

// ---------------------------------------------------------------------------
// Map AST Types (Phase 2+)
// ---------------------------------------------------------------------------

export type LineStyle = "solid" | "dashed" | "dotted";

export type NavaidType = "VOR" | "NDB" | "DME" | "TACAN" | "VORDME";

export interface MapPolygonElement {
  readonly kind: "polygon";
  readonly id: string;
  readonly label?: string;
  readonly color?: string;
  readonly lineStyle: LineStyle;
  readonly closed: boolean;
  readonly points: readonly WorldXY[];
}

export interface MapLineElement {
  readonly kind: "line";
  readonly id: string;
  readonly label?: string;
  readonly color?: string;
  readonly lineStyle: LineStyle;
  readonly points: readonly WorldXY[];
}

export interface MapFixElement {
  readonly kind: "fix";
  readonly id: string;
  readonly name: string;
  readonly geo: LatLonDeg;
  readonly pos: WorldXY;
  readonly color?: string;
}

export interface MapAirportElement {
  readonly kind: "airport";
  readonly id: string;
  readonly name: string;
  readonly geo: LatLonDeg;
  readonly pos: WorldXY;
  readonly color?: string;
}

export interface MapRunwayElement {
  readonly kind: "runway";
  readonly id: string;
  readonly label: string;
  readonly start: WorldXY;
  readonly end: WorldXY;
  readonly color?: string;
}

export interface MapNavaidElement {
  readonly kind: "navaid";
  readonly id: string;
  readonly navaidType: NavaidType;
  readonly name: string;
  readonly geo: LatLonDeg;
  readonly pos: WorldXY;
  readonly color?: string;
}

export interface MapCircleElement {
  readonly kind: "circle";
  readonly id: string;
  readonly label?: string;
  readonly center: WorldXY;
  readonly radiusMeters: number;
  readonly color?: string;
  readonly lineStyle: LineStyle;
}

export interface MapArcElement {
  readonly kind: "arc";
  readonly id: string;
  readonly label?: string;
  readonly center: WorldXY;
  readonly radiusMeters: number;
  readonly startDeg: number;
  readonly endDeg: number;
  readonly color?: string;
  readonly lineStyle: LineStyle;
}

export type MapElement =
  | MapPolygonElement
  | MapLineElement
  | MapFixElement
  | MapAirportElement
  | MapRunwayElement
  | MapNavaidElement
  | MapCircleElement
  | MapArcElement;

export interface MapLayer {
  readonly id: string;
  readonly name: string;
  readonly defaultVisible: boolean;
  readonly elements: readonly MapElement[];
}

export interface MapProjectionMeta {
  readonly center: LatLonDeg;
  readonly initialSpanMeters: number;
}

export interface ParsedMap {
  readonly id: string;
  readonly name: string;
  readonly projection: MapProjectionMeta;
  readonly layers: readonly MapLayer[];
  readonly layersById: Readonly<Record<string, MapLayer>>;
  readonly fixesById: Readonly<Record<string, MapFixElement>>;
}

// ---------------------------------------------------------------------------
// Simulation, Aircraft & Configuration Types (Phases 2-5)
// ---------------------------------------------------------------------------

export type VerticalTrend = "climbing" | "descending" | "level";

export interface AircraftState {
  readonly callsign: string;
  readonly spokenCallsign: string;
  readonly type: string;
  readonly destination: string;
  readonly sector: string;
  readonly lat: number;
  readonly lon: number;
  readonly headingDeg: number;
  readonly targetHeadingDeg: number;
  readonly groundSpeedKt: number;
  readonly targetSpeedKt: number;
  readonly flightLevel: number;
  readonly targetFlightLevel: number;
  readonly verticalRateFpm: number;
  readonly verticalTrend: VerticalTrend;
  readonly directFix: string | null;
  readonly identified?: boolean;
  readonly history: readonly LatLonDeg[];
}

export type ExerciseKind = "kinematic" | "adsb-replay" | "adsb-live";

export interface LevelBand {
  readonly lowFL: number;
  readonly highFL: number;
}

export interface ExerciseSummary {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly kind: ExerciseKind;
  readonly mapId: string;
  readonly defaultVoiceModel: string;
  readonly defaultLevelBand: LevelBand;
}

export type SimState =
  | "disconnected"
  | "connecting"
  | "connected"
  | "loading"
  | "ready"
  | "running"
  | "paused"
  | "terminated";

export type ThemeMode = "dark" | "daylight";

export type ThemePreference = "system" | ThemeMode;

/** Resolve a user theme preference against the OS `prefers-color-scheme` state. */
export function resolveThemeMode(
  preference: ThemePreference,
  systemPrefersDark: boolean,
): ThemeMode {
  if (preference === "system") {
    return systemPrefersDark ? "dark" : "daylight";
  }
  return preference;
}

/**
 * Advance the manual theme override toggle cleanly across all 3 states
 * (`system`, `daylight`, `dark`) such that clicking from `system` always
 * switches immediately to the opposite visual mode.
 */
export function nextThemePreference(
  current: ThemePreference,
  systemPrefersDark: boolean,
): ThemePreference {
  if (current === "system") {
    return systemPrefersDark ? "daylight" : "dark";
  }
  if (current === "daylight") {
    return systemPrefersDark ? "dark" : "system";
  }
  return systemPrefersDark ? "system" : "daylight";
}

export type SttEngine = "browser" | "ai-audio";

export interface AiBackendInfo {
  readonly available: boolean;
  readonly audioCapable: boolean;
  readonly model: string | null;
  readonly mode: "hybrid" | "fallback" | "always" | "deterministic";
  readonly strictIcao: boolean;
}

export interface ViewportSnapshot {
  readonly centerX: number;
  readonly centerY: number;
  readonly scale: number;
}

export interface MapUserConfig {
  readonly visibleLayers?: readonly string[];
  readonly viewport?: ViewportSnapshot;
}

export const DEFAULT_PTT_RELEASE_DELAY_MS = 100;
export const MIN_PTT_RELEASE_DELAY_MS = 0;
export const MAX_PTT_RELEASE_DELAY_MS = 2000;

export function normalizePttReleaseDelayMs(
  value: unknown,
  fallback = DEFAULT_PTT_RELEASE_DELAY_MS,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  const rounded = Math.round(value);
  return Math.max(
    MIN_PTT_RELEASE_DELAY_MS,
    Math.min(MAX_PTT_RELEASE_DELAY_MS, rounded),
  );
}

export interface ClientConfig {
  readonly lastExerciseId: string;
  readonly voiceModel: string;
  readonly sttEngine: SttEngine;
  readonly advancedConversationTracking: boolean;
  readonly radioChatOpen: boolean;
  readonly theme: ThemePreference;
  readonly showSpeedVector: boolean;
  readonly showDescriptions: boolean;
  readonly levelBand: LevelBand;
  readonly maps: Readonly<Record<string, MapUserConfig>>;
}

export interface ServerDefaults {
  readonly defaultExerciseId: string;
  readonly defaultVoiceModel: string;
  readonly messageLineTimeoutMs: number;
  readonly radarTickIntervalMs: number;
  readonly pttReleaseDelayMs?: number;
  readonly aiBackend?: AiBackendInfo;
}
