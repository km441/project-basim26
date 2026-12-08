export type MessageSeverity = "info" | "pilot" | "warn" | "error";

export interface MessageLineOptions {
  readonly messageEl: HTMLElement;
  readonly formEl: HTMLFormElement;
  readonly inputEl: HTMLInputElement;
  readonly submitBtn: HTMLButtonElement;
  readonly timeoutMs: number;
  readonly onSubmitCommand: (text: string) => void;
}

/**
 * Auto-clearing Message Line (Req. 36) paired with an always-visible compact inline
 * text command input (blurs cleanly on Enter/Escape so Space PTT never collides).
 */
export class MessageLine {
  readonly #opts: MessageLineOptions;
  #clearTimer: ReturnType<typeof globalThis.setTimeout> | undefined;

  constructor(options: MessageLineOptions) {
    this.#opts = options;
    this.#bindForm();
  }

  show(
    text: string,
    severity: MessageSeverity = "info",
    sticky = false,
  ): void {
    if (this.#clearTimer !== undefined) {
      globalThis.clearTimeout(this.#clearTimer);
      this.#clearTimer = undefined;
    }

    const el = this.#opts.messageEl;
    el.textContent = text;
    el.className = `message-line message-line--${severity}`;

    if (!sticky && text.length > 0 && this.#opts.timeoutMs > 0) {
      this.#clearTimer = globalThis.setTimeout(() => {
        el.textContent = "";
        el.className = "message-line";
        this.#clearTimer = undefined;
      }, this.#opts.timeoutMs);
    }
  }

  clear(): void {
    if (this.#clearTimer !== undefined) {
      globalThis.clearTimeout(this.#clearTimer);
      this.#clearTimer = undefined;
    }
    this.#opts.messageEl.textContent = "";
    this.#opts.messageEl.className = "message-line";
  }

  setCommandEnabled(enabled: boolean): void {
    this.#opts.inputEl.disabled = !enabled;
    this.#opts.submitBtn.disabled = !enabled;
    if (!enabled) {
      this.#opts.inputEl.blur();
    }
  }

  #bindForm(): void {
    this.#opts.formEl.addEventListener("submit", (ev: SubmitEvent) => {
      ev.preventDefault();
      const raw = this.#opts.inputEl.value.trim();
      if (!raw) {
        this.#opts.inputEl.blur();
        return;
      }
      this.#opts.inputEl.value = "";
      this.#opts.inputEl.blur();
      this.#opts.onSubmitCommand(raw);
    });

    this.#opts.inputEl.addEventListener("keydown", (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        this.#opts.inputEl.blur();
      }
    });
  }
}
