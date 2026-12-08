import type {
  ServerMessage,
  VoiceReadbackMessage,
} from "../shared/protocol.ts";
import type { StereographicProjection } from "../shared/projection/stereographic.ts";
import {
  type AiBackendInfo,
  type AircraftState,
  type ExerciseSummary,
  type LevelBand,
  nextThemePreference,
  normalizePttReleaseDelayMs,
  type ParsedMap,
  resolveThemeMode,
  type ServerDefaults,
  type SimState,
  type SttEngine,
  type ThemeMode,
} from "../shared/types.ts";
import { ConversationTracker } from "./audio/conversation-tracker.ts";
import { SimAudioFacade } from "./audio/sim-audio.ts";
import { ConfigStore, DEFAULT_SERVER_DEFAULTS } from "./config/config-store.ts";
import { parseRadarMapXml } from "./map/xml-map-parser.ts";
import { RadarWsClient } from "./net/ws-client.ts";
import {
  DEFAULT_LABEL_OFFSET,
  DynamicRadarRenderer,
  type LabelOffset,
} from "./radar/dynamic-radar-renderer.ts";
import { HitRegistry } from "./radar/hit-registry.ts";
import { RadarInteractionController } from "./radar/interaction-controller.ts";
import { StaticMapRenderer } from "./radar/static-map-renderer.ts";
import { getRadarTheme } from "./radar/themes.ts";
import { RadarViewport } from "./radar/viewport.ts";
import {
  deriveControlStates,
  transitionSupervisorState,
} from "./supervisor/fsm.ts";
import { SupervisorUi } from "./supervisor/supervisor-ui.ts";
import { CheatSheetPanel } from "./ui/cheat-sheet.ts";
import { FpsMeter } from "./ui/fps-meter.ts";
import { LayerPanel } from "./ui/layer-panel.ts";
import { LevelBandSlider } from "./ui/level-bands.ts";
import { MessageLine } from "./ui/message-line.ts";
import { RadioChatPanel } from "./ui/radio-chat.ts";

function requireElement<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing required DOM element #${id}`);
  }
  return el as T;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable
  );
}

async function fetchServerDefaults(): Promise<ServerDefaults> {
  try {
    const res = await fetch("/api/config");
    if (!res.ok) return DEFAULT_SERVER_DEFAULTS;
    const data = (await res.json()) as Partial<ServerDefaults>;
    return {
      defaultExerciseId: data.defaultExerciseId ??
        DEFAULT_SERVER_DEFAULTS.defaultExerciseId,
      defaultVoiceModel: data.defaultVoiceModel ??
        DEFAULT_SERVER_DEFAULTS.defaultVoiceModel,
      messageLineTimeoutMs: data.messageLineTimeoutMs ??
        DEFAULT_SERVER_DEFAULTS.messageLineTimeoutMs,
      radarTickIntervalMs: data.radarTickIntervalMs ??
        DEFAULT_SERVER_DEFAULTS.radarTickIntervalMs,
      pttReleaseDelayMs: normalizePttReleaseDelayMs(
        data.pttReleaseDelayMs,
        DEFAULT_SERVER_DEFAULTS.pttReleaseDelayMs,
      ),
      ...(data.aiBackend ? { aiBackend: data.aiBackend } : {}),
    };
  } catch {
    return DEFAULT_SERVER_DEFAULTS;
  }
}

async function fetchMapXml(mapId: string): Promise<string> {
  const res = await fetch(`/api/maps/${encodeURIComponent(mapId)}`);
  if (!res.ok) {
    throw new Error(`Failed to fetch map "${mapId}" (HTTP ${res.status})`);
  }
  return await res.text();
}

