import {
  assertAlmostEquals,
  assertEquals,
  assertExists,
  assertFalse,
} from "@std/assert";
import {
  clamp,
  clipLeaderLine,
  isPointInRect,
  rectCenter,
  rectsIntersect,
  snapPixel,
  worldBoundsContainPoint,
  worldBoundsIntersect,
} from "../shared/geometry.ts";
import type { Rect } from "../shared/types.ts";

function assertOnRectPerimeter(
  x: number,
  y: number,
  rect: Rect,
  eps = 1e-6,
): void {
  const minX = rect.x;
  const maxX = rect.x + rect.width;
  const minY = rect.y;
  const maxY = rect.y + rect.height;

  const withinX = x >= minX - eps && x <= maxX + eps;
  const withinY = y >= minY - eps && y <= maxY + eps;
  const onLeftOrRight = Math.abs(x - minX) <= eps || Math.abs(x - maxX) <= eps;
  const onTopOrBottom = Math.abs(y - minY) <= eps || Math.abs(y - maxY) <= eps;

  assertEquals(
    withinX && withinY && (onLeftOrRight || onTopOrBottom),
    true,
    `Point (${x}, ${y}) is not on perimeter of rect (${minX},${minY},${rect.width}x${rect.height})`,
  );
}

Deno.test("clipLeaderLine: clips cleanly from all 8 octants toward label center", () => {
  const box: Rect = { x: 100, y: 200, width: 80, height: 40 };
  const center = rectCenter(box); // (140, 220)

  const headPositions: readonly {
    readonly name: string;
    readonly x: number;
    readonly y: number;
    readonly expectedEdge: "top" | "bottom" | "left" | "right";
  }[] = [
    { name: "N (above)", x: 140, y: 120, expectedEdge: "top" },
    { name: "S (below)", x: 140, y: 310, expectedEdge: "bottom" },
    { name: "W (left)", x: 20, y: 220, expectedEdge: "left" },
    { name: "E (right)", x: 260, y: 220, expectedEdge: "right" },
    { name: "NW (upper-left steep)", x: 120, y: 100, expectedEdge: "top" },
    { name: "NE (upper-right shallow)", x: 300, y: 205, expectedEdge: "right" },
    { name: "SW (lower-left shallow)", x: 0, y: 235, expectedEdge: "left" },
    { name: "SE (lower-right steep)", x: 160, y: 340, expectedEdge: "bottom" },
  ];

  for (const h of headPositions) {
    const seg = clipLeaderLine(h.x, h.y, box);
    assertExists(seg, `Expected segment for octant ${h.name}`);

    assertEquals(seg.x1, h.x);
    assertEquals(seg.y1, h.y);
    assertOnRectPerimeter(seg.x2, seg.y2, box);

    // Check collinearity with ray from head to box center: (end - head) x (center - head) === 0
    const cross = (seg.x2 - h.x) * (center.y - h.y) -
      (seg.y2 - h.y) * (center.x - h.x);
    assertAlmostEquals(
      cross,
      0,
      1e-6,
      `Segment not aimed at center for ${h.name}`,
    );

    // Verify expected perimeter edge was hit
    if (h.expectedEdge === "top") assertAlmostEquals(seg.y2, box.y, 1e-6);
    if (h.expectedEdge === "bottom") {
      assertAlmostEquals(seg.y2, box.y + box.height, 1e-6);
    }
    if (h.expectedEdge === "left") assertAlmostEquals(seg.x2, box.x, 1e-6);
    if (h.expectedEdge === "right") {
      assertAlmostEquals(seg.x2, box.x + box.width, 1e-6);
    }
  }
});

Deno.test("clipLeaderLine: handles exact corner diagonal and head-inside-box edge cases", () => {
  const box: Rect = { x: 100, y: 100, width: 60, height: 60 }; // center (130, 130)

  // Exact NW diagonal hitting corner (100, 100)
  const cornerSeg = clipLeaderLine(50, 50, box);
  assertExists(cornerSeg);
  assertAlmostEquals(cornerSeg.x2, 100, 1e-6);
  assertAlmostEquals(cornerSeg.y2, 100, 1e-6);

  // Head strictly inside label box -> no leader line
  assertEquals(clipLeaderLine(130, 130, box), null);
  assertEquals(clipLeaderLine(110, 120, box), null);

  // Head directly on boundary -> no leader line
  assertEquals(clipLeaderLine(100, 130, box), null);

  // Degenerate zero-area rect -> null
  assertEquals(
    clipLeaderLine(0, 0, { x: 10, y: 10, width: 0, height: 20 }),
    null,
  );
});

Deno.test("geometry helpers: point-in-rect, intersections, snapPixel, clamp", () => {
  const r: Rect = { x: 10, y: 20, width: 30, height: 40 };
  assertEquals(isPointInRect(25, 40, r), true);
  assertFalse(isPointInRect(8, 40, r));
  assertEquals(isPointInRect(8, 40, r, 4), true);

  assertEquals(
    rectsIntersect(r, { x: 35, y: 55, width: 10, height: 10 }),
    true,
  );
  assertFalse(rectsIntersect(r, { x: 50, y: 70, width: 10, height: 10 }));

  const b1 = { left: -100, right: 100, bottom: -50, top: 50 };
  const b2 = { left: 80, right: 200, bottom: 0, top: 100 };
  const b3 = { left: 101, right: 200, bottom: 0, top: 100 };
  assertEquals(worldBoundsContainPoint(b1, 0, 0), true);
  assertFalse(worldBoundsContainPoint(b1, 150, 0));
  assertEquals(worldBoundsIntersect(b1, b2), true);
  assertFalse(worldBoundsIntersect(b1, b3));

  assertEquals(snapPixel(10.8, 1), 9.5);
  assertEquals(snapPixel(10.8, 2), 10.8);

  assertEquals(clamp(5, 0, 10), 5);
  assertEquals(clamp(-3, 0, 10), 0);
  assertEquals(clamp(20, 0, 10), 10);
});
