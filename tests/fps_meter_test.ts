import { assertEquals } from "@std/assert";
import { FpsCounter } from "../client/ui/fps-meter.ts";

Deno.test("FpsCounter: computes rolling FPS and radar redraw rate cleanly", () => {
  const counter = new FpsCounter(500);

  // First frame initializes window
  assertEquals(counter.recordFrame(1000), null);

  // Simulate 30 frames over 500 ms (~60 FPS) with 2 radar redraws (~4/s)
  counter.recordRedraw();
  for (let i = 1; i < 30; i++) {
    assertEquals(counter.recordFrame(1000 + i * (500 / 30)), null);
  }
  counter.recordRedraw();
  const sample = counter.recordFrame(1500);
  assertEquals(sample, { fps: 60, redrawsPerSec: 4 });

  // Reset clears window cleanly (e.g. after background tab pause)
  counter.recordFrame(1520);
  counter.reset();
  assertEquals(counter.recordFrame(5000), null);
  for (let i = 1; i < 15; i++) {
    assertEquals(counter.recordFrame(5000 + i * (500 / 15)), null);
  }
  assertEquals(counter.recordFrame(5500), { fps: 30, redrawsPerSec: 0 });
});
