import type { ThemeMode } from "../../shared/types.ts";

/** Canvas color palette matching Thesis Figs. 37 (Dark/Negative) & 39 (Daylight/Positive). */
export interface RadarTheme {
  readonly mode: ThemeMode;
  readonly canvasBg: string;
  readonly mapLine: string;
  readonly sectorPolygon: string;
  readonly fixSymbol: string;
  readonly airportSymbol: string;
  readonly runway: string;
  readonly navaidSymbol: string;
  readonly airspaceRing: string;
  readonly mapLabel: string;
  readonly aircraftInBand: string;
  readonly aircraftDimmed: string;
  readonly aircraftHovered: string;
  readonly clockText: string;
  readonly bannerBg: string;
  readonly bannerBorder: string;
  readonly bannerText: string;
  readonly indicatorIdle: string;
  readonly indicatorPtt: string;
  readonly indicatorTts: string;
}

export const DARK_THEME: RadarTheme = {
  mode: "dark",
  canvasBg: "#07223d",
  mapLine: "#2d587c",
  sectorPolygon: "#4f7744",
  fixSymbol: "#6ea0c8",
  airportSymbol: "#7aa2c4",
  runway: "#a0b8d0",
  navaidSymbol: "#8fa8c8",
  airspaceRing: "#6a8a5e",
  mapLabel: "#7ea1be",
  aircraftInBand: "#4ec3ff",
  aircraftDimmed: "rgba(78, 195, 255, 0.35)",
  aircraftHovered: "#ffd166",
  clockText: "#c8d8e8",
  bannerBg: "rgba(7, 34, 61, 0.9)",
  bannerBorder: "#4ec3ff",
  bannerText: "#e6f1ff",
  indicatorIdle: "#3b5268",
  indicatorPtt: "#e63946",
  indicatorTts: "#2ec4b6",
};

export const DAYLIGHT_THEME: RadarTheme = {
  mode: "daylight",
  canvasBg: "#eaf1f8",
  mapLine: "#9ab3ca",
  sectorPolygon: "#548257",
  fixSymbol: "#446e92",
  airportSymbol: "#335c81",
  runway: "#334e68",
  navaidSymbol: "#496d8d",
  airspaceRing: "#5a8460",
  mapLabel: "#4a6580",
  aircraftInBand: "#0369a1",
  aircraftDimmed: "rgba(3, 105, 161, 0.32)",
  aircraftHovered: "#d97706",
  clockText: "#0f2942",
  bannerBg: "rgba(234, 241, 248, 0.94)",
  bannerBorder: "#0284c7",
  bannerText: "#0d2238",
  indicatorIdle: "#9db3c8",
  indicatorPtt: "#dc2626",
  indicatorTts: "#16a34a",
};

export function getRadarTheme(mode: ThemeMode): RadarTheme {
  return mode === "daylight" ? DAYLIGHT_THEME : DARK_THEME;
}

/**
 * Resolve an element's stroke/fill color.
 * In Dark mode, honors explicit XML element colors; in Daylight mode, maps to the
 * high-contrast cool daylight palette so bright dark-mode colors never wash out.
 */
export function resolveMapColor(
  theme: RadarTheme,
  xmlColor: string | undefined,
  themeFallback: string,
): string {
  if (theme.mode === "daylight") {
    return themeFallback;
  }
  return xmlColor ?? themeFallback;
}
