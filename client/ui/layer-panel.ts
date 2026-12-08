import type { MapLayer } from "../../shared/types.ts";
import type { PanelSafeInsets } from "./cheat-sheet.ts";

export type LayerToggleHandler = (layerId: string, visible: boolean) => void;
export type LayerBulkChangeHandler = (
  visibleLayers: ReadonlySet<string>,
) => void;

export interface LayerPanelOptions {
  readonly panel: HTMLElement;
  readonly container: HTMLElement;
  readonly toggleBtn: HTMLButtonElement;
  readonly countBadge: HTMLElement;
  readonly closeBtn: HTMLButtonElement;
  readonly allBtn: HTMLButtonElement;
  readonly defaultsBtn: HTMLButtonElement;
  readonly dragHandle: HTMLElement;
  readonly listContainer: HTMLElement;
  readonly footerStatus: HTMLElement;
  readonly onToggle: LayerToggleHandler;
  readonly onBulkChange: LayerBulkChangeHandler;
  readonly getInsets?: () => PanelSafeInsets;
}

/**
 * Draggable floating Map Layers window (Hotkey: L).
 * Replaces the old bottom map-layer bar so the radar scope gets maximum
 * vertical space while displaying full, untruncated layer names.
 */
export class LayerPanel {
  readonly #panel: HTMLElement;
  readonly #container: HTMLElement;
  readonly #toggleBtn: HTMLButtonElement;
  readonly #countBadge: HTMLElement;
  readonly #closeBtn: HTMLButtonElement;
  readonly #allBtn: HTMLButtonElement;
  readonly #defaultsBtn: HTMLButtonElement;
  readonly #dragHandle: HTMLElement;
  readonly #listContainer: HTMLElement;
  readonly #footerStatus: HTMLElement;
  readonly #onToggle: LayerToggleHandler;
  readonly #onBulkChange: LayerBulkChangeHandler;
  readonly #getInsets: () => PanelSafeInsets;

  #layers: readonly MapLayer[] = [];
  #buttons = new Map<string, HTMLButtonElement>();
  #visibleLayers = new Set<string>();

  #open = false;
  #hasCustomPos = false;
  #dragging = false;
  #pointerId: number | null = null;
  #dragOffsetX = 0;
  #dragOffsetY = 0;

  constructor(options: LayerPanelOptions) {
    this.#panel = options.panel;
    this.#container = options.container;
    this.#toggleBtn = options.toggleBtn;
    this.#countBadge = options.countBadge;
    this.#closeBtn = options.closeBtn;
    this.#allBtn = options.allBtn;
    this.#defaultsBtn = options.defaultsBtn;
    this.#dragHandle = options.dragHandle;
    this.#listContainer = options.listContainer;
    this.#footerStatus = options.footerStatus;
    this.#onToggle = options.onToggle;
    this.#onBulkChange = options.onBulkChange;
    this.#getInsets = options.getInsets ?? (() => ({ top: 0, bottom: 0 }));

    this.#bindEvents();
    this.#renderEmpty();
    this.#syncUi();
  }

  get isOpen(): boolean {
    return this.#open;
  }

