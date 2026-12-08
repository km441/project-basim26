/**
 * Draggable floating ICAO Doc 4444 Phraseology Cheat Sheet overlay.
 * Isolates pointer/wheel events so dragging or scrolling the sheet never
 * pans or zooms the underlying radar viewport.
 */
export class CheatSheetPanel {
  readonly #panel: HTMLElement;
  readonly #container: HTMLElement;
  readonly #toggleBtn: HTMLButtonElement;
  readonly #closeBtn: HTMLButtonElement;
  readonly #dragHandle: HTMLElement;

  #open = false;
  #dragging = false;
  #pointerId: number | null = null;
  #dragOffsetX = 0;
  #dragOffsetY = 0;

  constructor(
    panel: HTMLElement,
    container: HTMLElement,
    toggleBtn: HTMLButtonElement,
    closeBtn: HTMLButtonElement,
    dragHandle: HTMLElement,
  ) {
    this.#panel = panel;
    this.#container = container;
    this.#toggleBtn = toggleBtn;
    this.#closeBtn = closeBtn;
    this.#dragHandle = dragHandle;

    this.#bindEvents();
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
  }

  #syncUi(): void {
    this.#panel.hidden = !this.#open;
    this.#toggleBtn.setAttribute("aria-pressed", String(this.#open));
    this.#toggleBtn.classList.toggle("is-active", this.#open);
  }

  #bindEvents(): void {
    this.#toggleBtn.addEventListener("click", () => {
      this.toggle();
    });

    this.#closeBtn.addEventListener("click", () => {
      this.setOpen(false);
    });

    // Prevent radar pan/zoom when interacting anywhere inside the cheat sheet
    const stopPropagation = (ev: Event) => {
      ev.stopPropagation();
    };
    this.#panel.addEventListener("pointerdown", stopPropagation);
    this.#panel.addEventListener("wheel", stopPropagation);
    this.#panel.addEventListener("dblclick", stopPropagation);

    // Drag header to reposition panel within radar container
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

      const rawLeft = ev.clientX - containerRect.left - this.#dragOffsetX;
      const rawTop = ev.clientY - containerRect.top - this.#dragOffsetY;
      const maxLeft = Math.max(8, containerRect.width - panelWidth - 8);
      const maxTop = Math.max(8, containerRect.height - panelHeight - 8);

      const clampedLeft = Math.max(8, Math.min(maxLeft, rawLeft));
      const clampedTop = Math.max(8, Math.min(maxTop, rawTop));

      this.#panel.style.left = `${Math.round(clampedLeft)}px`;
      this.#panel.style.top = `${Math.round(clampedTop)}px`;
      this.#panel.style.right = "auto";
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
