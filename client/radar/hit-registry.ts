import { isPointInRect } from "../../shared/geometry.ts";
import type { Rect } from "../../shared/types.ts";

export interface HitEntry {
  readonly callsign: string;
  readonly labelRect: Rect;
  readonly headRect: Rect;
}

export interface HitTestResult {
  readonly callsign: string;
  readonly part: "label" | "head";
  readonly entry: HitEntry;
}

/**
 * Geometric AABB hit-testing registry replacing the removed browser `addHitRegion()` API
 * (Thesis Ch. 10.7; Req. 22-23).
 * Queries run in reverse draw order so the top-most target always wins.
 */
export class HitRegistry {
  #entries: HitEntry[] = [];
  #zOrder = new Map<string, number>();
  #zCounter = 0;

  clear(): void {
    this.#entries = [];
  }

  register(entry: HitEntry): void {
    this.#entries.push(entry);
  }

  getEntry(callsign: string): HitEntry | undefined {
    for (let i = this.#entries.length - 1; i >= 0; i--) {
      if (this.#entries[i].callsign === callsign) {
        return this.#entries[i];
      }
    }
    return undefined;
  }

  /** Promote a callsign to the top of the draw & hit-test z-order. */
  bringToFront(callsign: string): void {
    this.#zCounter++;
    this.#zOrder.set(callsign, this.#zCounter);
  }

  resetZOrder(): void {
    this.#zOrder.clear();
    this.#zCounter = 0;
  }

  /** Return a shallow copy of aircraft ordered bottom-to-top for rendering. */
  sortForRender<T extends { readonly callsign: string }>(
    items: readonly T[],
  ): T[] {
    return [...items].sort((a, b) => {
      const za = this.#zOrder.get(a.callsign) ?? 0;
      const zb = this.#zOrder.get(b.callsign) ?? 0;
      return za - zb;
    });
  }

  /** Find the top-most aircraft label or head symbol under canvas pixel `(i, j)`. */
  hitTest(i: number, j: number, padding = 4): HitTestResult | null {
    for (let idx = this.#entries.length - 1; idx >= 0; idx--) {
      const entry = this.#entries[idx];
      if (isPointInRect(i, j, entry.labelRect, padding)) {
        return { callsign: entry.callsign, part: "label", entry };
      }
      if (isPointInRect(i, j, entry.headRect, padding)) {
        return { callsign: entry.callsign, part: "head", entry };
      }
    }
    return null;
  }
}