  toggle(): boolean {
    this.setOpen(!this.#open);
    return this.#open;
  }

  setOpen(open: boolean): void {
    if (this.#open === open) return;
    this.#open = open;
    this.#syncUi();
    if (open) {
      this.clampIntoBounds();
    }
  }

  /** Re-clamp a dragged panel inside the safe area between floating bars. */
  clampIntoBounds(): void {
    if (!this.#open || !this.#hasCustomPos) return;
    const containerRect = this.#container.getBoundingClientRect();
    const panelRect = this.#panel.getBoundingClientRect();
    const insets = this.#getInsets();
    const minLeft = 8;
    const maxLeft = Math.max(
      minLeft,
      containerRect.width - panelRect.width - 8,
    );
    const minTop = insets.top + 8;
    const maxTop = Math.max(
      minTop,
      containerRect.height - insets.bottom - panelRect.height - 8,
    );
    const curLeft = panelRect.left - containerRect.left;
    const curTop = panelRect.top - containerRect.top;
    this.#panel.style.left = `${
      Math.round(Math.max(minLeft, Math.min(maxLeft, curLeft)))
    }px`;
    this.#panel.style.top = `${
      Math.round(Math.max(minTop, Math.min(maxTop, curTop)))
    }px`;
    this.#panel.style.right = "auto";
    this.#panel.style.bottom = "auto";
  }

  setLayers(
    layers: readonly MapLayer[],
    visibleLayers: ReadonlySet<string>,
  ): void {
    this.#layers = layers;
    this.#visibleLayers = new Set(visibleLayers);
    this.#buttons.clear();
    this.#listContainer.replaceChildren();

    if (layers.length === 0) {
      this.#renderEmpty();
      return;
    }

    for (const layer of layers) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "layer-item";
      btn.dataset.layerId = layer.id;
      btn.title = `${layer.name} (${layer.id}) — ${layer.elements.length} ${
        layer.elements.length === 1 ? "element" : "elements"
      }`;

      const check = document.createElement("span");
      check.className = "layer-item__check";
      check.setAttribute("aria-hidden", "true");

      const name = document.createElement("span");
      name.className = "layer-item__name";
      name.textContent = layer.name;

      const meta = document.createElement("span");
      meta.className = "layer-item__meta";
      meta.textContent = String(layer.elements.length);

      btn.append(check, name, meta);

      const isActive = this.#visibleLayers.has(layer.id);
      this.#applyItemState(btn, isActive);

      btn.addEventListener("click", () => {
        const nextVisible = !this.#visibleLayers.has(layer.id);
        if (nextVisible) {
          this.#visibleLayers.add(layer.id);
        } else {
          this.#visibleLayers.delete(layer.id);
        }
        this.#applyItemState(btn, nextVisible);
        this.#syncCounts();
        btn.blur();
        this.#onToggle(layer.id, nextVisible);
      });

      this.#buttons.set(layer.id, btn);
      this.#listContainer.appendChild(btn);
    }

    this.#syncCounts();
    if (this.#open) {
      this.clampIntoBounds();
    }
  }

  updateVisible(visibleLayers: ReadonlySet<string>): void {
    this.#visibleLayers = new Set(visibleLayers);
    for (const [layerId, btn] of this.#buttons) {
      this.#applyItemState(btn, this.#visibleLayers.has(layerId));
    }
    this.#syncCounts();
  }

  clear(): void {
    this.#layers = [];
    this.#buttons.clear();
    this.#visibleLayers.clear();
    this.#renderEmpty();
  }

  #renderEmpty(): void {
    this.#listContainer.replaceChildren();
    const empty = document.createElement("div");
    empty.className = "layers-empty";
    empty.textContent = "Connect to load sector map layers.";
    this.#listContainer.appendChild(empty);
    this.#syncCounts();
  }

  #applyItemState(btn: HTMLButtonElement, active: boolean): void {
    btn.setAttribute("aria-pressed", active ? "true" : "false");
    btn.classList.toggle("is-active", active);
  }

  #syncCounts(): void {
    const total = this.#layers.length;
    const active =
      this.#layers.filter((l) => this.#visibleLayers.has(l.id)).length;

    const hasLayers = total > 0;
    this.#allBtn.disabled = !hasLayers || active === total;
    this.#defaultsBtn.disabled = !hasLayers;

    if (!hasLayers) {
      this.#countBadge.hidden = true;
      this.#countBadge.textContent = "";
      this.#footerStatus.textContent = "No map loaded";
    } else {
      this.#countBadge.hidden = false;
      this.#countBadge.textContent = `${active}/${total}`;
      this.#footerStatus.textContent =
        `${active} of ${total} active · Press D for map labels`;
    }
  }

  #syncUi(): void {
    this.#panel.hidden = !this.#open;
    this.#toggleBtn.setAttribute("aria-pressed", String(this.#open));
    this.#toggleBtn.classList.toggle("is-active", this.#open);
  }

  #bindEvents(): void {
    this.#toggleBtn.addEventListener("click", () => {
      this.toggle();
      this.#toggleBtn.blur();
    });

    this.#closeBtn.addEventListener("click", () => {
      this.setOpen(false);
      this.#closeBtn.blur();
    });

    this.#allBtn.addEventListener("click", () => {
      if (this.#layers.length === 0) return;
      const next = new Set(this.#layers.map((l) => l.id));
      this.updateVisible(next);
      this.#allBtn.blur();
      this.#onBulkChange(next);
    });

    this.#defaultsBtn.addEventListener("click", () => {
      if (this.#layers.length === 0) return;
      const next = new Set(
        this.#layers.filter((l) => l.defaultVisible).map((l) => l.id),
      );
      this.updateVisible(next);
      this.#defaultsBtn.blur();
      this.#onBulkChange(next);
    });

    const stopPropagation = (ev: Event) => {
      ev.stopPropagation();
    };
    this.#panel.addEventListener("pointerdown", stopPropagation);
    this.#panel.addEventListener("wheel", stopPropagation);
    this.#panel.addEventListener("dblclick", stopPropagation);

    this.#dragHandle.addEventListener("pointerdown", (ev: PointerEvent) => {
      if (ev.button !== 0) return;
      if (
        ev.target instanceof HTMLElement &&
        ev.target.closest("button") !== null
      ) {
        return;
      }
      ev.preventDefault();
      ev.stopPropagation();

      const panelRect = this.#panel.getBoundingClientRect();
      this.#dragging = true;
      this.#pointerId = ev.pointerId;
      this.#dragOffsetX = ev.clientX - panelRect.left;
      this.#dragOffsetY = ev.clientY - panelRect.top;
      this.#dragHandle.setPointerCapture(ev.pointerId);
      this.#panel.classList.add("is-dragging");
    });

    this.#dragHandle.addEventListener("pointermove", (ev: PointerEvent) => {
      if (!this.#dragging || ev.pointerId !== this.#pointerId) return;
      const containerRect = this.#container.getBoundingClientRect();
      const panelWidth = this.#panel.offsetWidth;
      const panelHeight = this.#panel.offsetHeight;
      const insets = this.#getInsets();

      const rawLeft = ev.clientX - containerRect.left - this.#dragOffsetX;
      const rawTop = ev.clientY - containerRect.top - this.#dragOffsetY;
      const maxLeft = Math.max(8, containerRect.width - panelWidth - 8);
      const minTop = insets.top + 8;
      const maxTop = Math.max(
        minTop,
        containerRect.height - insets.bottom - panelHeight - 8,
      );

      const clampedLeft = Math.max(8, Math.min(maxLeft, rawLeft));
      const clampedTop = Math.max(minTop, Math.min(maxTop, rawTop));

      this.#hasCustomPos = true;
      this.#panel.style.left = `${Math.round(clampedLeft)}px`;
      this.#panel.style.top = `${Math.round(clampedTop)}px`;
      this.#panel.style.right = "auto";
      this.#panel.style.bottom = "auto";
    });

    const endDrag = (ev: PointerEvent) => {
      if (!this.#dragging || ev.pointerId !== this.#pointerId) return;
      this.#dragging = false;
      this.#pointerId = null;
      this.#panel.classList.remove("is-dragging");
      try {
        this.#dragHandle.releasePointerCapture(ev.pointerId);
      } catch {
        // Ignore if capture already released
      }
    };

    this.#dragHandle.addEventListener("pointerup", endDrag);
    this.#dragHandle.addEventListener("pointercancel", endDrag);
  }
}
