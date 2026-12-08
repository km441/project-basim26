import {
  DEFAULT_LABEL_OFFSET,
  type LabelOffset,
} from "./dynamic-radar-renderer.ts";
import type { HitRegistry } from "./hit-registry.ts";
import type { RadarViewport } from "./viewport.ts";

const WHEEL_ZOOM_SENSITIVITY = 0.0014;

export interface RadarInteractionOptions {
  readonly canvas: HTMLCanvasElement;
  readonly container: HTMLElement;
  readonly viewport: RadarViewport;
  readonly hitRegistry: HitRegistry;
  readonly getLabelOffset: (callsign: string) => LabelOffset;
  readonly onHoverChange: (callsign: string | null) => void;
  readonly onDragStart: (callsign: string) => void;
  readonly onLabelOffsetChange: (callsign: string, offset: LabelOffset) => void;
  readonly onDragEnd: () => void;
  readonly onViewportChange: () => void;
}

type InteractionMode =
  | { readonly kind: "idle" }
  | {
    readonly kind: "panning";
    readonly pointerId: number;
    lastX: number;
    lastY: number;
  }
  | {
    readonly kind: "draggingLabel";
    readonly pointerId: number;
    readonly callsign: string;
    readonly startX: number;
    readonly startY: number;
    readonly startOffset: LabelOffset;
  };

/**
 * Unified Pointer Events + Wheel interaction controller on `#radar-canvas`:
 * - Map pan & cursor-anchored zoom (Req. 11-12)
 * - Hover highlight via geometric HitRegistry (Req. 22)
 * - Manual Label Deconflicting drag keeping relative pixel offsets (Req. 23)
 */
export class RadarInteractionController {
  readonly #opts: RadarInteractionOptions;
  #mode: InteractionMode = { kind: "idle" };
  #hoveredCallsign: string | null = null;

  constructor(options: RadarInteractionOptions) {
    this.#opts = options;
    this.#bindEvents();
  }

  #bindEvents(): void {
    const { canvas, container } = this.#opts;

    canvas.addEventListener("pointerdown", (ev: PointerEvent) => {
      if (ev.button !== 0) return;
      const { i, j } = this.#eventToCanvas(ev);
      const hit = this.#opts.hitRegistry.hitTest(i, j);

      if (hit && hit.part === "label") {
        this.#opts.hitRegistry.bringToFront(hit.callsign);
        const startOffset = this.#opts.getLabelOffset(hit.callsign) ??
          DEFAULT_LABEL_OFFSET;
        this.#mode = {
          kind: "draggingLabel",
          pointerId: ev.pointerId,
          callsign: hit.callsign,
          startX: ev.clientX,
          startY: ev.clientY,
          startOffset,
        };
        canvas.setPointerCapture(ev.pointerId);
        container.classList.add("is-dragging-label");
        this.#opts.onDragStart(hit.callsign);
        return;
      }

      this.#mode = {
        kind: "panning",
        pointerId: ev.pointerId,
        lastX: ev.clientX,
        lastY: ev.clientY,
      };
      canvas.setPointerCapture(ev.pointerId);
      container.classList.add("is-panning");
    });

    canvas.addEventListener("pointermove", (ev: PointerEvent) => {
      if (this.#mode.kind === "draggingLabel") {
        if (ev.pointerId !== this.#mode.pointerId) return;
        const dx = ev.clientX - this.#mode.startX;
        const dy = ev.clientY - this.#mode.startY;
        this.#opts.onLabelOffsetChange(this.#mode.callsign, {
          dx: Math.round(this.#mode.startOffset.dx + dx),
          dy: Math.round(this.#mode.startOffset.dy + dy),
        });
        return;
      }

      if (this.#mode.kind === "panning") {
        if (ev.pointerId !== this.#mode.pointerId) return;
        const dx = ev.clientX - this.#mode.lastX;
        const dy = ev.clientY - this.#mode.lastY;
        this.#mode.lastX = ev.clientX;
        this.#mode.lastY = ev.clientY;
        this.#opts.viewport.pan(dx, dy);
        this.#opts.onViewportChange();
        return;
      }

      // Hover hit-test (Req. 22)
      const { i, j } = this.#eventToCanvas(ev);
      const hit = this.#opts.hitRegistry.hitTest(i, j);
      const nextHovered = hit ? hit.callsign : null;
      container.classList.toggle("is-hovering-label", hit?.part === "label");
      if (nextHovered !== this.#hoveredCallsign) {
        this.#hoveredCallsign = nextHovered;
        this.#opts.onHoverChange(nextHovered);
      }
    });

    const endPointer = (ev: PointerEvent) => {
      if (this.#mode.kind === "idle") return;
      if (ev.pointerId !== this.#mode.pointerId) return;

      const wasDragging = this.#mode.kind === "draggingLabel";
      this.#mode = { kind: "idle" };
      if (canvas.hasPointerCapture(ev.pointerId)) {
        canvas.releasePointerCapture(ev.pointerId);
      }
      container.classList.remove("is-panning", "is-dragging-label");
      if (wasDragging) {
        this.#opts.onDragEnd();
      }
    };

    canvas.addEventListener("pointerup", endPointer);
    canvas.addEventListener("pointercancel", endPointer);
    canvas.addEventListener("pointerleave", () => {
      if (this.#mode.kind !== "idle") return;
      container.classList.remove("is-hovering-label");
      if (this.#hoveredCallsign !== null) {
        this.#hoveredCallsign = null;
        this.#opts.onHoverChange(null);
      }
    });

    canvas.addEventListener(
      "wheel",
      (ev: WheelEvent) => {
        ev.preventDefault();
        const { i, j } = this.#eventToCanvas(ev);
        const clampedDelta = Math.max(-240, Math.min(240, ev.deltaY));
        const factor = Math.exp(-clampedDelta * WHEEL_ZOOM_SENSITIVITY);
        this.#opts.viewport.zoomAt(i, j, factor);
        this.#opts.onViewportChange();
      },
      { passive: false },
    );
  }

  #eventToCanvas(
    ev: PointerEvent | WheelEvent,
  ): { readonly i: number; readonly j: number } {
    const rect = this.#opts.canvas.getBoundingClientRect();
    return {
      i: ev.clientX - rect.left,
      j: ev.clientY - rect.top,
    };
  }
}
