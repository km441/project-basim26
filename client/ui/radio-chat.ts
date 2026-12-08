import { formatSimClock } from "../radar/dynamic-radar-renderer.ts";

export interface ControllerChatEntry {
  readonly id: number;
  readonly kind: "controller";
  text: string;
  pending: boolean;
  callsign: string | null;
  readonly simTimeSec: number;
}

export interface AircraftChatEntry {
  readonly id: number;
  readonly kind: "aircraft";
  readonly callsign: string | null;
  readonly text: string;
  readonly accepted: boolean;
  readonly commandSummary?: string;
  readonly simTimeSec: number;
}

export interface SystemChatEntry {
  readonly id: number;
  readonly kind: "system";
  readonly text: string;
  readonly simTimeSec: number;
}

export type RadioChatEntry =
  | ControllerChatEntry
  | AircraftChatEntry
  | SystemChatEntry;

export interface AircraftReadbackInput {
  readonly callsign: string | null;
  readonly accepted: boolean;
  readonly commandSummary?: string;
  readonly pilotText: string;
  readonly transcript?: string;
}

const CALLSIGN_COLOR_SLOTS = 6;

/** Stable color slot [0..5] per callsign so each aircraft keeps a consistent tint. */
export function callsignColorSlot(callsign: string): number {
  let hash = 0;
  for (let i = 0; i < callsign.length; i++) {
    hash = (hash * 31 + callsign.charCodeAt(i)) >>> 0;
  }
  return hash % CALLSIGN_COLOR_SLOTS;
}

/**
 * Pure, DOM-free conversation state store backing the floating Radio
 * Conversations panel. Tracks controller/aircraft chat bubbles, pending
 * AI Audio transcriptions, callsign attribution, and filter chips.
 */
export class RadioChatStore {
  #nextId = 1;
  readonly #entries: RadioChatEntry[] = [];
  readonly #pendingControllerIds: number[] = [];
  readonly #untaggedControllerIds: number[] = [];
  readonly #callsignOrder: string[] = [];
  #filterCallsign: string | null = null;

  get entries(): readonly RadioChatEntry[] {
    return this.#entries;
  }

  get filterCallsign(): string | null {
    return this.#filterCallsign;
  }

  setFilterCallsign(callsign: string | null): void {
    if (callsign === null) {
      this.#filterCallsign = null;
      return;
    }
    const upper = callsign.trim().toUpperCase();
    this.#filterCallsign = this.#callsignOrder.includes(upper) ? upper : null;
  }

  getCallsigns(): readonly string[] {
    return this.#callsignOrder;
  }

