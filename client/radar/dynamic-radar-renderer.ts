import { clipLeaderLine, snapPixel } from "../../shared/geometry.ts";
import {
  NAUTICAL_MILE_METERS,
  type StereographicProjection,
} from "../../shared/projection/stereographic.ts";
import type { AircraftState, LevelBand, Rect } from "../../shared/types.ts";
import type { HitRegistry } from "./hit-registry.ts";
import type { RadarTheme } from "./themes.ts";
import type { RadarViewport } from "./viewport.ts";

export interface LabelOffset {
  readonly dx: number;
  readonly dy: number;
}

export interface DynamicRadarRenderState {
  readonly projection: StereographicProjection | null;
  readonly aircraft: readonly AircraftState[];
  readonly labelOffsets: ReadonlyMap<string, LabelOffset>;
  readonly hoveredCallsign: string | null;
  readonly draggedCallsign: string | null;
  readonly showSpeedVector: boolean;
  readonly levelBand: LevelBand;
  readonly theme: RadarTheme;
  readonly dpr: number;
  readonly showClock: boolean;
  readonly simTimeSec: number;
  readonly speed: number;
  readonly pttActive: boolean;
  readonly ttsActive: boolean;
  readonly bannerText: string | null;
  /** Safe vertical inset (CSS px) below floating top chrome (0 in Maximize mode). */
  readonly hudTopInset?: number;
  /** Safe vertical inset (CSS px) above floating bottom chrome (0 in Maximize mode). */
  readonly hudBottomInset?: number;
}

export const DEFAULT_LABEL_OFFSET: LabelOffset = { dx: 28, dy: -46 };

const DEG_TO_RAD = Math.PI / 180;
const LABEL_FONT =
  "11px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
const CLOCK_FONT =
  "600 13px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
const HUD_FONT =
  "600 10px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
const BANNER_FONT =
  "600 15px system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
const LINE_HEIGHT = 13;
const LABEL_PAD = 4;
const HEAD_HALF = 3;

