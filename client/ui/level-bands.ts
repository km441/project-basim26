import { clamp } from "../../shared/geometry.ts";
import type { LevelBand } from "../../shared/types.ts";

export const LEVEL_BAND_MIN_FL = 0;
export const LEVEL_BAND_MAX_FL = 600;
export const LEVEL_BAND_STEP_FL = 5;

export type LevelBandChangeHandler = (band: LevelBand) => void;

function snapFl(fl: number): number {
  const clamped = clamp(fl, LEVEL_BAND_MIN_FL, LEVEL_BAND_MAX_FL);
  return Math.round(clamped / LEVEL_BAND_STEP_FL) * LEVEL_BAND_STEP_FL;
}

function formatFl(fl: number): string {
  return `FL${String(Math.round(fl)).padStart(3, "0")}`;
}

/**
 * Dual-thumb altitude filter multislider (FL000-FL600, step 5 FL) defining Lower, Active,
 * and Upper altitude bands (Thesis Figs. 37-38; Req. 28).
 */
export class LevelBandSlider {
  readonly #trackEl: HTMLElement;
  readonly #readoutEl: HTMLElement;
  readonly #onChange: LevelBandChangeHandler;

  readonly #railEl: HTMLDivElement;
  readonly #activeFillEl: HTMLDivElement;
  readonly #lowThumbEl: HTMLButtonElement;
  readonly #highThumbEl: HTMLButtonElement;

  #band: LevelBand;

  constructor(
    trackEl: HTMLElement,
    readoutEl: HTMLElement,
    initialBand: LevelBand,
    onChange: LevelBandChangeHandler,
  ) {
    this.#trackEl = trackEl;
    this.#readoutEl = readoutEl;
    this.#onChange = onChange;
    this.#band = {
      lowFL: snapFl(initialBand.lowFL),
      highFL: Math.max(snapFl(initialBand.lowFL), snapFl(initialBand.highFL)),
    };

    this.#trackEl.replaceChildren();

    this.#railEl = document.createElement("div");
    this.#railEl.className = "lb-rail";

    this.#activeFillEl = document.createElement("div");
    this.#activeFillEl.className = "lb-fill";
    this.#railEl.appendChild(this.#activeFillEl);

    // Subtle scale ticks every 100 FL
    for (let fl = 0; fl <= 600; fl += 100) {
      const tick = document.createElement("span");
      tick.className = "lb-tick";
      tick.style.left = `${(fl / LEVEL_BAND_MAX_FL) * 100}%`;
      this.#railEl.appendChild(tick);
    }

    this.#lowThumbEl = this.#createThumb("low", "Lower flight level bound");
    this.#highThumbEl = this.#createThumb("high", "Upper flight level bound");

