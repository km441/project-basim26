import {
  assertAlmostEquals,
  assertEquals,
  assertFalse,
  assertThrows,
} from "@std/assert";
import { RadarViewport } from "../client/radar/viewport.ts";
import { worldXY } from "../shared/types.ts";

Deno.test("RadarViewport: fitToWindow centers world origin and preserves 1:1 aspect ratio", () => {
  const vp = new RadarViewport({ cssWidth: 1000, cssHeight: 800 });
  vp.fitToWindow({
    width: 200_000,
    height: 200_000,
    centerX: 10_000,
    centerY: -5_000,
  });

  // min(1000/200000, 800/200000) = 0.004 px/m
  assertAlmostEquals(vp.scale, 0.004, 1e-9);

  const centerPx = vp.worldToCanvas(worldXY(10_000, -5_000));
  assertAlmostEquals(centerPx.i, 500, 1e-9);
  assertAlmostEquals(centerPx.j, 400, 1e-9);

  // +X east increases i; +Y north decreases j (inverted canvas Y)
  const northEastPx = vp.worldToCanvas(worldXY(20_000, 5_000));
  assertAlmostEquals(northEastPx.i, 500 + 10_000 * 0.004, 1e-9);
  assertAlmostEquals(northEastPx.j, 400 - 10_000 * 0.004, 1e-9);
});

Deno.test("RadarViewport: round-trip worldToCanvas <-> canvasToWorld", () => {
  const vp = new RadarViewport({ cssWidth: 1280, cssHeight: 720 });
  vp.fitToSpan(320_000, 12_345, -67_890);

  const points = [
    worldXY(0, 0),
    worldXY(12_345, -67_890),
    worldXY(-150_000, 95_000),
    worldXY(88_210.5, 42_110.25),
  ];

  for (const pt of points) {
    const px = vp.worldToCanvas(pt);
    const back = vp.canvasToWorld(px);
    assertAlmostEquals(back.x, pt.x, 1e-6);
    assertAlmostEquals(back.y, pt.y, 1e-6);
  }
});

Deno.test("RadarViewport: zoomAt preserves world point under cursor", () => {
  const vp = new RadarViewport({ cssWidth: 1000, cssHeight: 600 });
  vp.fitToSpan(300_000);

  const anchorI = 735;
  const anchorJ = 210;
  const before = vp.canvasIJToWorld(anchorI, anchorJ);

  vp.zoomAt(anchorI, anchorJ, 1.5);
  const afterZoomIn = vp.canvasIJToWorld(anchorI, anchorJ);
  assertAlmostEquals(afterZoomIn.x, before.x, 1e-6);
  assertAlmostEquals(afterZoomIn.y, before.y, 1e-6);

  vp.zoomAt(anchorI, anchorJ, 0.4);
  const afterZoomOut = vp.canvasIJToWorld(anchorI, anchorJ);
  assertAlmostEquals(afterZoomOut.x, before.x, 1e-6);
  assertAlmostEquals(afterZoomOut.y, before.y, 1e-6);
});

Deno.test("RadarViewport: pan shifts screen coordinates by exact pixel delta", () => {
  const vp = new RadarViewport({ cssWidth: 800, cssHeight: 600 });
  vp.fitToSpan(200_000);

  const worldPt = worldXY(25_000, 15_000);
  const before = vp.worldToCanvas(worldPt);
  vp.pan(42, -19);
  const after = vp.worldToCanvas(worldPt);

  assertAlmostEquals(after.i, before.i + 42, 1e-9);
  assertAlmostEquals(after.j, before.j - 19, 1e-9);
});

Deno.test("RadarViewport: resize keeps world center and scale invariant", () => {
  const vp = new RadarViewport({ cssWidth: 800, cssHeight: 600 });
  vp.fitToSpan(250_000, 15_000, -22_000);
  const scaleBefore = vp.scale;

  vp.resize(1440, 900);
  assertEquals(vp.cssWidth, 1440);
  assertEquals(vp.cssHeight, 900);
  assertAlmostEquals(vp.scale, scaleBefore, 1e-12);

  const center = vp.getWorldCenter();
  assertAlmostEquals(center.x, 15_000, 1e-6);
  assertAlmostEquals(center.y, -22_000, 1e-6);
});

Deno.test("RadarViewport: visible world bounds, culling, and snapshot persistence", () => {
  const vp = new RadarViewport({ cssWidth: 1000, cssHeight: 500 });
  vp.fitToWindow({ width: 100_000, height: 50_000, centerX: 0, centerY: 0 });

  const bounds = vp.getVisibleWorldBounds(0);
  assertAlmostEquals(bounds.left, -50_000, 1e-6);
  assertAlmostEquals(bounds.right, 50_000, 1e-6);
  assertAlmostEquals(bounds.bottom, -25_000, 1e-6);
  assertAlmostEquals(bounds.top, 25_000, 1e-6);

  assertEquals(vp.isWorldPointVisible(0, 0, 0), true);
  assertFalse(vp.isWorldPointVisible(60_000, 0, 0));
  // With 150px margin (= 15,000m at 0.01 px/m), 60,000m is inside margin
  assertEquals(vp.isWorldPointVisible(60_000, 0, 150), true);

  const snap = vp.getSnapshot();
  const vp2 = new RadarViewport({ cssWidth: 1000, cssHeight: 500 });
  vp2.restoreSnapshot(snap);
  assertAlmostEquals(vp2.scale, vp.scale, 1e-12);
  assertAlmostEquals(vp2.getWorldCenter().x, snap.centerX, 1e-6);
  assertAlmostEquals(vp2.getWorldCenter().y, snap.centerY, 1e-6);

  assertThrows(
    () => new RadarViewport({ cssWidth: 0, cssHeight: 500 }),
    RangeError,
  );
});
