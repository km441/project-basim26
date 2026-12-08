import type { MapLayer } from "../../shared/types.ts";

export type LayerToggleHandler = (layerId: string, visible: boolean) => void;

/**
 * Compact wrapping grid of map-layer toggle buttons below the Message Line
 * (Thesis Fig. 40; Req. 26-27).
 */
export class LayerBar {
  readonly #container: HTMLElement;
  readonly #onToggle: LayerToggleHandler;
  #buttons = new Map<string, HTMLButtonElement>();
  #visibleLayers = new Set<string>();

  constructor(container: HTMLElement, onToggle: LayerToggleHandler) {
    this.#container = container;
    this.#onToggle = onToggle;
  }

  setLayers(
    layers: readonly MapLayer[],
    visibleLayers: ReadonlySet<string>,
  ): void {
    this.#container.replaceChildren();
    this.#buttons.clear();
    this.#visibleLayers = new Set(visibleLayers);

    for (const layer of layers) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "layer-btn";
      btn.dataset.layerId = layer.id;
      btn.title = `${layer.name} (${layer.id})`;

      const labelSpan = document.createElement("span");
      labelSpan.className = "layer-btn__label";
      labelSpan.textContent = layer.name;
      btn.appendChild(labelSpan);

      const isActive = this.#visibleLayers.has(layer.id);
      this.#applyButtonState(btn, isActive);

      btn.addEventListener("click", () => {
        const nextVisible = !this.#visibleLayers.has(layer.id);
        if (nextVisible) {
          this.#visibleLayers.add(layer.id);
        } else {
          this.#visibleLayers.delete(layer.id);
        }
        this.#applyButtonState(btn, nextVisible);
        btn.blur();
        this.#onToggle(layer.id, nextVisible);
      });

      this.#buttons.set(layer.id, btn);
      this.#container.appendChild(btn);
    }
  }

  updateVisible(visibleLayers: ReadonlySet<string>): void {
    this.#visibleLayers = new Set(visibleLayers);
    for (const [layerId, btn] of this.#buttons) {
      this.#applyButtonState(btn, this.#visibleLayers.has(layerId));
    }
  }

  clear(): void {
    this.#container.replaceChildren();
    this.#buttons.clear();
    this.#visibleLayers.clear();
  }

  #applyButtonState(btn: HTMLButtonElement, active: boolean): void {
    btn.setAttribute("aria-pressed", active ? "true" : "false");
    btn.classList.toggle("is-active", active);
  }
}