async function bootstrap(): Promise<void> {
  const appShell = requireElement<HTMLDivElement>("app-shell");
  const topChrome = requireElement<HTMLElement>("top-chrome");
  const bottomChrome = requireElement<HTMLElement>("bottom-chrome");
  const radarContainer = requireElement<HTMLElement>("radar-container");
  const mapCanvas = requireElement<HTMLCanvasElement>("map-canvas");
  const radarCanvas = requireElement<HTMLCanvasElement>("radar-canvas");

  const mapCtxRaw = mapCanvas.getContext("2d");
  const radarCtxRaw = radarCanvas.getContext("2d");
  if (!mapCtxRaw || !radarCtxRaw) {
    throw new Error("2D canvas context unavailable");
  }
  const mapCtx: CanvasRenderingContext2D = mapCtxRaw;
  const radarCtx: CanvasRenderingContext2D = radarCtxRaw;

  const defaults = await fetchServerDefaults();
  const configStore = new ConfigStore(defaults);

  // Application state
  let simState: SimState = "disconnected";
  let exercises: readonly ExerciseSummary[] = [];
  let selectedExerciseId = "";
  let currentMap: ParsedMap | null = null;
  let currentProjection: StereographicProjection | null = null;
  let visibleLayers = new Set<string>();
  let aircraft: readonly AircraftState[] = [];
  const labelOffsets = new Map<string, LabelOffset>();
  let hoveredCallsign: string | null = null;
  let draggedCallsign: string | null = null;
  let simTimeSec = 0;
  let simSpeed = 1;
  let bannerText: string | null = "Connecting to ATC server...";
  let pttActive = false;
  let ttsActive = false;
  let hasStoredRecording = false;
  let hudTopInset = 0;
  let hudBottomInset = 0;
  let dpr = globalThis.devicePixelRatio || 1;
  let saveViewportTimer: ReturnType<typeof globalThis.setTimeout> | undefined;

  const initialRect = radarContainer.getBoundingClientRect();
  const viewport = new RadarViewport({
    cssWidth: Math.max(1, initialRect.width || 960),
    cssHeight: Math.max(1, initialRect.height || 600),
  });

  const hitRegistry = new HitRegistry();
  const staticRenderer = new StaticMapRenderer(mapCtx);
  const dynamicRenderer = new DynamicRadarRenderer(radarCtx, hitRegistry);
  const fpsMeter = new FpsMeter(
    requireElement<HTMLElement>("fps-badge"),
    requireElement<HTMLElement>("fps-badge-text"),
  );

  // Expose lightweight render counters for DevTools verification of dual-canvas separation
  (globalThis as Record<string, unknown>).__radarDebug = {
    getStaticRenderCount: () => staticRenderer.renderCount,
    getDynamicRenderCount: () => dynamicRenderer.renderCount,
  };

  const themeBtn = requireElement<HTMLButtonElement>("btn-theme");
  const darkMediaQuery = typeof globalThis.matchMedia === "function"
    ? globalThis.matchMedia("(prefers-color-scheme: dark)")
    : null;
  let systemPrefersDark = darkMediaQuery ? darkMediaQuery.matches : true;

  function getEffectiveTheme(): ThemeMode {
    return resolveThemeMode(configStore.get().theme, systemPrefersDark);
  }

  function syncThemeUi(): void {
    const pref = configStore.get().theme;
    const effective = getEffectiveTheme();
    document.documentElement.dataset.theme = effective;

    const isManual = pref !== "system";
    themeBtn.setAttribute("aria-pressed", String(isManual));
    themeBtn.classList.toggle("is-active", isManual);

    if (pref === "system") {
      const sysLabel = effective === "daylight" ? "Light" : "Dark";
      themeBtn.textContent = "◐ Auto";
      themeBtn.title =
        `Theme: Auto (following system ${sysLabel} mode) — Click to override manually (I)`;
    } else if (pref === "daylight") {
      themeBtn.textContent = "☀ Light";
      themeBtn.title =
        "Theme: Light (manual override) — Click to switch or return to Auto (I)";
    } else {
      themeBtn.textContent = "☾ Dark";
      themeBtn.title =
        "Theme: Dark (manual override) — Click to switch or return to Auto (I)";
    }
  }

  themeBtn.addEventListener("click", () => {
    const nextPref = nextThemePreference(
      configStore.get().theme,
      systemPrefersDark,
    );
    configStore.update({ theme: nextPref });
    syncThemeUi();
    redrawAll();
    themeBtn.blur();

    const effective = getEffectiveTheme();
    const label = nextPref === "system"
      ? `Auto (${effective === "daylight" ? "Light" : "Dark"})`
      : effective === "daylight"
      ? "Light (manual override)"
      : "Dark (manual override)";
    messageLine.show(`Display theme: ${label}`, "info");
  });

  darkMediaQuery?.addEventListener("change", (ev: MediaQueryListEvent) => {
    systemPrefersDark = ev.matches;
    syncThemeUi();
    if (configStore.get().theme === "system") {
      redrawAll();
    }
  });

  function redrawStatic(): void {
    const cfg = configStore.get();
    staticRenderer.render(viewport, {
      map: currentMap,
      visibleLayers,
      theme: getRadarTheme(getEffectiveTheme()),
      showDescriptions: cfg.showDescriptions,
      dpr,
    });
    fpsMeter.notifyRadarRedraw();
  }

  function redrawDynamic(): void {
    const cfg = configStore.get();
    const showClock = simState === "ready" || simState === "running" ||
      simState === "paused";
    dynamicRenderer.render(viewport, {
      projection: currentProjection,
      aircraft,
      labelOffsets,
      hoveredCallsign,
      draggedCallsign,
      showSpeedVector: cfg.showSpeedVector,
      levelBand: cfg.levelBand,
      theme: getRadarTheme(getEffectiveTheme()),
      dpr,
      showClock,
      simTimeSec,
      speed: simSpeed,
      pttActive,
      ttsActive,
      bannerText,
      hudTopInset,
      hudBottomInset,
    });
    fpsMeter.notifyRadarRedraw();
  }

  function syncChromeInsets(redraw = true): void {
    const isMax = appShell.classList.contains("is-maximized");
    hudTopInset = isMax
      ? 0
      : Math.ceil(topChrome.getBoundingClientRect().height);
    hudBottomInset = isMax
      ? 0
      : Math.ceil(bottomChrome.getBoundingClientRect().height);
    document.documentElement.style.setProperty(
      "--chrome-top-inset",
      `${hudTopInset}px`,
    );
    document.documentElement.style.setProperty(
      "--chrome-bottom-inset",
      `${hudBottomInset}px`,
    );
    cheatSheet?.clampIntoBounds();
    radioChat?.clampIntoBounds();
    layerPanel?.clampIntoBounds();
    if (redraw) {
      redrawDynamic();
    }
  }

  function redrawAll(): void {
    redrawStatic();
    redrawDynamic();
  }

  function scheduleViewportSave(): void {
    if (!currentMap) return;
    const mapId = currentMap.id;
    if (saveViewportTimer !== undefined) {
      globalThis.clearTimeout(saveViewportTimer);
    }
    saveViewportTimer = globalThis.setTimeout(() => {
      configStore.setViewport(mapId, viewport.getSnapshot());
    }, 200);
  }

  function syncCanvasSize(): void {
    const rect = radarContainer.getBoundingClientRect();
    const width = Math.max(1, Math.round(rect.width));
    const height = Math.max(1, Math.round(rect.height));
    dpr = globalThis.devicePixelRatio || 1;

    for (
      const [canvas, ctx] of [
        [mapCanvas, mapCtx],
        [radarCanvas, radarCtx],
      ] as const
    ) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    viewport.resize(width, height);
    redrawAll();
  }

  // UI components
  const messageLine = new MessageLine({
    messageEl: requireElement<HTMLDivElement>("message-line"),
    formEl: requireElement<HTMLFormElement>("command-form"),
    inputEl: requireElement<HTMLInputElement>("command-input"),
    submitBtn: requireElement<HTMLButtonElement>("command-send"),
    timeoutMs: defaults.messageLineTimeoutMs,
    onSubmitCommand: (text) => {
      if (!wsClient.isOpen) return;
      messageLine.show(`ATC: ${text}`, "info");
      if (
        wsClient.sendClearance(text, "text", supervisorUi.selectedVoiceModel)
      ) {
        conversationTracker.noteClearanceSent();
        radioChat.addControllerMessage(text, simTimeSec);
      }
    },
  });

  const sttSelect = requireElement<HTMLSelectElement>("stt-select");
  const convTrackingBtn = requireElement<HTMLButtonElement>(
    "btn-conv-tracking",
  );
  const convDeferredBadge = requireElement<HTMLElement>("conv-deferred-badge");
  const aiStatusBadge = requireElement<HTMLElement>("ai-status-badge");
  const aiStatusText = requireElement<HTMLElement>("ai-status-text");

  let aiBackend: AiBackendInfo = defaults.aiBackend ?? {
    available: false,
    audioCapable: false,
    model: null,
    mode: "deterministic",
    strictIcao: false,
  };

  function resolveEffectiveSttEngine(preferred: SttEngine): SttEngine {
    if (preferred === "ai-audio" && aiBackend.audioCapable) {
      return "ai-audio";
    }
    return "browser";
  }

  let activeSttEngine: SttEngine = resolveEffectiveSttEngine(
    configStore.get().sttEngine,
  );

  function syncAiAndSttUi(): void {
    activeSttEngine = resolveEffectiveSttEngine(configStore.get().sttEngine);
    simAudio.setSttEngine(activeSttEngine);

    const aiOption = sttSelect.querySelector<HTMLOptionElement>(
      'option[value="ai-audio"]',
    );
    if (aiOption) {
      aiOption.disabled = !aiBackend.audioCapable;
      aiOption.textContent = aiBackend.audioCapable && aiBackend.model
        ? `AI Audio (${aiBackend.model})`
        : "AI Audio (unavailable)";
    }
    sttSelect.value = activeSttEngine;

    const sttLabel = activeSttEngine === "ai-audio"
      ? "AI Audio"
      : "Browser STT";

    aiStatusBadge.classList.toggle("is-ai-active", aiBackend.available);
    aiStatusBadge.classList.toggle("is-deterministic", !aiBackend.available);

    if (aiBackend.available && aiBackend.model) {
      const parts = [
        aiBackend.model,
        sttLabel,
        aiBackend.mode,
        ...(aiBackend.strictIcao ? ["strict ICAO"] : []),
      ];
      aiStatusText.textContent = parts.join(" · ");
      aiStatusBadge.title =
        `Local Ollama model: ${aiBackend.model} | STT: ${sttLabel} | NLU mode: ${aiBackend.mode} | ICAO strictness: ${
          aiBackend.strictIcao ? "strict" : "standard"
        }`;
    } else {
      aiStatusText.textContent = `Deterministic · ${sttLabel}`;
      aiStatusBadge.title =
        `Local Ollama NLU inactive — using deterministic ICAO parser | STT: ${sttLabel}`;
    }
  }

  sttSelect.addEventListener("change", () => {
    const chosen: SttEngine = sttSelect.value === "ai-audio"
      ? "ai-audio"
      : "browser";
    const effective = resolveEffectiveSttEngine(chosen);
    configStore.update({ sttEngine: effective });
    syncAiAndSttUi();
    messageLine.show(
      effective === "ai-audio"
        ? `PTT STT switched to AI Audio (${aiBackend.model ?? "Ollama"})`
        : "PTT STT switched to Browser SpeechRecognition",
      "info",
    );
  });

  function deliverVoiceReadback(msg: VoiceReadbackMessage): void {
    const prefix = msg.payload.callsign ? `[${msg.payload.callsign}] ` : "";
    const heard = msg.payload.transcript
      ? `"${msg.payload.transcript}" → `
      : "";
    messageLine.show(
      `${heard}${prefix}${msg.payload.pilotText}`,
      msg.payload.accepted ? "pilot" : "warn",
    );
    radioChat.recordVoiceReadback(msg.payload, simTimeSec);

    // Speak pilot check-ins & readbacks via TTS (locks PTT while speaking, Req. 15, 35)
    simAudio.speak(msg.payload.pilotText);
  }

  function syncConvTrackingUi(deferredCount: number): void {
    const enabled = configStore.get().advancedConversationTracking;
    convTrackingBtn.setAttribute("aria-checked", String(enabled));
    if (deferredCount > 0) {
      convDeferredBadge.textContent = `${deferredCount} held`;
      convDeferredBadge.hidden = false;
    } else {
      convDeferredBadge.textContent = "";
      convDeferredBadge.hidden = true;
    }
  }

  const conversationTracker = new ConversationTracker({
    enabled: configStore.get().advancedConversationTracking,
    onDeliverCheckin: (msg) => {
      deliverVoiceReadback(msg);
    },
    onDeferredCountChange: (count) => {
      syncConvTrackingUi(count);
    },
  });

  syncConvTrackingUi(0);

  convTrackingBtn.addEventListener("click", () => {
    const next = !configStore.get().advancedConversationTracking;
    configStore.update({ advancedConversationTracking: next });
    conversationTracker.setEnabled(next);
    syncConvTrackingUi(conversationTracker.deferredCount);
    convTrackingBtn.blur();
    messageLine.show(
      `Advanced client side conversation tracking: ${next ? "ON" : "OFF"}`,
      "info",
    );
  });

  const simAudio = new SimAudioFacade({
    voiceModel: configStore.get().voiceModel,
    sttEngine: activeSttEngine,
    pttReleaseDelayMs: defaults.pttReleaseDelayMs,
    onPttStateChange: (active) => {
      pttActive = active;
      conversationTracker.setPttActive(active);
      redrawDynamic();
    },
    onTtsStateChange: (active) => {
      ttsActive = active;
      conversationTracker.setTtsActive(active);
      redrawDynamic();
    },
    onRecordingAvailable: (available) => {
      hasStoredRecording = available;
      syncSupervisorUi();
    },
    onTranscript: (transcript) => {
      if (simState !== "running" || !wsClient.isOpen) return;
      messageLine.show(`ATC (Voice): ${transcript}`, "info");
      if (
        wsClient.sendClearance(
          transcript,
          "speech",
          supervisorUi.selectedVoiceModel,
        )
      ) {
        conversationTracker.noteClearanceSent();
        radioChat.addControllerMessage(transcript, simTimeSec);
      }
    },
    onAudioClip: (audioBase64, format) => {
      if (simState !== "running" || !wsClient.isOpen) return;
      messageLine.show(
        `ATC (${aiBackend.model ?? "AI Audio"}): Transcribing…`,
        "info",
      );
      if (
        wsClient.sendAudioClearance(
          audioBase64,
          format,
          supervisorUi.selectedVoiceModel,
        )
      ) {
        conversationTracker.noteClearanceSent();
        radioChat.addPendingControllerMessage(simTimeSec);
      }
    },
    onNotice: (text, level) => {
      messageLine.show(text, level);
    },
  });

  const levelBands = new LevelBandSlider(
    requireElement<HTMLElement>("level-bands-track"),
    requireElement<HTMLElement>("level-bands-readout"),
    configStore.get().levelBand,
    (band: LevelBand) => {
      configStore.update({ levelBand: band });
      redrawDynamic();
    },
  );

  const getSafeInsets = () => ({ top: hudTopInset, bottom: hudBottomInset });

  const cheatSheet = new CheatSheetPanel(
    requireElement<HTMLElement>("cheatsheet-panel"),
    radarContainer,
    requireElement<HTMLButtonElement>("btn-cheatsheet"),
    requireElement<HTMLButtonElement>("cheatsheet-close"),
    requireElement<HTMLElement>("cheatsheet-header"),
    getSafeInsets,
  );

  const radioChat = new RadioChatPanel({
    panel: requireElement<HTMLElement>("radio-chat-panel"),
    container: radarContainer,
    toggleBtn: requireElement<HTMLButtonElement>("btn-radio-chat"),
    unreadBadge: requireElement<HTMLElement>("radio-chat-unread"),
    clearBtn: requireElement<HTMLButtonElement>("radio-chat-clear"),
    closeBtn: requireElement<HTMLButtonElement>("radio-chat-close"),
    dragHandle: requireElement<HTMLElement>("radio-chat-header"),
    filterBar: requireElement<HTMLElement>("radio-chat-filters"),
    messageList: requireElement<HTMLElement>("radio-chat-messages"),
    initialOpen: configStore.get().radioChatOpen,
    onOpenChange: (open) => {
      configStore.update({ radioChatOpen: open });
    },
    getInsets: getSafeInsets,
  });

  const layerPanel = new LayerPanel({
    panel: requireElement<HTMLElement>("layers-panel"),
    container: radarContainer,
    toggleBtn: requireElement<HTMLButtonElement>("btn-layers"),
    countBadge: requireElement<HTMLElement>("layers-count"),
    closeBtn: requireElement<HTMLButtonElement>("layers-close"),
    allBtn: requireElement<HTMLButtonElement>("layers-all"),
    defaultsBtn: requireElement<HTMLButtonElement>("layers-defaults"),
    dragHandle: requireElement<HTMLElement>("layers-header"),
    listContainer: requireElement<HTMLElement>("layers-list"),
    footerStatus: requireElement<HTMLElement>("layers-footer"),
    onToggle: (layerId, visible) => {
      if (visible) {
        visibleLayers.add(layerId);
      } else {
        visibleLayers.delete(layerId);
      }
      if (currentMap) {
        configStore.setVisibleLayers(currentMap.id, [...visibleLayers]);
      }
      redrawStatic();
    },
    onBulkChange: (nextVisible) => {
      visibleLayers = new Set(nextVisible);
      if (currentMap) {
        configStore.setVisibleLayers(currentMap.id, [...visibleLayers]);
      }
      redrawStatic();
    },
    getInsets: getSafeInsets,
  });

  function syncSupervisorUi(): void {
    const ctx = {
      hasSelectedExercise: selectedExerciseId.length > 0,
      hasStoredRecording,
    };
    supervisorUi.render(simState, ctx);
    const derived = deriveControlStates(simState, ctx);
    messageLine.setCommandEnabled(derived.commandInputEnabled);
  }

  function clearDynamicState(): void {
    aircraft = [];
    labelOffsets.clear();
    hitRegistry.resetZOrder();
    hoveredCallsign = null;
    draggedCallsign = null;
    simTimeSec = 0;
  }

  async function loadMapForExercise(exerciseId: string): Promise<void> {
    const ex = exercises.find((e) => e.id === exerciseId);
    if (!ex) return;

    if (currentMap?.id === ex.mapId) {
      redrawStatic();
      return;
    }

    try {
      const xmlText = await fetchMapXml(ex.mapId);
      const parsed = parseRadarMapXml(xmlText);
      currentMap = parsed.map;
      currentProjection = parsed.projection;

      const savedMapCfg = configStore.getMapConfig(currentMap.id);
      if (savedMapCfg?.visibleLayers !== undefined) {
        visibleLayers = new Set(
          savedMapCfg.visibleLayers.filter((id) =>
            Boolean(currentMap?.layersById[id])
          ),
        );
      } else {
        visibleLayers = new Set(
          currentMap.layers.filter((l) => l.defaultVisible).map((l) => l.id),
        );
      }

      if (savedMapCfg?.viewport) {
        viewport.restoreSnapshot(savedMapCfg.viewport);
      } else {
        viewport.fitToSpan(currentMap.projection.initialSpanMeters);
      }

      layerPanel.setLayers(currentMap.layers, visibleLayers);
      redrawAll();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      messageLine.show(`Map load error: ${msg}`, "error", true);
    }
  }

  function handleDisconnectCleanup(notice?: string): void {
    conversationTracker.resetSession();
    radioChat.clear();
    simAudio.dispose();
    simState = "disconnected";
    exercises = [];
    selectedExerciseId = "";
    currentMap = null;
    currentProjection = null;
    visibleLayers.clear();
    clearDynamicState();
    simSpeed = 1;
    bannerText = "Disconnected — Click Connect to start";

    supervisorUi.clearExercises();
    supervisorUi.setSpeed(1);
    layerPanel.clear();
    syncSupervisorUi();
    redrawAll();

    if (notice) {
      messageLine.show(notice, "warn");
    } else {
      messageLine.show("Disconnected from simulation server", "info");
    }
  }

  function handleServerMessage(msg: ServerMessage): void {
    switch (msg.type) {
      case "session:welcome": {
        simState = transitionSupervisorState(simState, { type: "WS_WELCOME" });
        if (msg.payload.defaults.aiBackend) {
          aiBackend = msg.payload.defaults.aiBackend;
          syncAiAndSttUi();
        }
        exercises = msg.payload.exercises;
        const preferred = configStore.get().lastExerciseId ||
          msg.payload.defaults.defaultExerciseId;
        selectedExerciseId = supervisorUi.setExercises(exercises, preferred);
        supervisorUi.setVoiceModel(configStore.get().voiceModel);
        bannerText = null;
        syncSupervisorUi();

        const selected = exercises.find((e) => e.id === selectedExerciseId);
        if (selected) {
          configStore.update({ lastExerciseId: selected.id });
          levelBands.setBand(selected.defaultLevelBand, false);
          configStore.update({ levelBand: selected.defaultLevelBand });
          void loadMapForExercise(selected.id);
        }
        messageLine.show(
          "Connected — Select exercise and click Load",
          "info",
        );
        break;
      }

      case "sim:state": {
        const prevState = simState;
        const nextState = transitionSupervisorState(simState, {
          type: "SERVER_STATE",
          state: msg.payload.state,
        });
        simState = nextState;
        simTimeSec = msg.payload.simTimeSec;
        simSpeed = msg.payload.speed;
        supervisorUi.setSpeed(simSpeed);

        if (simState === "loading") {
          conversationTracker.resetSession();
          radioChat.clear();
          bannerText = msg.payload.message ?? "Loading exercise...";
        } else if (simState === "ready") {
          conversationTracker.setSimRunning(false);
          bannerText = msg.payload.message ?? "Exercise loaded — ready";
          messageLine.show(bannerText, "info");
          if (prevState === "loading") {
            simAudio.playReadyChime();
          }
        } else if (simState === "running") {
          conversationTracker.setSimRunning(true);
          if (prevState === "ready") {
            radioChat.addSystemEvent("Exercise started", simTimeSec);
          } else if (prevState === "paused") {
            radioChat.addSystemEvent("Simulation resumed", simTimeSec);
          }
          bannerText = null;
        } else if (simState === "paused") {
          conversationTracker.setSimRunning(false);
          radioChat.cancelPending();
          radioChat.addSystemEvent("Simulation paused", simTimeSec);
          simAudio.stopAll();
          bannerText = "PAUSED";
          messageLine.show("Simulation paused", "warn");
        } else if (simState === "terminated") {
          conversationTracker.resetSession();
          radioChat.cancelPending();
          radioChat.addSystemEvent("Exercise terminated", simTimeSec);
          simAudio.stopAll();
          clearDynamicState();
          bannerText = null;
          messageLine.show("Exercise terminated", "info");
        } else if (simState === "connected") {
          conversationTracker.resetSession();
          bannerText = null;
        }

        syncSupervisorUi();
        redrawDynamic();
        break;
      }

      case "radar:tracks": {
        simTimeSec = msg.payload.simTimeSec;
        aircraft = msg.payload.aircraft;
        redrawDynamic();
        break;
      }

      case "voice:readback": {
        if (conversationTracker.handleReadback(msg)) {
          deliverVoiceReadback(msg);
        }
        break;
      }

      case "sim:notice": {
        if (msg.payload.level === "error" && simState === "loading") {
          simState = transitionSupervisorState(simState, {
            type: "SERVER_LOAD_ERROR",
          });
          bannerText = null;
          syncSupervisorUi();
          redrawDynamic();
        }
        messageLine.show(msg.payload.text, msg.payload.level);
        break;
      }
    }
  }

  const wsClient = new RadarWsClient({
    onMessage: handleServerMessage,
    onClose: () => {
      if (simState !== "disconnected") {
        handleDisconnectCleanup("Connection to simulation server closed");
      }
    },
    onError: (errMsg) => {
      messageLine.show(errMsg, "error");
      if (simState === "connecting") {
        handleDisconnectCleanup("Unable to connect to simulation server");
      }
    },
  });

  function connectToServer(fromUserGesture: boolean): void {
    if (simState !== "disconnected") return;
    if (fromUserGesture) {
      simAudio.unlock();
    }
    simState = transitionSupervisorState(simState, {
      type: "CONNECT_CLICK",
    });
    bannerText = "Connecting to ATC server...";
    syncSupervisorUi();
    redrawDynamic();
    messageLine.show("Connecting to ATC Simulation Server…", "info", true);
    wsClient.connect();
  }

  const supervisorUi = new SupervisorUi(
    {
      exerciseSelect: requireElement<HTMLSelectElement>("exercise-select"),
      voiceSelect: requireElement<HTMLSelectElement>("voice-select"),
      loadBtn: requireElement<HTMLButtonElement>("btn-load"),
      runBtn: requireElement<HTMLButtonElement>("btn-run"),
      speedSelect: requireElement<HTMLSelectElement>("speed-select"),
      pauseBtn: requireElement<HTMLButtonElement>("btn-pause"),
      terminateBtn: requireElement<HTMLButtonElement>("btn-terminate"),
      connectBtn: requireElement<HTMLButtonElement>("btn-connect"),
      fullscreenBtn: requireElement<HTMLButtonElement>("btn-fullscreen"),
      playbackBtn: requireElement<HTMLButtonElement>("btn-playback"),
    },
    {
      onConnect: () => {
        connectToServer(true);
      },
      onDisconnect: () => {
        wsClient.disconnect();
        handleDisconnectCleanup();
      },
      onSelectExercise: (exerciseId) => {
        selectedExerciseId = exerciseId;
        simState = transitionSupervisorState(simState, {
          type: "SELECT_EXERCISE",
        });
        if (simState === "connected") {
          bannerText = null;
        }
        const ex = exercises.find((e) => e.id === exerciseId);
        if (ex) {
          configStore.update({
            lastExerciseId: ex.id,
            levelBand: ex.defaultLevelBand,
          });
          levelBands.setBand(ex.defaultLevelBand, false);
          void loadMapForExercise(ex.id);
        }
        syncSupervisorUi();
        redrawDynamic();
      },
      onSelectVoice: (voiceModel) => {
        configStore.update({ voiceModel });
        simAudio.setVoiceModel(voiceModel);
      },
      onLoad: () => {
        if (!selectedExerciseId) return;
        simAudio.unlock();
        simState = transitionSupervisorState(simState, { type: "LOAD_CLICK" });
        bannerText = "Loading exercise...";
        syncSupervisorUi();
        redrawDynamic();
        wsClient.loadExercise(
          selectedExerciseId,
          supervisorUi.selectedVoiceModel,
        );
      },
      onRunOrResume: () => {
        simAudio.unlock();
        if (simState === "paused") {
          wsClient.resume();
        } else if (simState === "ready") {
          wsClient.start();
        }
      },
      onSpeedChange: (multiplier) => {
        simSpeed = multiplier;
        wsClient.setSpeed(multiplier);
      },
      onPause: () => {
        wsClient.pause();
      },
      onTerminate: () => {
        wsClient.terminate();
      },
      onFullscreen: () => {
        if (!document.fullscreenElement) {
          void document.documentElement.requestFullscreen?.().catch(() => {});
        } else {
          void document.exitFullscreen?.().catch(() => {});
        }
      },
      onPlayback: () => {
        if (simAudio.playLastRecording()) {
          messageLine.show("Replaying last PTT voice recording", "info");
        } else {
          messageLine.show("No voice recording stored yet", "info");
        }
      },
    },
  );

  // Pointer Events pan, cursor zoom, hover highlight, and Manual Label Deconflicting
  new RadarInteractionController({
    canvas: radarCanvas,
    container: radarContainer,
    viewport,
    hitRegistry,
    getLabelOffset: (cs) => labelOffsets.get(cs) ?? DEFAULT_LABEL_OFFSET,
    onHoverChange: (cs) => {
      hoveredCallsign = cs;
      redrawDynamic();
    },
    onDragStart: (cs) => {
      draggedCallsign = cs;
      redrawDynamic();
    },
    onLabelOffsetChange: (cs, offset) => {
      labelOffsets.set(cs, offset);
      redrawDynamic();
    },
    onDragEnd: () => {
      draggedCallsign = null;
      redrawDynamic();
    },
    onViewportChange: () => {
      redrawAll();
      scheduleViewportSave();
    },
  });

  // Keyboard shortcuts & Space Push-to-Talk (Req. 14-15, 24, 29-32)
  globalThis.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (ev.key === "Escape") {
      if (cheatSheet.isOpen || radioChat.isOpen || layerPanel.isOpen) {
        if (cheatSheet.isOpen) cheatSheet.setOpen(false);
        if (radioChat.isOpen) radioChat.setOpen(false);
        if (layerPanel.isOpen) layerPanel.setOpen(false);
        return;
      }
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      if (appShell.classList.contains("is-maximized")) {
        appShell.classList.remove("is-maximized");
        syncChromeInsets();
      }
      return;
    }

    if (isEditableElement(ev.target) || ev.ctrlKey || ev.metaKey || ev.altKey) {
      return;
    }

    if (ev.code === "Space") {
      if (simState === "running") {
        ev.preventDefault();
        if (!ev.repeat) {
          simAudio.startPtt();
        }
      }
      return;
    }

    const key = ev.key.toLowerCase();
    if (key === "h" || ev.key === "?") {
      cheatSheet.toggle();
    } else if (key === "c") {
      radioChat.toggle();
    } else if (key === "l") {
      layerPanel.toggle();
    } else if (key === "i") {
      const nextTheme: ThemeMode = getEffectiveTheme() === "dark"
        ? "daylight"
        : "dark";
      configStore.update({ theme: nextTheme });
      syncThemeUi();
      redrawAll();
      messageLine.show(
        `Display theme: ${
          nextTheme === "daylight"
            ? "Light (manual override)"
            : "Dark (manual override)"
        }`,
        "info",
      );
    } else if (key === "d") {
      const nextDesc = !configStore.get().showDescriptions;
      configStore.update({ showDescriptions: nextDesc });
      redrawStatic();
      messageLine.show(`Map descriptions: ${nextDesc ? "ON" : "OFF"}`, "info");
    } else if (key === "s") {
      const nextVec = !configStore.get().showSpeedVector;
      configStore.update({ showSpeedVector: nextVec });
      redrawDynamic();
      messageLine.show(`Speed vectors: ${nextVec ? "ON" : "OFF"}`, "info");
    } else if (key === "m") {
      appShell.classList.toggle("is-maximized");
      syncChromeInsets();
    }
  });

  globalThis.addEventListener("keyup", (ev: KeyboardEvent) => {
    if (ev.code === "Space" && !isEditableElement(ev.target)) {
      if (simState === "running") {
        ev.preventDefault();
      }
      simAudio.stopPtt();
    }
  });

  globalThis.addEventListener("blur", () => {
    simAudio.stopPtt();
  });

  globalThis.addEventListener("beforeunload", () => {
    fpsMeter.dispose();
    conversationTracker.dispose();
    simAudio.dispose();
  });

  // Apply initial theme, Supervisor UI state, safe insets, and canvas dimensions
  syncThemeUi();
  supervisorUi.setVoiceModel(configStore.get().voiceModel);
  syncAiAndSttUi();
  syncSupervisorUi();
  syncChromeInsets(false);
  syncCanvasSize();
  fpsMeter.start();

  const resizeObserver = new ResizeObserver(() => {
    syncChromeInsets(false);
    syncCanvasSize();
  });
  resizeObserver.observe(radarContainer);
  resizeObserver.observe(topChrome);
  resizeObserver.observe(bottomChrome);

  // Automatically connect to the ATC Simulation Server on initial page load
  connectToServer(false);

  // Request microphone permission once full page load finishes so the browser
  // dialog never interrupts the first Push-to-Talk transmission.
  const requestMicPermission = () => {
    void simAudio.requestMicrophonePermission();
  };
  if (document.readyState === "complete") {
    requestMicPermission();
  } else {
    globalThis.addEventListener("load", requestMicPermission, { once: true });
  }
}

void bootstrap();
