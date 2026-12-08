import {
  snapPixel,
  worldBoundsContainPoint,
  worldBoundsIntersect,
} from "../../shared/geometry.ts";
import type {
  LineStyle,
  MapAirportElement,
  MapArcElement,
  MapCircleElement,
  MapElement,
  MapFixElement,
  MapLineElement,
  MapNavaidElement,
  MapPolygonElement,
  MapRunwayElement,
  ParsedMap,
  WorldBounds,
  WorldXY,
} from "../../shared/types.ts";
import { type RadarTheme, resolveMapColor } from "./themes.ts";
import type { RadarViewport } from "./viewport.ts";

export interface StaticMapRenderState {
  readonly map: ParsedMap | null;
  readonly visibleLayers: ReadonlySet<string>;
  readonly theme: RadarTheme;
  readonly showDescriptions: boolean;
  readonly dpr: number;
}

const DEG_TO_RAD = Math.PI / 180;
const LABEL_FONT =
  "10px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";

function applyLineStyle(
  ctx: CanvasRenderingContext2D,
  style: LineStyle,
): void {
  if (style === "dashed") {
    ctx.setLineDash([6, 4]);
  } else if (style === "dotted") {
    ctx.setLineDash([2, 4]);
  } else {
    ctx.setLineDash([]);
  }
}

function polylineBounds(points: readonly WorldXY[]): WorldBounds {
  let left = Infinity;
  let right = -Infinity;
  let bottom = Infinity;
  let top = -Infinity;
  for (const p of points) {
    if (p.x < left) left = p.x;
    if (p.x > right) right = p.x;
    if (p.y < bottom) bottom = p.y;
    if (p.y > top) top = p.y;
  }
  return { left, right, bottom, top };
}

/**
 * Renders the bottom static map `<canvas>` (`#map-canvas`).
 * Redrawn ONLY on pan, zoom, resize, theme switch, description toggle, or layer toggle
 * (Thesis Ch. 10.5 dual-canvas optimization).
 */
export class StaticMapRenderer {
  readonly #ctx: CanvasRenderingContext2D;
  #renderCount = 0;

  constructor(ctx: CanvasRenderingContext2D) {
    this.#ctx = ctx;
  }

  get renderCount(): number {
    return this.#renderCount;
  }

  clear(viewport: RadarViewport, theme: RadarTheme): void {
    const ctx = this.#ctx;
    ctx.save();
    ctx.setLineDash([]);
    ctx.fillStyle = theme.canvasBg;
    ctx.fillRect(0, 0, viewport.cssWidth, viewport.cssHeight);
    ctx.restore();
  }

  render(viewport: RadarViewport, state: StaticMapRenderState): void {
    this.#renderCount++;
    const ctx = this.#ctx;
    const { map, visibleLayers, theme, showDescriptions, dpr } = state;

    ctx.save();
    ctx.setLineDash([]);
    ctx.fillStyle = theme.canvasBg;
    ctx.fillRect(0, 0, viewport.cssWidth, viewport.cssHeight);

    if (!map) {
      ctx.restore();
      return;
    }

    const visibleBounds = viewport.getVisibleWorldBounds(48);
    ctx.font = LABEL_FONT;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";

    for (const layer of map.layers) {
      if (!visibleLayers.has(layer.id)) continue;
      for (const element of layer.elements) {
        this.#drawElement(
          element,
          viewport,
          visibleBounds,
          theme,
          showDescriptions,
          dpr,
        );
      }
    }

