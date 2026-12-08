import {
  type ClientConfig,
  DEFAULT_PTT_RELEASE_DELAY_MS,
  type LevelBand,
  type MapUserConfig,
  normalizePttReleaseDelayMs,
  type ServerDefaults,
  type SttEngine,
  type ThemeMode,
  type ViewportSnapshot,
} from "../../shared/types.ts";

export const CONFIG_STORAGE_KEY = "atc-radar:v1:config";

export const DEFAULT_SERVER_DEFAULTS: ServerDefaults = {
  defaultExerciseId: "SEAM09_LANGEN_BASIC",
  defaultVoiceModel: "en-US",
  messageLineTimeoutMs: 6000,
  radarTickIntervalMs: 1000,
  pttReleaseDelayMs: DEFAULT_PTT_RELEASE_DELAY_MS,
};

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function getBrowserStorage(): StorageLike | null {
  try {
    if (typeof globalThis.localStorage !== "undefined") {
      return globalThis.localStorage;
    }
  } catch {
    // Restricted privacy mode / unavailable storage
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseTheme(value: unknown, fallback: ThemeMode): ThemeMode {
  return value === "dark" || value === "daylight" ? value : fallback;
}

function parseSttEngine(value: unknown, fallback: SttEngine): SttEngine {
  return value === "browser" || value === "ai-audio" ? value : fallback;
}

function parseLevelBand(value: unknown, fallback: LevelBand): LevelBand {
  if (!isRecord(value)) return fallback;
  const lowFL = Number(value.lowFL);
  const highFL = Number(value.highFL);
  if (
    Number.isFinite(lowFL) &&
    Number.isFinite(highFL) &&
    lowFL >= 0 &&
    highFL <= 600 &&
    lowFL <= highFL
  ) {
    return { lowFL, highFL };
  }
  return fallback;
}

function parseViewport(value: unknown): ViewportSnapshot | undefined {
  if (!isRecord(value)) return undefined;
  const centerX = Number(value.centerX);
  const centerY = Number(value.centerY);
  const scale = Number(value.scale);
  if (
    Number.isFinite(centerX) &&
    Number.isFinite(centerY) &&
    Number.isFinite(scale) &&
    scale > 0
  ) {
    return { centerX, centerY, scale };
  }
  return undefined;
}

function parseMapsConfig(
  value: unknown,
): Readonly<Record<string, MapUserConfig>> {
  if (!isRecord(value)) return {};
  const result: Record<string, MapUserConfig> = {};
  for (const [mapId, entry] of Object.entries(value)) {
    if (!isRecord(entry)) continue;
    const rawLayers = Array.isArray(entry.visibleLayers)
      ? entry.visibleLayers.filter((l): l is string => typeof l === "string")
      : undefined;
    const viewport = parseViewport(entry.viewport);
    result[mapId] = {
      ...(rawLayers !== undefined ? { visibleLayers: rawLayers } : {}),
      ...(viewport ? { viewport } : {}),
    };
  }
  return result;
}

/**
 * Manages persisted user preferences in `localStorage` merged with server defaults
 * (Thesis Ch. 6.7, 10.6; Req. 27, 30).
 */
export class ConfigStore {
  readonly #storage: StorageLike | null;
  readonly #defaults: ServerDefaults;
  #config: ClientConfig;

  constructor(
    serverDefaults: ServerDefaults = DEFAULT_SERVER_DEFAULTS,
    storage: StorageLike | null = getBrowserStorage(),
  ) {
    this.#defaults = serverDefaults;
    this.#storage = storage;
    this.#config = this.#load();
  }

  get(): ClientConfig {
    return this.#config;
  }

  update(
    patch: Partial<Omit<ClientConfig, "maps">>,
  ): ClientConfig {
    const normalizedPatch = patch.pttReleaseDelayMs !== undefined
      ? {
        ...patch,
        pttReleaseDelayMs: normalizePttReleaseDelayMs(
          patch.pttReleaseDelayMs,
          this.#config.pttReleaseDelayMs,
        ),
      }
      : patch;
    this.#config = {
      ...this.#config,
      ...normalizedPatch,
    };
    this.#save();
    return this.#config;
  }

  getMapConfig(mapId: string): MapUserConfig | undefined {
    return this.#config.maps[mapId];
  }

  setVisibleLayers(mapId: string, visibleLayers: readonly string[]): void {
    const prev = this.#config.maps[mapId];
    this.#config = {
      ...this.#config,
      maps: {
        ...this.#config.maps,
        [mapId]: {
          ...(prev?.viewport ? { viewport: prev.viewport } : {}),
          visibleLayers: [...visibleLayers],
        },
      },
    };
    this.#save();
  }

  setViewport(mapId: string, viewport: ViewportSnapshot): void {
    const prev = this.#config.maps[mapId];
    this.#config = {
      ...this.#config,
      maps: {
        ...this.#config.maps,
        [mapId]: {
          ...(prev?.visibleLayers !== undefined
            ? { visibleLayers: [...prev.visibleLayers] }
            : {}),
          viewport,
        },
      },
    };
    this.#save();
  }

  reset(): ClientConfig {
    try {
      this.#storage?.removeItem(CONFIG_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
    this.#config = this.#baseConfig();
    return this.#config;
  }

  #baseConfig(): ClientConfig {
    return {
      lastExerciseId: this.#defaults.defaultExerciseId,
      voiceModel: this.#defaults.defaultVoiceModel,
      sttEngine: this.#defaults.aiBackend?.audioCapable
        ? "ai-audio"
        : "browser",
      pttReleaseDelayMs: normalizePttReleaseDelayMs(
        this.#defaults.pttReleaseDelayMs,
        DEFAULT_PTT_RELEASE_DELAY_MS,
      ),
      advancedConversationTracking: false,
      theme: "dark",
      showSpeedVector: true,
      showDescriptions: true,
      levelBand: { lowFL: 100, highFL: 350 },
      maps: {},
    };
  }

  #load(): ClientConfig {
    const base = this.#baseConfig();
    if (!this.#storage) return base;
    try {
      const raw = this.#storage.getItem(CONFIG_STORAGE_KEY);
      if (!raw) return base;
      const parsed: unknown = JSON.parse(raw);
      if (!isRecord(parsed)) return base;

      return {
        lastExerciseId: typeof parsed.lastExerciseId === "string" &&
            parsed.lastExerciseId.length > 0
          ? parsed.lastExerciseId
          : base.lastExerciseId,
        voiceModel:
          typeof parsed.voiceModel === "string" && parsed.voiceModel.length > 0
            ? parsed.voiceModel
            : base.voiceModel,
        sttEngine: parseSttEngine(parsed.sttEngine, base.sttEngine),
        pttReleaseDelayMs: normalizePttReleaseDelayMs(
          parsed.pttReleaseDelayMs,
          base.pttReleaseDelayMs,
        ),
        advancedConversationTracking:
          typeof parsed.advancedConversationTracking === "boolean"
            ? parsed.advancedConversationTracking
            : base.advancedConversationTracking,
        theme: parseTheme(parsed.theme, base.theme),
        showSpeedVector: typeof parsed.showSpeedVector === "boolean"
          ? parsed.showSpeedVector
          : base.showSpeedVector,
        showDescriptions: typeof parsed.showDescriptions === "boolean"
          ? parsed.showDescriptions
          : base.showDescriptions,
        levelBand: parseLevelBand(parsed.levelBand, base.levelBand),
        maps: parseMapsConfig(parsed.maps),
      };
    } catch {
      return base;
    }
  }

  #save(): void {
    if (!this.#storage) return;
    try {
      this.#storage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(this.#config));
    } catch {
      // Ignore quota / privacy mode errors
    }
  }
}
