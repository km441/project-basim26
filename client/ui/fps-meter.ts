export interface FpsSample {
  readonly fps: number;
  readonly redrawsPerSec: number;
}

/**
 * Pure rolling-window frame rate & radar redraw counter (DOM-free for unit tests).
 */
export class FpsCounter {
  readonly #windowMs: number;
  #windowStartMs: number | null = null;
  #frames = 0;
  #redraws = 0;

  constructor(windowMs = 500) {
    this.#windowMs = Math.max(100, windowMs);
  }

  /** Record a display frame timestamp; returns a fresh sample once `windowMs` elapses. */
  recordFrame(nowMs: number): FpsSample | null {
    if (this.#windowStartMs === null) {
      this.#windowStartMs = nowMs;
      this.#frames = 0;
      this.#redraws = 0;
      return null;
    }

    if (nowMs < this.#windowStartMs) {
      this.#windowStartMs = nowMs;
      this.#frames = 0;
      this.#redraws = 0;
      return null;
    }

    this.#frames += 1;
    const elapsedMs = nowMs - this.#windowStartMs;
    if (elapsedMs < this.#windowMs) {
      return null;
    }

    const fps = Math.round((this.#frames * 1000) / elapsedMs);
    const redrawsPerSec = Math.round((this.#redraws * 1000) / elapsedMs);
    this.#windowStartMs = nowMs;
    this.#frames = 0;
    this.#redraws = 0;
    return { fps, redrawsPerSec };
  }

  /** Record an event-driven radar canvas redraw within the active sampling window. */
  recordRedraw(): void {
    this.#redraws += 1;
  }

  /** Reset counters (e.g. when returning from a hidden background tab). */
  reset(): void {
    this.#windowStartMs = null;
    this.#frames = 0;
    this.#redraws = 0;
  }
}

/**
 * Lightweight status-bar frame rate monitor driven by `requestAnimationFrame`.
 * Updates the badge text at most every `windowMs` (default 500 ms), pauses
 * automatically while the tab is hidden, and never triggers canvas redraws.
 */
export class FpsMeter {
  readonly #badgeEl: HTMLElement;
  readonly #textEl: HTMLElement;
  readonly #counter: FpsCounter;
  #rafId: number | null = null;
  #running = false;
  readonly #onVisibilityChange: () => void;

  constructor(badgeEl: HTMLElement, textEl: HTMLElement, windowMs = 500) {
    this.#badgeEl = badgeEl;
    this.#textEl = textEl;
    this.#counter = new FpsCounter(windowMs);
    this.#onVisibilityChange = () => {
      if (document.hidden) {
        this.#stopLoop();
        this.#counter.reset();
      } else if (this.#running) {
        this.#counter.reset();
        this.#startLoop();
      }
    };
  }

  start(): void {
    if (this.#running) return;
    this.#running = true;
    document.addEventListener("visibilitychange", this.#onVisibilityChange);
    if (!document.hidden) {
      this.#startLoop();
    }
  }

  notifyRadarRedraw(): void {
    this.#counter.recordRedraw();
  }

  dispose(): void {
    if (!this.#running) return;
    this.#running = false;
    document.removeEventListener("visibilitychange", this.#onVisibilityChange);
    this.#stopLoop();
    this.#counter.reset();
  }

  #startLoop(): void {
    if (this.#rafId !== null) return;
    const tick = (nowMs: number) => {
      this.#rafId = null;
      if (!this.#running || document.hidden) return;
      const sample = this.#counter.recordFrame(nowMs);
      if (sample) {
        this.#renderSample(sample);
      }
      this.#rafId = globalThis.requestAnimationFrame(tick);
    };
    this.#rafId = globalThis.requestAnimationFrame(tick);
  }

  #stopLoop(): void {
    if (this.#rafId !== null) {
      globalThis.cancelAnimationFrame(this.#rafId);
      this.#rafId = null;
    }
  }

  #renderSample(sample: FpsSample): void {
    this.#textEl.textContent = `${sample.fps} FPS`;
    this.#badgeEl.title =
      `Display frame rate: ${sample.fps} FPS · Radar redraws: ${sample.redrawsPerSec}/s`;
    this.#badgeEl.classList.toggle(
      "is-warn",
      sample.fps >= 25 && sample.fps < 45,
    );
    this.#badgeEl.classList.toggle("is-low", sample.fps < 25);
  }
}