    this.#trackEl.append(this.#railEl, this.#lowThumbEl, this.#highThumbEl);
    this.#bindRailClick();
    this.#render();
  }

  getBand(): LevelBand {
    return this.#band;
  }

  setBand(band: LevelBand, emit = false): void {
    const low = snapFl(band.lowFL);
    const high = Math.max(low, snapFl(band.highFL));
    if (low === this.#band.lowFL && high === this.#band.highFL) return;
    this.#band = { lowFL: low, highFL: high };
    this.#render();
    if (emit) {
      this.#onChange(this.#band);
    }
  }

  #createThumb(which: "low" | "high", ariaLabel: string): HTMLButtonElement {
    const thumb = document.createElement("button");
    thumb.type = "button";
    thumb.className = `lb-thumb lb-thumb--${which}`;
    thumb.setAttribute("role", "slider");
    thumb.setAttribute("aria-label", ariaLabel);
    thumb.setAttribute("aria-valuemin", String(LEVEL_BAND_MIN_FL));
    thumb.setAttribute("aria-valuemax", String(LEVEL_BAND_MAX_FL));

    let draggingPointerId: number | null = null;

    thumb.addEventListener("pointerdown", (ev: PointerEvent) => {
      if (ev.button !== 0) return;
      ev.stopPropagation();
      draggingPointerId = ev.pointerId;
      thumb.setPointerCapture(ev.pointerId);
      thumb.classList.add("is-dragging");
    });

    thumb.addEventListener("pointermove", (ev: PointerEvent) => {
      if (draggingPointerId !== ev.pointerId) return;
      const fl = this.#clientXToFl(ev.clientX);
      this.#updateThumb(which, fl);
    });

    const endDrag = (ev: PointerEvent) => {
      if (draggingPointerId !== ev.pointerId) return;
      draggingPointerId = null;
      if (thumb.hasPointerCapture(ev.pointerId)) {
        thumb.releasePointerCapture(ev.pointerId);
      }
      thumb.classList.remove("is-dragging");
    };
    thumb.addEventListener("pointerup", endDrag);
    thumb.addEventListener("pointercancel", endDrag);

    thumb.addEventListener("keydown", (ev: KeyboardEvent) => {
      let delta = 0;
      if (ev.key === "ArrowLeft" || ev.key === "ArrowDown") {
        delta = -LEVEL_BAND_STEP_FL;
      } else if (ev.key === "ArrowRight" || ev.key === "ArrowUp") {
        delta = LEVEL_BAND_STEP_FL;
      } else {
        return;
      }
      ev.preventDefault();
      ev.stopPropagation();
      const current = which === "low" ? this.#band.lowFL : this.#band.highFL;
      this.#updateThumb(which, current + delta);
    });

    return thumb;
  }

  #bindRailClick(): void {
    this.#trackEl.addEventListener("pointerdown", (ev: PointerEvent) => {
      if (ev.target === this.#lowThumbEl || ev.target === this.#highThumbEl) {
        return;
      }
      const fl = this.#clientXToFl(ev.clientX);
      const distLow = Math.abs(fl - this.#band.lowFL);
      const distHigh = Math.abs(fl - this.#band.highFL);
      this.#updateThumb(distLow <= distHigh ? "low" : "high", fl);
    });
  }

  #clientXToFl(clientX: number): number {
    const rect = this.#railEl.getBoundingClientRect();
    if (rect.width <= 0) return this.#band.lowFL;
    const ratio = clamp((clientX - rect.left) / rect.width, 0, 1);
    return snapFl(ratio * LEVEL_BAND_MAX_FL);
  }

  #updateThumb(which: "low" | "high", targetFl: number): void {
    const snapped = snapFl(targetFl);
    let nextLow = this.#band.lowFL;
    let nextHigh = this.#band.highFL;

    if (which === "low") {
      nextLow = Math.min(snapped, nextHigh);
    } else {
      nextHigh = Math.max(snapped, nextLow);
    }

    if (nextLow === this.#band.lowFL && nextHigh === this.#band.highFL) return;
    this.#band = { lowFL: nextLow, highFL: nextHigh };
    this.#render();
    this.#onChange(this.#band);
  }

  #render(): void {
    const lowPct = (this.#band.lowFL / LEVEL_BAND_MAX_FL) * 100;
    const highPct = (this.#band.highFL / LEVEL_BAND_MAX_FL) * 100;

    this.#activeFillEl.style.left = `${lowPct}%`;
    this.#activeFillEl.style.width = `${Math.max(0, highPct - lowPct)}%`;

    this.#lowThumbEl.style.left = `${lowPct}%`;
    this.#lowThumbEl.setAttribute("aria-valuenow", String(this.#band.lowFL));
    this.#lowThumbEl.title = `Low: ${formatFl(this.#band.lowFL)}`;

    this.#highThumbEl.style.left = `${highPct}%`;
    this.#highThumbEl.setAttribute("aria-valuenow", String(this.#band.highFL));
    this.#highThumbEl.title = `High: ${formatFl(this.#band.highFL)}`;

    this.#readoutEl.textContent = `${formatFl(this.#band.lowFL)} – ${
      formatFl(this.#band.highFL)
    }`;
  }
}