  getVisibleEntries(
    filterCallsign: string | null = this.#filterCallsign,
  ): readonly RadioChatEntry[] {
    if (!filterCallsign) {
      return this.#entries;
    }
    const target = filterCallsign.toUpperCase();
    return this.#entries.filter((entry) => {
      if (entry.kind === "system") return true;
      if (entry.kind === "controller") {
        return entry.pending || entry.callsign === target;
      }
      return entry.callsign === target;
    });
  }

  addControllerMessage(
    text: string,
    simTimeSec: number,
    callsign: string | null = null,
  ): ControllerChatEntry {
    const normalizedCs = callsign ? callsign.trim().toUpperCase() : null;
    if (normalizedCs) {
      this.#registerCallsign(normalizedCs);
    }
    const entry: ControllerChatEntry = {
      id: this.#nextId++,
      kind: "controller",
      text: text.trim(),
      pending: false,
      callsign: normalizedCs,
      simTimeSec,
    };
    this.#entries.push(entry);
    if (!normalizedCs) {
      this.#untaggedControllerIds.push(entry.id);
    }
    return entry;
  }

  addPendingControllerMessage(simTimeSec: number): ControllerChatEntry {
    const entry: ControllerChatEntry = {
      id: this.#nextId++,
      kind: "controller",
      text: "Transcribing…",
      pending: true,
      callsign: null,
      simTimeSec,
    };
    this.#entries.push(entry);
    this.#pendingControllerIds.push(entry.id);
    return entry;
  }

  /**
   * Record a delivered `voice:readback` from the server.
   * - For non-`CHECK-IN` replies: resolves any oldest pending AI Audio bubble
   *   in-place with the verbatim `transcript` + `callsign`, or back-fills
   *   `callsign` onto the oldest untagged text/Browser-STT controller bubble.
   * - Always appends the left-aligned aircraft bubble.
   */
  recordVoiceReadback(
    payload: AircraftReadbackInput,
    simTimeSec: number,
  ): AircraftChatEntry {
    const normalizedCs = payload.callsign
      ? payload.callsign.trim().toUpperCase()
      : null;
    if (normalizedCs) {
      this.#registerCallsign(normalizedCs);
    }

    const isCheckin = payload.commandSummary === "CHECK-IN";
    if (!isCheckin) {
      if (this.#pendingControllerIds.length > 0) {
        const pendingId = this.#pendingControllerIds.shift()!;
        const pendingEntry = this.#entries.find(
          (e): e is ControllerChatEntry =>
            e.kind === "controller" && e.id === pendingId,
        );
        if (pendingEntry) {
          pendingEntry.text = payload.transcript?.trim() ||
            "(unintelligible audio)";
          pendingEntry.pending = false;
          pendingEntry.callsign = normalizedCs;
        }
      } else if (this.#untaggedControllerIds.length > 0) {
        const untaggedId = this.#untaggedControllerIds.shift()!;
        const ctrlEntry = this.#entries.find(
          (e): e is ControllerChatEntry =>
            e.kind === "controller" && e.id === untaggedId,
        );
        if (ctrlEntry && normalizedCs) {
          ctrlEntry.callsign = normalizedCs;
        }
      }
    }

    const aircraftEntry: AircraftChatEntry = {
      id: this.#nextId++,
      kind: "aircraft",
      callsign: normalizedCs,
      text: payload.pilotText,
      accepted: payload.accepted,
      ...(payload.commandSummary !== undefined
        ? { commandSummary: payload.commandSummary }
        : {}),
      simTimeSec,
    };
    this.#entries.push(aircraftEntry);
    return aircraftEntry;
  }

  addSystemEvent(text: string, simTimeSec: number): SystemChatEntry {
    const entry: SystemChatEntry = {
      id: this.#nextId++,
      kind: "system",
      text,
      simTimeSec,
    };
    this.#entries.push(entry);
    return entry;
  }

  /** Remove unresolved `"Transcribing…"` bubbles (e.g. on terminate/disconnect). */
  cancelPending(): boolean {
    if (this.#pendingControllerIds.length === 0) return false;
    const pendingSet = new Set(this.#pendingControllerIds);
    this.#pendingControllerIds.length = 0;
    for (let i = this.#entries.length - 1; i >= 0; i--) {
      if (pendingSet.has(this.#entries[i].id)) {
        this.#entries.splice(i, 1);
      }
    }
    return true;
  }

  clear(): void {
    this.#entries.length = 0;
    this.#pendingControllerIds.length = 0;
    this.#untaggedControllerIds.length = 0;
    this.#callsignOrder.length = 0;
    this.#filterCallsign = null;
  }

  #registerCallsign(callsign: string): void {
    if (!this.#callsignOrder.includes(callsign)) {
      this.#callsignOrder.push(callsign);
    }
  }
}

export interface RadioChatPanelOptions {
  readonly panel: HTMLElement;
  readonly container: HTMLElement;
  readonly toggleBtn: HTMLButtonElement;
  readonly unreadBadge: HTMLElement;
  readonly clearBtn: HTMLButtonElement;
  readonly closeBtn: HTMLButtonElement;
  readonly dragHandle: HTMLElement;
  readonly filterBar: HTMLElement;
  readonly messageList: HTMLElement;
  readonly initialOpen?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly getInsets?: () => { readonly top: number; readonly bottom: number };
}

/**
 * Draggable, resizable floating modern chat overlay displaying ongoing
 * two-way ATC <-> Aircraft radio conversations (Telegram / iMessage style).
 */
export class RadioChatPanel {
  readonly #opts: RadioChatPanelOptions;
  readonly #store = new RadioChatStore();

  #open: boolean;
  #hasCustomPos = false;
  #unreadCount = 0;
  #dragging = false;
  #pointerId: number | null = null;
  #dragOffsetX = 0;
  #dragOffsetY = 0;

  constructor(options: RadioChatPanelOptions) {
    this.#opts = options;
    this.#open = options.initialOpen ?? false;

    this.#bindEvents();
    this.#syncOpenUi();
    this.#render();
  }

  get isOpen(): boolean {
    return this.#open;
  }

  get store(): RadioChatStore {
    return this.#store;
  }

  toggle(): boolean {
    this.setOpen(!this.#open);
    return this.#open;
  }

  setOpen(open: boolean): void {
    if (this.#open === open) return;
    this.#open = open;
    if (open) {
      this.#unreadCount = 0;
    }
    this.#syncOpenUi();
    if (open) {
      this.clampIntoBounds();
      this.#scrollToBottom();
    }
    this.#opts.onOpenChange?.(open);
  }

  /** Re-clamp a dragged panel inside the safe area between floating bars. */
  clampIntoBounds(): void {
    if (!this.#open || !this.#hasCustomPos) return;
    const containerRect = this.#opts.container.getBoundingClientRect();
    const panelRect = this.#opts.panel.getBoundingClientRect();
    const insets = this.#opts.getInsets?.() ?? { top: 0, bottom: 0 };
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
    this.#opts.panel.style.left = `${
      Math.round(Math.max(minLeft, Math.min(maxLeft, curLeft)))
    }px`;
    this.#opts.panel.style.top = `${
      Math.round(Math.max(minTop, Math.min(maxTop, curTop)))
    }px`;
    this.#opts.panel.style.right = "auto";
  }

  addControllerMessage(
    text: string,
    simTimeSec: number,
    callsign: string | null = null,
  ): void {
    this.#store.addControllerMessage(text, simTimeSec, callsign);
    this.#renderAndScroll();
  }

  addPendingControllerMessage(simTimeSec: number): void {
    this.#store.addPendingControllerMessage(simTimeSec);
    this.#renderAndScroll();
  }

  recordVoiceReadback(
    payload: AircraftReadbackInput,
    simTimeSec: number,
  ): void {
    this.#store.recordVoiceReadback(payload, simTimeSec);
    if (!this.#open) {
      this.#unreadCount += 1;
      this.#syncUnreadBadge();
    }
    this.#renderAndScroll();
  }

  addSystemEvent(text: string, simTimeSec: number): void {
    this.#store.addSystemEvent(text, simTimeSec);
    this.#renderAndScroll();
  }

  cancelPending(): void {
    if (this.#store.cancelPending()) {
      this.#render();
    }
  }

  clear(): void {
    this.#store.clear();
    this.#unreadCount = 0;
    this.#syncUnreadBadge();
    this.#render();
  }

  #syncOpenUi(): void {
    this.#opts.panel.hidden = !this.#open;
    this.#opts.toggleBtn.setAttribute("aria-pressed", String(this.#open));
    this.#opts.toggleBtn.classList.toggle("is-active", this.#open);
    this.#syncUnreadBadge();
  }

  #syncUnreadBadge(): void {
    if (!this.#open && this.#unreadCount > 0) {
      this.#opts.unreadBadge.textContent = this.#unreadCount > 99
        ? "99+"
        : String(this.#unreadCount);
      this.#opts.unreadBadge.hidden = false;
    } else {
      this.#opts.unreadBadge.textContent = "";
      this.#opts.unreadBadge.hidden = true;
    }
  }

  #renderAndScroll(): void {
    const list = this.#opts.messageList;
    const isNearBottom = list.scrollHeight - list.scrollTop -
        list.clientHeight < 40;
    this.#render();
    if (isNearBottom) {
      this.#scrollToBottom();
    }
  }

  #scrollToBottom(): void {
    const list = this.#opts.messageList;
    list.scrollTop = list.scrollHeight;
  }

  #render(): void {
    this.#renderFilterChips();
    this.#renderMessages();
  }

  #renderFilterChips(): void {
    const bar = this.#opts.filterBar;
    const callsigns = this.#store.getCallsigns();
    const active = this.#store.filterCallsign;

    bar.textContent = "";

    const makeChip = (label: string, value: string | null) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "rchat-chip";
      const isSelected = active === value;
      btn.classList.toggle("is-active", isSelected);
      btn.setAttribute("aria-pressed", String(isSelected));
      if (value !== null) {
        btn.dataset.colorSlot = String(callsignColorSlot(value));
      }
      btn.textContent = label;
      btn.addEventListener("click", () => {
        this.#store.setFilterCallsign(value);
        this.#render();
        this.#scrollToBottom();
        btn.blur();
      });
      return btn;
    };

    bar.appendChild(makeChip("All", null));
    for (const cs of callsigns) {
      bar.appendChild(makeChip(cs, cs));
    }
  }

  #renderMessages(): void {
    const list = this.#opts.messageList;
    const visible = this.#store.getVisibleEntries();
    list.textContent = "";

    if (visible.length === 0) {
      const empty = document.createElement("div");
      empty.className = "rchat-empty";
      empty.textContent = this.#store.filterCallsign
        ? `No transmissions for ${this.#store.filterCallsign} yet.`
        : "No radio transmissions yet. Hold Space (PTT) or wait for aircraft check-ins.";
      list.appendChild(empty);
      return;
    }

    for (const entry of visible) {
      if (entry.kind === "system") {
        const divider = document.createElement("div");
        divider.className = "rchat-system";
        const pill = document.createElement("span");
        pill.className = "rchat-system-pill";
        pill.textContent = `${entry.text} · ${
          formatSimClock(entry.simTimeSec)
        }`;
        divider.appendChild(pill);
        list.appendChild(divider);
        continue;
      }

      if (entry.kind === "controller") {
        const row = document.createElement("div");
        row.className = "rchat-row rchat-row--controller";

        const bubble = document.createElement("div");
        bubble.className = entry.pending
          ? "rchat-bubble rchat-bubble--controller is-pending"
          : "rchat-bubble rchat-bubble--controller";

        const meta = document.createElement("div");
        meta.className = "rchat-meta";
        const sender = document.createElement("span");
        sender.className = "rchat-sender rchat-sender--atc";
        sender.textContent = entry.callsign ? `ATC → ${entry.callsign}` : "ATC";
        const time = document.createElement("span");
        time.className = "rchat-time";
        time.textContent = formatSimClock(entry.simTimeSec);
        meta.append(sender, time);

        const body = document.createElement("div");
        body.className = "rchat-text";
        body.textContent = entry.text;

        bubble.append(meta, body);
        row.appendChild(bubble);
        list.appendChild(row);
        continue;
      }

      // Aircraft bubble (left side)
      const row = document.createElement("div");
      row.className = "rchat-row rchat-row--aircraft";

      const bubble = document.createElement("div");
      bubble.className = entry.accepted
        ? "rchat-bubble rchat-bubble--aircraft"
        : "rchat-bubble rchat-bubble--aircraft is-rejected";

      const meta = document.createElement("div");
      meta.className = "rchat-meta";

      const sender = document.createElement("span");
      sender.className = "rchat-sender";
      if (entry.callsign) {
        sender.textContent = entry.callsign;
        sender.dataset.colorSlot = String(callsignColorSlot(entry.callsign));
      } else {
        sender.textContent = "Station";
      }
      meta.appendChild(sender);

      if (entry.commandSummary || !entry.accepted) {
        const tag = document.createElement("span");
        const isCheckin = entry.commandSummary === "CHECK-IN";
        tag.className = !entry.accepted
          ? "rchat-tag rchat-tag--warn"
          : isCheckin
          ? "rchat-tag rchat-tag--checkin"
          : "rchat-tag rchat-tag--ok";
        tag.textContent = entry.commandSummary ?? "SAY AGAIN";
        meta.appendChild(tag);
      }

      const time = document.createElement("span");
      time.className = "rchat-time";
      time.textContent = formatSimClock(entry.simTimeSec);
      meta.appendChild(time);

      const body = document.createElement("div");
      body.className = "rchat-text";
      body.textContent = entry.text;

      bubble.append(meta, body);
      row.appendChild(bubble);
      list.appendChild(row);
    }
  }

  #bindEvents(): void {
    this.#opts.toggleBtn.addEventListener("click", () => {
      this.toggle();
      this.#opts.toggleBtn.blur();
    });

    this.#opts.closeBtn.addEventListener("click", () => {
      this.setOpen(false);
    });

    this.#opts.clearBtn.addEventListener("click", () => {
      this.clear();
      this.#opts.clearBtn.blur();
    });

    // Isolate pointer/wheel/dblclick events so interacting with the chat window
    // never pans or zooms the underlying radar viewport.
    const stopPropagation = (ev: Event) => {
      ev.stopPropagation();
    };
    this.#opts.panel.addEventListener("pointerdown", stopPropagation);
    this.#opts.panel.addEventListener("wheel", stopPropagation);
    this.#opts.panel.addEventListener("dblclick", stopPropagation);

    // Drag header to reposition panel within radar container
    this.#opts.dragHandle.addEventListener(
      "pointerdown",
      (ev: PointerEvent) => {
        if (ev.button !== 0) return;
        if (
          ev.target instanceof HTMLElement &&
          ev.target.closest("button") !== null
        ) {
          return;
        }
        ev.preventDefault();
        ev.stopPropagation();

        const panelRect = this.#opts.panel.getBoundingClientRect();
        this.#dragging = true;
        this.#pointerId = ev.pointerId;
        this.#dragOffsetX = ev.clientX - panelRect.left;
        this.#dragOffsetY = ev.clientY - panelRect.top;
        this.#opts.dragHandle.setPointerCapture(ev.pointerId);
        this.#opts.panel.classList.add("is-dragging");
      },
    );

    this.#opts.dragHandle.addEventListener(
      "pointermove",
      (ev: PointerEvent) => {
        if (!this.#dragging || ev.pointerId !== this.#pointerId) return;
        const containerRect = this.#opts.container.getBoundingClientRect();
        const panelWidth = this.#opts.panel.offsetWidth;
        const panelHeight = this.#opts.panel.offsetHeight;
        const insets = this.#opts.getInsets?.() ?? { top: 0, bottom: 0 };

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
        this.#opts.panel.style.left = `${Math.round(clampedLeft)}px`;
        this.#opts.panel.style.top = `${Math.round(clampedTop)}px`;
        this.#opts.panel.style.right = "auto";
      },
    );

    const endDrag = (ev: PointerEvent) => {
      if (!this.#dragging || ev.pointerId !== this.#pointerId) return;
      this.#dragging = false;
      this.#pointerId = null;
      this.#opts.panel.classList.remove("is-dragging");
      try {
        this.#opts.dragHandle.releasePointerCapture(ev.pointerId);
      } catch {
        // Ignore if capture already released
      }
    };

    this.#opts.dragHandle.addEventListener("pointerup", endDrag);
    this.#opts.dragHandle.addEventListener("pointercancel", endDrag);
  }
}
