import type { VoiceReadbackMessage } from "../../shared/protocol.ts";

export const DEFAULT_CONVERSATION_SETTLE_DELAY_MS = 800;
export const DEFAULT_PENDING_RESPONSE_TIMEOUT_MS = 15_000;

export interface ConversationTrackerOptions {
  readonly enabled: boolean;
  /**
   * Brief quiet-channel grace window (ms) after PTT/TTS finishes before
   * delivering a postponed initial radio contact. Also bridges the short async
   * window between PTT release and WAV encoding / Browser STT transcript flush.
   * Default: 800 ms.
   */
  readonly settleDelayMs?: number;
  /**
   * Safety timeout (ms) for an unanswered clearance so postponed check-ins can
   * never be permanently blocked if a backend response is lost.
   * Default: 15000 ms.
   */
  readonly pendingResponseTimeoutMs?: number;
  readonly onDeliverCheckin: (msg: VoiceReadbackMessage) => void;
  readonly onDeferredCountChange?: (count: number) => void;
}

export function isInitialRadioContact(msg: VoiceReadbackMessage): boolean {
  return msg.payload.commandSummary === "CHECK-IN";
}

/**
 * Advanced client-side conversation tracker for early ATC training.
 *
 * When enabled, postpones incoming initial radio contacts (`CHECK-IN`) while
 * the trainee is actively talking (PTT held + release tail), waiting for a
 * pilot's response to an in-flight clearance, or listening to a pilot TTS
 * transmission, plus a short quiet-channel settle pause. Postponed check-ins
 * are delivered FIFO one at a time once the frequency is clear.
 */
export class ConversationTracker {
  readonly #settleDelayMs: number;
  readonly #pendingResponseTimeoutMs: number;
  readonly #onDeliverCheckin: (msg: VoiceReadbackMessage) => void;
  readonly #onDeferredCountChange: ((count: number) => void) | undefined;

  #enabled: boolean;
  #simRunning = false;
  #pttActive = false;
  #ttsActive = false;
  readonly #pendingTimers: ReturnType<typeof globalThis.setTimeout>[] = [];
  readonly #deferred: VoiceReadbackMessage[] = [];
  #cooldownTimer: ReturnType<typeof globalThis.setTimeout> | undefined;

