import { clamp, worldBoundsContainPoint } from "../../shared/geometry.ts";
import {
  type CanvasIJ,
  canvasIJ,
  type ViewportSnapshot,
  type WorldBounds,
  type WorldXY,
  worldXY,
} from "../../shared/types.ts";

export const DEFAULT_MIN_SCALE = 1e-5;
export const DEFAULT_MAX_SCALE = 0.5;

export interface ViewportOptions {
  readonly cssWidth: number;
  readonly cssHeight: number;
  readonly minScale?: number;
  readonly maxScale?: number;
}

export interface ClippingWindow {
  readonly width: number;
  readonly height: number;
  readonly centerX: number;
  readonly centerY: number;
}

/**
 * Window-to-Viewport transformation between projected world coordinates (meters, +Y north)
 * and CSS canvas pixels (origin top-left, +J south), implementing Thesis Ch. 3.2 (Eqs. 4-10, Fig. 4).
 */
export class RadarViewport {
  #cssWidth: number;
  #cssHeight: number;
  #scale: number;
  #offsetI: number;
  #offsetJ: number;
  #minScale: number;
  #maxScale: number;

  constructor(options: ViewportOptions) {
    if (options.cssWidth <= 0 || options.cssHeight <= 0) {
      throw new RangeError(
        `Viewport dimensions must be positive: ${options.cssWidth}x${options.cssHeight}`,
      );
    }

    this.#cssWidth = options.cssWidth;
    this.#cssHeight = options.cssHeight;
    this.#minScale = options.minScale ?? DEFAULT_MIN_SCALE;
    this.#maxScale = options.maxScale ?? DEFAULT_MAX_SCALE;
    this.#scale = clamp(0.0025, this.#minScale, this.#maxScale);
    this.#offsetI = this.#cssWidth / 2;
    this.#offsetJ = this.#cssHeight / 2;
  }

  get cssWidth(): number {
    return this.#cssWidth;
  }

  get cssHeight(): number {
    return this.#cssHeight;
  }

  get scale(): number {
    return this.#scale;
  }

  get offsetI(): number {
    return this.#offsetI;
  }

  get offsetJ(): number {
    return this.#offsetJ;
  }

  /**
   * Fit the viewport to a world-space clipping window while preserving a 1:1 aspect ratio
   * (Thesis Ch. 3.2, Eqs. 4-10).
   */
  fitToWindow(window: ClippingWindow): void {
    if (window.width <= 0 || window.height <= 0) {
      throw new RangeError(
        `Clipping window dimensions must be positive: ${window.width}x${window.height}`,
      );
    }

    const sx = this.#cssWidth / window.width;
    const sy = this.#cssHeight / window.height;
    this.#scale = clamp(Math.min(sx, sy), this.#minScale, this.#maxScale);
    this.#centerOnWorld(window.centerX, window.centerY);
  }

  /** Center the viewport on a square span in world meters (convenience for XML initialSpanMeters). */
  fitToSpan(spanMeters: number, centerX = 0, centerY = 0): void {
    this.fitToWindow({
      width: spanMeters,
      height: spanMeters,
      centerX,
      centerY,
    });
  }

  /** Restore a persisted viewport snapshot (center world coordinates + scale). */
  restoreSnapshot(snapshot: ViewportSnapshot): void {
    this.#scale = clamp(snapshot.scale, this.#minScale, this.#maxScale);
    this.#centerOnWorld(snapshot.centerX, snapshot.centerY);
  }

  /** Export a serializable snapshot of the current world center and scale. */
  getSnapshot(): ViewportSnapshot {
    const center = this.getWorldCenter();
    return {
      centerX: center.x,
      centerY: center.y,
      scale: this.#scale,
    };
  }

  /** Return the world coordinate currently at the center of the canvas. */
  getWorldCenter(): WorldXY {
    return this.canvasIJToWorld(this.#cssWidth / 2, this.#cssHeight / 2);
  }

  /**
   * Resize the viewport while keeping the current world center and zoom scale fixed.
   */
  resize(cssWidth: number, cssHeight: number): void {
    if (cssWidth <= 0 || cssHeight <= 0) {
      return;
    }
    const center = this.getWorldCenter();
    this.#cssWidth = cssWidth;
    this.#cssHeight = cssHeight;
    this.#centerOnWorld(center.x, center.y);
  }

  /** Forward transform: world meters (x, y) -> canvas CSS pixels (i, j). */
  worldToCanvas(world: WorldXY): CanvasIJ {
    return this.worldXYToCanvas(world.x, world.y);
  }

  /** Allocation-light forward transform using scalar world coordinates. */
  worldXYToCanvas(x: number, y: number): CanvasIJ {
    return canvasIJ(
      x * this.#scale + this.#offsetI,
      -y * this.#scale + this.#offsetJ,
    );
  }

  /** Inverse transform: canvas CSS pixels (i, j) -> world meters (x, y). */
  canvasToWorld(canvas: CanvasIJ): WorldXY {
    return this.canvasIJToWorld(canvas.i, canvas.j);
  }

  /** Allocation-light inverse transform using scalar canvas coordinates. */
  canvasIJToWorld(i: number, j: number): WorldXY {
    return worldXY(
      (i - this.#offsetI) / this.#scale,
      -(j - this.#offsetJ) / this.#scale,
    );
  }

  /** Pan the viewport by a pointer drag delta in CSS pixels (Req. 11). */
  pan(deltaI: number, deltaJ: number): void {
    this.#offsetI += deltaI;
    this.#offsetJ += deltaJ;
  }

  /**
   * Zoom multiplicatively around canvas pixel `(anchorI, anchorJ)` so the world point
   * under the cursor stays stationary (Req. 12).
   */
  zoomAt(anchorI: number, anchorJ: number, factor: number): void {
    if (!Number.isFinite(factor) || factor <= 0) {
      return;
    }
    const before = this.canvasIJToWorld(anchorI, anchorJ);
    this.#scale = clamp(this.#scale * factor, this.#minScale, this.#maxScale);
    this.#offsetI = anchorI - before.x * this.#scale;
    this.#offsetJ = anchorJ + before.y * this.#scale;
  }

  /** Compute the currently visible world bounding box, optionally expanded by a pixel margin. */
  getVisibleWorldBounds(marginPx = 0): WorldBounds {
    const topLeft = this.canvasIJToWorld(-marginPx, -marginPx);
    const bottomRight = this.canvasIJToWorld(
      this.#cssWidth + marginPx,
      this.#cssHeight + marginPx,
    );
    return {
      left: topLeft.x,
      right: bottomRight.x,
      bottom: bottomRight.y,
      top: topLeft.y,
    };
  }

  /** Fast culling check for whether a world coordinate lies inside the viewport (+ margin). */
  isWorldPointVisible(x: number, y: number, marginPx = 40): boolean {
    return worldBoundsContainPoint(this.getVisibleWorldBounds(marginPx), x, y);
  }

  /** Convert a world distance in meters to CSS pixels at the current zoom scale. */
  metersToPixels(meters: number): number {
    return meters * this.#scale;
  }

  /** Convert a CSS pixel distance to world meters at the current zoom scale. */
  pixelsToMeters(pixels: number): number {
    return pixels / this.#scale;
  }

  #centerOnWorld(centerX: number, centerY: number): void {
    this.#offsetI = this.#cssWidth / 2 - centerX * this.#scale;
    this.#offsetJ = this.#cssHeight / 2 + centerY * this.#scale;
  }
}