    ctx.restore();
  }

  #drawElement(
    el: MapElement,
    viewport: RadarViewport,
    bounds: WorldBounds,
    theme: RadarTheme,
    showDescriptions: boolean,
    dpr: number,
  ): void {
    switch (el.kind) {
      case "polygon":
        this.#drawPolygon(el, viewport, bounds, theme, showDescriptions);
        break;
      case "line":
        this.#drawLine(el, viewport, bounds, theme, showDescriptions);
        break;
      case "circle":
        this.#drawCircle(el, viewport, bounds, theme, showDescriptions);
        break;
      case "arc":
        this.#drawArc(el, viewport, bounds, theme, showDescriptions);
        break;
      case "runway":
        this.#drawRunway(el, viewport, bounds, theme, showDescriptions);
        break;
      case "airport":
        this.#drawAirport(el, viewport, bounds, theme, showDescriptions, dpr);
        break;
      case "navaid":
        this.#drawNavaid(el, viewport, bounds, theme, showDescriptions, dpr);
        break;
      case "fix":
        this.#drawFix(el, viewport, bounds, theme, showDescriptions, dpr);
        break;
    }
  }

  #drawPolygon(
    el: MapPolygonElement,
    viewport: RadarViewport,
    bounds: WorldBounds,
    theme: RadarTheme,
    showDescriptions: boolean,
  ): void {
    if (!worldBoundsIntersect(polylineBounds(el.points), bounds)) return;
    const ctx = this.#ctx;

    ctx.save();
    ctx.strokeStyle = resolveMapColor(theme, el.color, theme.sectorPolygon);
    ctx.lineWidth = 1.25;
    applyLineStyle(ctx, el.lineStyle);

    ctx.beginPath();
    let sumI = 0;
    let sumJ = 0;
    for (let idx = 0; idx < el.points.length; idx++) {
      const px = viewport.worldToCanvas(el.points[idx]);
      sumI += px.i;
      sumJ += px.j;
      if (idx === 0) {
        ctx.moveTo(px.i, px.j);
      } else {
        ctx.lineTo(px.i, px.j);
      }
    }
    if (el.closed) {
      ctx.closePath();
    }
    ctx.stroke();

    if (showDescriptions && el.label) {
      ctx.setLineDash([]);
      ctx.fillStyle = theme.mapLabel;
      ctx.textAlign = "center";
      ctx.fillText(
        el.label,
        sumI / el.points.length,
        sumJ / el.points.length,
      );
    }
    ctx.restore();
  }

  #drawLine(
    el: MapLineElement,
    viewport: RadarViewport,
    bounds: WorldBounds,
    theme: RadarTheme,
    showDescriptions: boolean,
  ): void {
    if (!worldBoundsIntersect(polylineBounds(el.points), bounds)) return;
    const ctx = this.#ctx;

    ctx.save();
    ctx.strokeStyle = resolveMapColor(theme, el.color, theme.mapLine);
    ctx.lineWidth = 1;
    applyLineStyle(ctx, el.lineStyle);

    ctx.beginPath();
    for (let idx = 0; idx < el.points.length; idx++) {
      const px = viewport.worldToCanvas(el.points[idx]);
      if (idx === 0) {
        ctx.moveTo(px.i, px.j);
      } else {
        ctx.lineTo(px.i, px.j);
      }
    }
    ctx.stroke();

    if (showDescriptions && el.label && el.points.length >= 2) {
      const midIdx = Math.floor(el.points.length / 2);
      const a = viewport.worldToCanvas(el.points[midIdx - 1]);
      const b = viewport.worldToCanvas(el.points[midIdx]);
      ctx.setLineDash([]);
      ctx.fillStyle = theme.mapLabel;
      ctx.textAlign = "center";
      ctx.fillText(el.label, (a.i + b.i) / 2, (a.j + b.j) / 2 - 6);
    }
    ctx.restore();
  }

  #drawCircle(
    el: MapCircleElement,
    viewport: RadarViewport,
    bounds: WorldBounds,
    theme: RadarTheme,
    showDescriptions: boolean,
  ): void {
    const circleBounds: WorldBounds = {
      left: el.center.x - el.radiusMeters,
      right: el.center.x + el.radiusMeters,
      bottom: el.center.y - el.radiusMeters,
      top: el.center.y + el.radiusMeters,
    };
    if (!worldBoundsIntersect(circleBounds, bounds)) return;

    const centerPx = viewport.worldToCanvas(el.center);
    const radiusPx = viewport.metersToPixels(el.radiusMeters);
    if (radiusPx < 1) return;

    const ctx = this.#ctx;
    ctx.save();
    ctx.strokeStyle = resolveMapColor(theme, el.color, theme.airspaceRing);
    ctx.lineWidth = 1;
    applyLineStyle(ctx, el.lineStyle);

    ctx.beginPath();
    ctx.arc(centerPx.i, centerPx.j, radiusPx, 0, Math.PI * 2);
    ctx.stroke();

    if (showDescriptions && el.label) {
      ctx.setLineDash([]);
      ctx.fillStyle = theme.mapLabel;
      ctx.textAlign = "center";
      ctx.fillText(el.label, centerPx.i, centerPx.j - radiusPx - 6);
    }
    ctx.restore();
  }

  #drawArc(
    el: MapArcElement,
    viewport: RadarViewport,
    bounds: WorldBounds,
    theme: RadarTheme,
    showDescriptions: boolean,
  ): void {
    const arcBounds: WorldBounds = {
      left: el.center.x - el.radiusMeters,
      right: el.center.x + el.radiusMeters,
      bottom: el.center.y - el.radiusMeters,
      top: el.center.y + el.radiusMeters,
    };
    if (!worldBoundsIntersect(arcBounds, bounds)) return;

    const centerPx = viewport.worldToCanvas(el.center);
    const radiusPx = viewport.metersToPixels(el.radiusMeters);
    if (radiusPx < 1) return;

    // Aviation azimuth: 0 deg = North, clockwise -> Canvas radians: (deg - 90) * pi/180
    const startRad = (el.startDeg - 90) * DEG_TO_RAD;
    const endRad = (el.endDeg - 90) * DEG_TO_RAD;

    const ctx = this.#ctx;
    ctx.save();
    ctx.strokeStyle = resolveMapColor(theme, el.color, theme.airspaceRing);
    ctx.lineWidth = 1.25;
    applyLineStyle(ctx, el.lineStyle);

    ctx.beginPath();
    ctx.arc(centerPx.i, centerPx.j, radiusPx, startRad, endRad, false);
    ctx.stroke();

    if (showDescriptions && el.label) {
      const midRad = (startRad + endRad) / 2;
      const lx = centerPx.i + Math.cos(midRad) * (radiusPx + 10);
      const ly = centerPx.j + Math.sin(midRad) * (radiusPx + 10);
      ctx.setLineDash([]);
      ctx.fillStyle = theme.mapLabel;
      ctx.textAlign = "center";
      ctx.fillText(el.label, lx, ly);
    }
    ctx.restore();
  }

  #drawRunway(
    el: MapRunwayElement,
    viewport: RadarViewport,
    bounds: WorldBounds,
    theme: RadarTheme,
    showDescriptions: boolean,
  ): void {
    if (!worldBoundsIntersect(polylineBounds([el.start, el.end]), bounds)) {
      return;
    }

    const p1 = viewport.worldToCanvas(el.start);
    const p2 = viewport.worldToCanvas(el.end);
    const dx = p2.i - p1.i;
    const dy = p2.j - p1.j;
    const len = Math.hypot(dx, dy);

    const ctx = this.#ctx;
    ctx.save();
    const color = resolveMapColor(theme, el.color, theme.runway);

    // Extended approach centerline dashes when zoomed in enough
    if (len >= 4) {
      const ux = dx / len;
      const uy = dy / len;
      const extPx = Math.min(48, Math.max(12, len * 1.4));
      ctx.strokeStyle = theme.mapLine;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(p1.i - ux * extPx, p1.j - uy * extPx);
      ctx.lineTo(p1.i, p1.j);
      ctx.moveTo(p2.i, p2.j);
      ctx.lineTo(p2.i + ux * extPx, p2.j + uy * extPx);
      ctx.stroke();
    }

    // Main runway bar
    ctx.setLineDash([]);
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(p1.i, p1.j);
    ctx.lineTo(p2.i, p2.j);
    ctx.stroke();

    if (showDescriptions && el.label && len >= 18) {
      ctx.fillStyle = theme.mapLabel;
      ctx.textAlign = "center";
      ctx.fillText(el.label, (p1.i + p2.i) / 2, (p1.j + p2.j) / 2 - 8);
    }
    ctx.restore();
  }

  #drawAirport(
    el: MapAirportElement,
    viewport: RadarViewport,
    bounds: WorldBounds,
    theme: RadarTheme,
    showDescriptions: boolean,
    dpr: number,
  ): void {
    if (!worldBoundsContainPoint(bounds, el.pos.x, el.pos.y)) return;

    const px = viewport.worldToCanvas(el.pos);
    const x = snapPixel(px.i, dpr);
    const y = snapPixel(px.j, dpr);

    const ctx = this.#ctx;
    ctx.save();
    ctx.setLineDash([]);
    ctx.strokeStyle = resolveMapColor(theme, el.color, theme.airportSymbol);
    ctx.lineWidth = 1.25;

    ctx.beginPath();
    ctx.arc(x, y, 4.5, 0, Math.PI * 2);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(x - 7, y);
    ctx.lineTo(x + 7, y);
    ctx.moveTo(x, y - 7);
    ctx.lineTo(x, y + 7);
    ctx.stroke();

    if (showDescriptions) {
      ctx.fillStyle = theme.mapLabel;
      ctx.textAlign = "left";
      ctx.fillText(el.id, px.i + 9, px.j - 1);
    }
    ctx.restore();
  }

  #drawNavaid(
    el: MapNavaidElement,
    viewport: RadarViewport,
    bounds: WorldBounds,
    theme: RadarTheme,
    showDescriptions: boolean,
    dpr: number,
  ): void {
    if (!worldBoundsContainPoint(bounds, el.pos.x, el.pos.y)) return;

    const px = viewport.worldToCanvas(el.pos);
    const x = snapPixel(px.i, dpr);
    const y = snapPixel(px.j, dpr);

    const ctx = this.#ctx;
    ctx.save();
    ctx.setLineDash([]);
    const color = resolveMapColor(theme, el.color, theme.navaidSymbol);
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 1;

    if (el.navaidType === "NDB") {
      ctx.setLineDash([2, 2]);
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(x, y, 1.5, 0, Math.PI * 2);
      ctx.fill();
    } else {
      // VOR / VORDME hexagon + center dot
      const r = 5;
      ctx.beginPath();
      for (let side = 0; side < 6; side++) {
        const angle = (side * 60) * DEG_TO_RAD;
        const vx = x + Math.cos(angle) * r;
        const vy = y + Math.sin(angle) * r;
        if (side === 0) ctx.moveTo(vx, vy);
        else ctx.lineTo(vx, vy);
      }
      ctx.closePath();
      ctx.stroke();

      if (el.navaidType === "VORDME" || el.navaidType === "DME") {
        ctx.strokeRect(x - 6, y - 5, 12, 10);
      }

      ctx.beginPath();
      ctx.arc(x, y, 1.3, 0, Math.PI * 2);
      ctx.fill();
    }

    if (showDescriptions) {
      ctx.fillStyle = theme.mapLabel;
      ctx.textAlign = "left";
      ctx.fillText(el.id, px.i + 9, px.j);
    }
    ctx.restore();
  }

  #drawFix(
    el: MapFixElement,
    viewport: RadarViewport,
    bounds: WorldBounds,
    theme: RadarTheme,
    showDescriptions: boolean,
    dpr: number,
  ): void {
    if (!worldBoundsContainPoint(bounds, el.pos.x, el.pos.y)) return;

    const px = viewport.worldToCanvas(el.pos);
    const x = snapPixel(px.i, dpr);
    const y = snapPixel(px.j, dpr);

    const ctx = this.#ctx;
    ctx.save();
    ctx.setLineDash([]);
    ctx.strokeStyle = resolveMapColor(theme, el.color, theme.fixSymbol);
    ctx.lineWidth = 1;

    // Small crisp reporting-point triangle (Thesis Fig. 37)
    ctx.beginPath();
    ctx.moveTo(x, y - 4);
    ctx.lineTo(x + 3.8, y + 3);
    ctx.lineTo(x - 3.8, y + 3);
    ctx.closePath();
    ctx.stroke();

    if (showDescriptions) {
      ctx.fillStyle = theme.mapLabel;
      ctx.textAlign = "left";
      ctx.fillText(el.id, px.i + 6, px.j + 1);
    }
    ctx.restore();
  }
}
