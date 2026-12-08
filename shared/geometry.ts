import type { LineSegment, Point2D, Rect, WorldBounds } from "./types.ts";

/** Clamp a number to the closed interval [min, max]. */
export function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/**
 * Snap a 1px canvas coordinate for crisp lines on 1x displays (Thesis Ch. 10.5, Fig. 28).
 * On HiDPI displays (dpr > 1), sub-pixel coordinates are preserved directly.
 */
export function snapPixel(coord: number, dpr: number): number {
  return dpr === 1 ? Math.floor(coord) - 0.5 : coord;
}

/** Return the center point of an axis-aligned rectangle. */
export function rectCenter(rect: Rect): Point2D {
  return {
    x: rect.x + rect.width / 2,
    y: rect.y + rect.height / 2,
  };
}

/** Test whether point (px, py) lies inside (or on the boundary of) rect, optionally expanded by padding. */
export function isPointInRect(
  px: number,
  py: number,
  rect: Rect,
  padding = 0,
): boolean {
  return (
    px >= rect.x - padding &&
    px <= rect.x + rect.width + padding &&
    py >= rect.y - padding &&
    py <= rect.y + rect.height + padding
  );
}

/** Test whether two axis-aligned screen rectangles overlap (inclusive of touching edges). */
export function rectsIntersect(a: Rect, b: Rect): boolean {
  return (
    a.x <= b.x + b.width &&
    a.x + a.width >= b.x &&
    a.y <= b.y + b.height &&
    a.y + a.height >= b.y
  );
}

/** Test whether a world point lies inside a WorldBounds AABB. */
export function worldBoundsContainPoint(
  bounds: WorldBounds,
  x: number,
  y: number,
): boolean {
  return (
    x >= bounds.left &&
    x <= bounds.right &&
    y >= bounds.bottom &&
    y <= bounds.top
  );
}

/** Test whether two WorldBounds AABBs intersect. */
export function worldBoundsIntersect(a: WorldBounds, b: WorldBounds): boolean {
  return (
    a.left <= b.right &&
    a.right >= b.left &&
    a.bottom <= b.top &&
    a.top >= b.bottom
  );
}

/**
 * Compute the clipped aircraft leader line from head symbol `(headX, headY)` toward
 * the center of `labelRect`, stopping cleanly at the perimeter of `labelRect`
 * (Thesis Ch. 10.5, Fig. 33; Req. 21).
 *
 * Uses parametric slab (Liang-Barsky) ray-AABB intersection.
 * Returns `null` when `(headX, headY)` already lies inside or on `labelRect`.
 */
export function clipLeaderLine(
  headX: number,
  headY: number,
  labelRect: Rect,
): LineSegment | null {
  if (labelRect.width <= 0 || labelRect.height <= 0) {
    return null;
  }

  if (isPointInRect(headX, headY, labelRect)) {
    return null;
  }

  const center = rectCenter(labelRect);
  const vx = center.x - headX;
  const vy = center.y - headY;

  const minX = labelRect.x;
  const maxX = labelRect.x + labelRect.width;
  const minY = labelRect.y;
  const maxY = labelRect.y + labelRect.height;

  let tEnter = 0;
  let tExit = 1;

  if (vx === 0) {
    if (headX < minX || headX > maxX) return null;
  } else {
    const t1 = (minX - headX) / vx;
    const t2 = (maxX - headX) / vx;
    const txMin = Math.min(t1, t2);
    const txMax = Math.max(t1, t2);
    if (txMin > tEnter) tEnter = txMin;
    if (txMax < tExit) tExit = txMax;
  }

  if (vy === 0) {
    if (headY < minY || headY > maxY) return null;
  } else {
    const t1 = (minY - headY) / vy;
    const t2 = (maxY - headY) / vy;
    const tyMin = Math.min(t1, t2);
    const tyMax = Math.max(t1, t2);
    if (tyMin > tEnter) tEnter = tyMin;
    if (tyMax < tExit) tExit = tyMax;
  }

  if (tEnter > tExit) {
    return null;
  }

  return {
    x1: headX,
    y1: headY,
    x2: headX + tEnter * vx,
    y2: headY + tEnter * vy,
  };
}
