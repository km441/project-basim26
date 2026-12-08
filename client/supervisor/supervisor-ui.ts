import type { ExerciseSummary, SimState } from "../../shared/types.ts";
import { deriveControlStates, type SupervisorControlContext } from "./fsm.ts";

export interface SupervisorDomRefs {
  readonly exerciseSelect: HTMLSelectElement;
  readonly voiceSelect: HTMLSelectElement;
  readonly loadBtn: HTMLButtonElement;
  readonly runBtn: HTMLButtonElement;
  readonly speedSelect: HTMLSelectElement;
  readonly pauseBtn: HTMLButtonElement;
  readonly terminateBtn: HTMLButtonElement;
  readonly connectBtn: HTMLButtonElement;
  readonly fullscreenBtn: HTMLButtonElement;
  readonly playbackBtn: HTMLButtonElement;
}

export interface SupervisorUiCallbacks {
  readonly onConnect: () => void;
  readonly onDisconnect: () => void;
  readonly onSelectExercise: (exerciseId: string) => void;
  readonly onSelectVoice: (voiceModel: string) => void;
  readonly onLoad: () => void;
  readonly onRunOrResume: () => void;
  readonly onSpeedChange: (multiplier: number) => void;
  readonly onPause: () => void;
  readonly onTerminate: () => void;
  readonly onFullscreen: () => void;
  readonly onPlayback: () => void;
}

/**
 * Guided left-to-right Supervisor control bar (Thesis Fig. 38; Req. 1-9, 25, 34).
 * Every control's enabled state is derived strictly via `deriveControlStates`.
 */
export class SupervisorUi {
  readonly #refs: SupervisorDomRefs;
  readonly #callbacks: SupervisorUiCallbacks;
  #currentState: SimState = "disconnected";

  constructor(refs: SupervisorDomRefs, callbacks: SupervisorUiCallbacks) {
    this.#refs = refs;
    this.#callbacks = callbacks;
    this.#bindEvents();
  }

  get selectedExerciseId(): string {
    return this.#refs.exerciseSelect.value;
  }

  get selectedVoiceModel(): string {
    return this.#refs.voiceSelect.value;
  }

  setExercises(
    exercises: readonly ExerciseSummary[],
    selectedId?: string,
  ): string {
    const sel = this.#refs.exerciseSelect;
    sel.replaceChildren();

    if (exercises.length === 0) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "No exercises";
      sel.appendChild(opt);
      return "";
    }

    for (const ex of exercises) {
      const opt = document.createElement("option");
      opt.value = ex.id;
      opt.textContent = ex.kind === "adsb-live"
        ? `${ex.name} [LIVE ADS-B]`
        : ex.kind === "adsb-replay"
        ? `${ex.name} [ADS-B]`
        : ex.name;
      opt.title = ex.description;
      sel.appendChild(opt);
    }

    const match = selectedId && exercises.some((e) => e.id === selectedId)
      ? selectedId
      : exercises[0].id;
    sel.value = match;
    this.#syncExerciseTitle();
    return match;
  }

  clearExercises(): void {
    const sel = this.#refs.exerciseSelect;
    sel.replaceChildren();
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "Disconnected";
    sel.appendChild(opt);
    sel.title = "";
  }

  #syncExerciseTitle(): void {
    const sel = this.#refs.exerciseSelect;
    const selected = sel.selectedOptions[0];
    if (!selected) {
      sel.title = "";
      return;
    }
    const label = selected.textContent ?? "";
    const desc = selected.title;
    sel.title = desc ? `${label} — ${desc}` : label;
  }

  setVoiceModel(voiceModel: string): void {
    const sel = this.#refs.voiceSelect;
    for (let i = 0; i < sel.options.length; i++) {
      if (sel.options[i].value === voiceModel) {
        sel.value = voiceModel;
        return;
      }
    }
  }

  setSpeed(multiplier: number): void {
    this.#refs.speedSelect.value = String(multiplier);
  }

  render(state: SimState, ctx: SupervisorControlContext): void {
    this.#currentState = state;
    const controls = deriveControlStates(state, ctx);

    this.#refs.exerciseSelect.disabled = !controls.exerciseSelectEnabled;
    this.#refs.voiceSelect.disabled = !controls.voiceSelectEnabled;
    this.#refs.loadBtn.disabled = !controls.loadEnabled;
    this.#refs.runBtn.disabled = !controls.runEnabled;
    this.#refs.runBtn.textContent = controls.runLabel;
    this.#refs.speedSelect.disabled = !controls.speedEnabled;
    this.#refs.pauseBtn.disabled = !controls.pauseEnabled;
    this.#refs.terminateBtn.disabled = !controls.terminateEnabled;
    this.#refs.connectBtn.disabled = !controls.connectEnabled;
    this.#refs.connectBtn.textContent = controls.connectLabel;
    this.#refs.fullscreenBtn.disabled = !controls.fullscreenEnabled;
    this.#refs.playbackBtn.disabled = !controls.playbackEnabled;
  }

  #bindEvents(): void {
    this.#refs.connectBtn.addEventListener("click", () => {
      if (this.#currentState === "disconnected") {
        this.#callbacks.onConnect();
      } else {
        this.#callbacks.onDisconnect();
      }
    });

    this.#refs.exerciseSelect.addEventListener("change", () => {
      this.#syncExerciseTitle();
      this.#callbacks.onSelectExercise(this.#refs.exerciseSelect.value);
      this.#refs.exerciseSelect.blur();
    });

    this.#refs.voiceSelect.addEventListener("change", () => {
      this.#callbacks.onSelectVoice(this.#refs.voiceSelect.value);
      this.#refs.voiceSelect.blur();
    });

    this.#refs.loadBtn.addEventListener("click", () => {
      this.#callbacks.onLoad();
    });

    this.#refs.runBtn.addEventListener("click", () => {
      this.#callbacks.onRunOrResume();
    });

    this.#refs.speedSelect.addEventListener("change", () => {
      const mult = Number(this.#refs.speedSelect.value);
      if (Number.isFinite(mult)) {
        this.#callbacks.onSpeedChange(mult);
      }
      this.#refs.speedSelect.blur();
    });

    this.#refs.pauseBtn.addEventListener("click", () => {
      this.#callbacks.onPause();
    });

    this.#refs.terminateBtn.addEventListener("click", () => {
      this.#callbacks.onTerminate();
    });

    this.#refs.fullscreenBtn.addEventListener("click", () => {
      this.#callbacks.onFullscreen();
      this.#refs.fullscreenBtn.blur();
    });

    document.addEventListener("fullscreenchange", () => {
      this.#refs.fullscreenBtn.textContent = document.fullscreenElement
        ? "Exit Fullscreen"
        : "Fullscreen";
    });

    this.#refs.playbackBtn.addEventListener("click", () => {
      this.#callbacks.onPlayback();
      this.#refs.playbackBtn.blur();
    });
  }
}