export function formatSimClock(simTimeSec: number): string {
  const total = Math.max(0, Math.floor(simTimeSec));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${
    String(secs).padStart(2, "0")
  }`;
}

export function formatAircraftLabelLines(
  ac: AircraftState,
): readonly [string, string, string] {
  const gsTens = String(Math.round(ac.groundSpeedKt / 10)).padStart(2, "0");
  const line1 = `${ac.callsign} ${gsTens}`;

  const fl = String(ac.flightLevel).padStart(3, "0");
  const trend = ac.verticalTrend === "climbing"
    ? "↑"
    : ac.verticalTrend === "descending"
    ? "↓"
    : "";
  const roc = trend && ac.verticalRateFpm > 0
    ? ` ${Math.round(ac.verticalRateFpm / 100)}`
    : "";
  const line2 = `${fl}${trend}${roc}`;

  const dest = ac.destination || ac.sector;
  const line3 = `${ac.type} ${dest}`.trim();
  return [line1, line2, line3];
}

/**
 * Renders the top transparent dynamic `<canvas>` (`#radar-canvas`) including aircraft targets,
 * 4-dot history trails, 1-min speed vectors, 3-line labels, clipped leader lines,
 * simulation clock, PTT/TTS indicator squares, and transient banners (Thesis Ch. 10.5).
 */
export class DynamicRadarRenderer {
  readonly #ctx: CanvasRenderingContext2D;
  readonly #hitRegistry: HitRegistry;
  #renderCount = 0;

  constructor(ctx: CanvasRenderingContext2D, hitRegistry: HitRegistry) {
    this.#ctx = ctx;
    this.#hitRegistry = hitRegistry;
  }

  get renderCount(): number {
    return this.#renderCount;
  }

  clear(viewport: RadarViewport): void {
    this.#hitRegistry.clear();
    this.#ctx.clearRect(0, 0, viewport.cssWidth, viewport.cssHeight);
  }

  render(viewport: RadarViewport, state: DynamicRadarRenderState): void {
    this.#renderCount++;
    const ctx = this.#ctx;
    ctx.clearRect(0, 0, viewport.cssWidth, viewport.cssHeight);
    this.#hitRegistry.clear();

    const { projection, aircraft, theme, dpr } = state;

    if (projection && aircraft.length > 0) {
      const sorted = this.#hitRegistry.sortForRender(aircraft);
      for (const ac of sorted) {
        this.#drawAircraft(ac, projection, viewport, state);
      }
    }

    const topInset = Math.max(0, state.hudTopInset ?? 0);
    const bottomInset = Math.max(0, state.hudBottomInset ?? 0);

    // Bottom-left simulation clock (Req. 16)
    if (state.showClock) {
      this.#drawClock(
        viewport,
        state.simTimeSec,
        state.speed,
        theme,
        bottomInset,
      );
    }

    // Bottom-right PTT / TTS indicator squares (Req. 14-15)
    this.#drawAudioIndicators(
      viewport,
      state.pttActive,
      state.ttsActive,
      theme,
      dpr,
      bottomInset,
    );

    // Prominent transient canvas status banner (Req. 5, 13)
    if (state.bannerText) {
      this.#drawBanner(viewport, state.bannerText, theme, topInset);
    }
  }

  #drawAircraft(
    ac: AircraftState,
    projection: StereographicProjection,
    viewport: RadarViewport,
    state: DynamicRadarRenderState,
  ): void {
    const ctx = this.#ctx;
    const {
      labelOffsets,
      hoveredCallsign,
      draggedCallsign,
      showSpeedVector,
      levelBand,
      theme,
      dpr,
    } = state;

    const world = projection.toCartesian(ac.lat, ac.lon);
    const headPx = viewport.worldToCanvas(world);
    const hx = headPx.i;
    const hy = headPx.j;

    // Cull targets far outside the visible viewport
    if (
      hx < -160 ||
      hx > viewport.cssWidth + 160 ||
      hy < -160 ||
      hy > viewport.cssHeight + 160
    ) {
      return;
    }

    const isHighlighted = ac.callsign === hoveredCallsign ||
      ac.callsign === draggedCallsign;
    const inBand = ac.flightLevel >= levelBand.lowFL &&
      ac.flightLevel <= levelBand.highFL;
    const color = isHighlighted
      ? theme.aircraftHovered
      : inBand
      ? theme.aircraftInBand
      : theme.aircraftDimmed;

    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = isHighlighted ? 1.5 : 1.1;

    // 1. History trail (4 previous sweep dots, Req. 19)
    for (let idx = 0; idx < ac.history.length; idx++) {
      const hpt = ac.history[idx];
      const hw = projection.toCartesian(hpt.lat, hpt.lon);
      const hpx = viewport.worldToCanvas(hw);
      const fade = Math.max(0.35, 1 - idx * 0.16);
      ctx.globalAlpha = fade;
      ctx.fillRect(
        snapPixel(hpx.i - 1.5, dpr),
        snapPixel(hpx.j - 1.5, dpr),
        3,
        3,
      );
    }
    ctx.globalAlpha = 1;

    // 2. 1-minute speed vector (Req. 18, 29)
    if (showSpeedVector && ac.groundSpeedKt > 0) {
      const dist1MinM = (ac.groundSpeedKt * NAUTICAL_MILE_METERS) / 60;
      const rad = ac.headingDeg * DEG_TO_RAD;
      const tipPx = viewport.worldXYToCanvas(
        world.x + Math.sin(rad) * dist1MinM,
        world.y + Math.cos(rad) * dist1MinM,
      );
      ctx.beginPath();
      ctx.moveTo(hx, hy);
      ctx.lineTo(tipPx.i, tipPx.j);
      ctx.stroke();
    }

    // 3. Head symbol ("Kopfsymbol", 6x6 square centered on target, Req. 17)
    const sx = snapPixel(hx - HEAD_HALF, dpr);
    const sy = snapPixel(hy - HEAD_HALF, dpr);
    ctx.strokeRect(sx, sy, HEAD_HALF * 2, HEAD_HALF * 2);
    ctx.fillRect(hx - 1, hy - 1, 2, 2);

    // 4. 3-line monospace aircraft label (Req. 20, Figs. 32 & 39)
    ctx.font = LABEL_FONT;
    ctx.textBaseline = "top";
    ctx.textAlign = "left";

    const lines = formatAircraftLabelLines(ac);
    let maxTextWidth = 0;
    for (const line of lines) {
      const w = ctx.measureText(line).width;
      if (w > maxTextWidth) maxTextWidth = w;
    }

    const offset = labelOffsets.get(ac.callsign) ?? DEFAULT_LABEL_OFFSET;
    const labelRect: Rect = {
      x: Math.round(hx + offset.dx),
      y: Math.round(hy + offset.dy),
      width: Math.ceil(maxTextWidth) + LABEL_PAD * 2,
      height: lines.length * LINE_HEIGHT + LABEL_PAD * 2 - 2,
    };

    // 5. Clipped Leader Line stopping at bounding-box perimeter (Req. 21, Fig. 33)
    const leader = clipLeaderLine(hx, hy, labelRect);
    if (leader) {
      ctx.beginPath();
      ctx.moveTo(leader.x1, leader.y1);
      ctx.lineTo(leader.x2, leader.y2);
      ctx.stroke();
    }

    // Subtle highlight box on hover / drag (Req. 22)
    if (isHighlighted) {
      ctx.save();
      ctx.fillStyle = theme.bannerBg;
      ctx.fillRect(
        labelRect.x,
        labelRect.y,
        labelRect.width,
        labelRect.height,
      );
      ctx.strokeStyle = theme.aircraftHovered;
      ctx.lineWidth = 1;
      ctx.strokeRect(
        snapPixel(labelRect.x, dpr),
        snapPixel(labelRect.y, dpr),
        labelRect.width,
        labelRect.height,
      );
      ctx.restore();
    }

    // Draw label text lines
    ctx.fillStyle = color;
    for (let i = 0; i < lines.length; i++) {
      ctx.fillText(
        lines[i],
        labelRect.x + LABEL_PAD,
        labelRect.y + LABEL_PAD + i * LINE_HEIGHT,
      );
    }

    const headRect: Rect = {
      x: hx - HEAD_HALF - 2,
      y: hy - HEAD_HALF - 2,
      width: (HEAD_HALF + 2) * 2,
      height: (HEAD_HALF + 2) * 2,
    };

    this.#hitRegistry.register({
      callsign: ac.callsign,
      labelRect,
      headRect,
    });

    ctx.restore();
  }

  #drawClock(
    viewport: RadarViewport,
    simTimeSec: number,
    speed: number,
    theme: RadarTheme,
    bottomInset: number,
  ): void {
    const ctx = this.#ctx;
    ctx.save();
    ctx.font = CLOCK_FONT;
    ctx.textBaseline = "bottom";
    ctx.textAlign = "left";
    ctx.fillStyle = theme.clockText;
    const suffix = speed > 1 ? `  [${speed}x]` : "";
    ctx.fillText(
      `${formatSimClock(simTimeSec)}${suffix}`,
      14,
      viewport.cssHeight - bottomInset - 12,
    );
    ctx.restore();
  }

  #drawAudioIndicators(
    viewport: RadarViewport,
    pttActive: boolean,
    ttsActive: boolean,
    theme: RadarTheme,
    dpr: number,
    bottomInset: number,
  ): void {
    const ctx = this.#ctx;
    const size = 14;
    const y = viewport.cssHeight - bottomInset - size - 12;
    const ttsX = viewport.cssWidth - size - 14;
    const pttX = ttsX - size - 36;

    ctx.save();
    ctx.font = HUD_FONT;
    ctx.textBaseline = "middle";
    ctx.textAlign = "right";

    // PTT square (Red when active, Req. 14)
    ctx.fillStyle = theme.clockText;
    ctx.fillText("PTT", pttX - 5, y + size / 2);
    ctx.fillStyle = pttActive ? theme.indicatorPtt : theme.indicatorIdle;
    ctx.fillRect(snapPixel(pttX, dpr), snapPixel(y, dpr), size, size);

    // TTS square (Green when speaking, Req. 15)
    ctx.fillStyle = theme.clockText;
    ctx.fillText("TTS", ttsX - 5, y + size / 2);
    ctx.fillStyle = ttsActive ? theme.indicatorTts : theme.indicatorIdle;
    ctx.fillRect(snapPixel(ttsX, dpr), snapPixel(y, dpr), size, size);

    ctx.restore();
  }

  #drawBanner(
    viewport: RadarViewport,
    text: string,
    theme: RadarTheme,
    topInset: number,
  ): void {
    const ctx = this.#ctx;
    ctx.save();
    ctx.font = BANNER_FONT;
    const metrics = ctx.measureText(text);
    const padX = 22;
    const boxW = Math.max(200, Math.ceil(metrics.width) + padX * 2);
    const boxH = 44;
    const x = Math.round((viewport.cssWidth - boxW) / 2);
    const y = Math.max(topInset + 18, Math.round(viewport.cssHeight * 0.14));

    ctx.fillStyle = theme.bannerBg;
    ctx.strokeStyle = theme.bannerBorder;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(x, y, boxW, boxH, 6);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = theme.bannerText;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, x + boxW / 2, y + boxH / 2);
    ctx.restore();
  }
}