  constructor(options: ConversationTrackerOptions) {
    this.#enabled = options.enabled;
    this.#settleDelayMs = Math.max(
      0,
      Math.round(
        options.settleDelayMs ?? DEFAULT_CONVERSATION_SETTLE_DELAY_MS,
      ),
    );
    this.#pendingResponseTimeoutMs = Math.max(
      100,
      Math.round(
        options.pendingResponseTimeoutMs ??
          DEFAULT_PENDING_RESPONSE_TIMEOUT_MS,
      ),
    );
    this.#onDeliverCheckin = options.onDeliverCheckin;
    this.#onDeferredCountChange = options.onDeferredCountChange;
  }

  get enabled(): boolean {
    return this.#enabled;
  }

  get deferredCount(): number {
    return this.#deferred.length;
  }

  get isConversationActive(): boolean {
    return this.#pttActive || this.#ttsActive || this.#pendingTimers.length > 0;
  }

  get isChannelBusy(): boolean {
    return this.isConversationActive || this.#cooldownTimer !== undefined;
  }

  setEnabled(enabled: boolean): void {
    if (this.#enabled === enabled) return;
    this.#enabled = enabled;
    if (!enabled) {
      this.#clearCooldownTimer();
      if (this.#simRunning && this.#deferred.length > 0) {
        this.#flushAllDeferred();
      }
    }
  }

  setSimRunning(running: boolean): void {
    if (this.#simRunning === running) return;
    this.#simRunning = running;
    if (!running) {
      this.#clearCooldownTimer();
      return;
    }
    if (!this.#enabled && this.#deferred.length > 0) {
      this.#flushAllDeferred();
      return;
    }
    if (
      this.#enabled &&
      this.#deferred.length > 0 &&
      !this.isConversationActive
    ) {
      this.#startCooldownTimer();
    }
  }

  setPttActive(active: boolean): void {
    if (this.#pttActive === active) return;
    this.#pttActive = active;
    if (active) {
      this.#clearCooldownTimer();
    } else if (this.#enabled && !this.isConversationActive) {
      this.#startCooldownTimer();
    }
  }

  setTtsActive(active: boolean): void {
    if (this.#ttsActive === active) return;
    this.#ttsActive = active;
    if (active) {
      this.#clearCooldownTimer();
    } else if (this.#enabled && !this.isConversationActive) {
      this.#startCooldownTimer();
    }
  }

  noteClearanceSent(): void {
    this.#clearCooldownTimer();
    const timer = globalThis.setTimeout(() => {
      const idx = this.#pendingTimers.indexOf(timer);
      if (idx !== -1) {
        this.#pendingTimers.splice(idx, 1);
      }
      if (
        this.#enabled &&
        this.#simRunning &&
        !this.isConversationActive &&
        this.#deferred.length > 0
      ) {
        this.#startCooldownTimer();
      }
    }, this.#pendingResponseTimeoutMs);
    this.#pendingTimers.push(timer);
  }

  /**
   * Process an incoming `voice:readback` message.
   * Returns `true` if the caller should display & speak it immediately, or
   * `false` if it is an initial radio contact postponed until the channel is clear.
   */
  handleReadback(msg: VoiceReadbackMessage): boolean {
    if (isInitialRadioContact(msg)) {
      if (!this.#enabled) {
        return true;
      }
      if (
        this.#simRunning &&
        !this.isChannelBusy &&
        this.#deferred.length === 0
      ) {
        return true;
      }
      this.#deferred.push(msg);
      this.#emitDeferredCount();
      if (this.#simRunning && !this.isChannelBusy) {
        this.#startCooldownTimer();
      }
      return false;
    }

    // Non-check-in readback: direct reply to a user clearance
    this.#consumeOnePendingResponse();

    // If the controller proactively identified an aircraft whose check-in was
    // postponed, drop the now-redundant deferred check-in for that callsign.
    if (
      msg.payload.accepted &&
      msg.payload.callsign &&
      msg.payload.commandSummary?.includes("IDENT") &&
      this.#deferred.length > 0
    ) {
      const cs = msg.payload.callsign.toUpperCase();
      const prevLen = this.#deferred.length;
      for (let i = this.#deferred.length - 1; i >= 0; i--) {
        if (this.#deferred[i].payload.callsign?.toUpperCase() === cs) {
          this.#deferred.splice(i, 1);
        }
      }
      if (this.#deferred.length !== prevLen) {
        this.#emitDeferredCount();
      }
    }

    // If TTS does not activate (e.g. headless browser), ensure queued check-ins
    // still drain once no other clearance is pending.
    if (
      this.#enabled &&
      this.#simRunning &&
      !this.isConversationActive &&
      this.#deferred.length > 0
    ) {
      this.#startCooldownTimer();
    }

    return true;
  }

  /** Clear queued check-ins & timers on exercise terminate / disconnect. */
  resetSession(): void {
    this.#simRunning = false;
    this.#pttActive = false;
    this.#ttsActive = false;
    this.#clearCooldownTimer();
    this.#clearPendingTimers();
    if (this.#deferred.length > 0) {
      this.#deferred.length = 0;
      this.#emitDeferredCount();
    }
  }

  dispose(): void {
    this.resetSession();
  }

  #consumeOnePendingResponse(): void {
    const oldest = this.#pendingTimers.shift();
    if (oldest !== undefined) {
      globalThis.clearTimeout(oldest);
    }
  }

  #startCooldownTimer(): void {
    this.#clearCooldownTimer();
    if (this.#settleDelayMs <= 0) {
      this.#onCooldownElapsed();
      return;
    }
    this.#cooldownTimer = globalThis.setTimeout(() => {
      this.#cooldownTimer = undefined;
      this.#onCooldownElapsed();
    }, this.#settleDelayMs);
  }

  #onCooldownElapsed(): void {
    if (
      !this.#enabled ||
      !this.#simRunning ||
      this.isConversationActive ||
      this.#deferred.length === 0
    ) {
      return;
    }
    const next = this.#deferred.shift();
    this.#emitDeferredCount();
    if (next) {
      this.#onDeliverCheckin(next);
    }
    // If TTS did not become active synchronously (e.g. unsupported) and more
    // check-ins remain, schedule the next delivery after another settle pause.
    if (
      this.#enabled &&
      this.#simRunning &&
      !this.isChannelBusy &&
      this.#deferred.length > 0
    ) {
      this.#startCooldownTimer();
    }
  }

  #flushAllDeferred(): void {
    if (this.#deferred.length === 0) return;
    const queued = this.#deferred.splice(0, this.#deferred.length);
    this.#emitDeferredCount();
    for (const msg of queued) {
      this.#onDeliverCheckin(msg);
    }
  }

  #clearCooldownTimer(): void {
    if (this.#cooldownTimer !== undefined) {
      globalThis.clearTimeout(this.#cooldownTimer);
      this.#cooldownTimer = undefined;
    }
  }

  #clearPendingTimers(): void {
    while (this.#pendingTimers.length > 0) {
      const t = this.#pendingTimers.pop();
      if (t !== undefined) {
        globalThis.clearTimeout(t);
      }
    }
  }

  #emitDeferredCount(): void {
    this.#onDeferredCountChange?.(this.#deferred.length);
  }
}
