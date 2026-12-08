import { join } from "@std/path";
import {
  DEFAULT_PTT_RELEASE_DELAY_MS,
  normalizePttReleaseDelayMs,
  type ServerDefaults,
} from "../shared/types.ts";

export const CONFIG_FILENAME = "config.json";

export const DEFAULT_SERVER_CONFIG: ServerDefaults = {
  defaultExerciseId: "SEAM09_LANGEN_BASIC",
  defaultVoiceModel: "en-US",
  messageLineTimeoutMs: 6000,
  radarTickIntervalMs: 1000,
  pttReleaseDelayMs: DEFAULT_PTT_RELEASE_DELAY_MS,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parsePositiveInt(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

/**
 * Parse raw `config.json` text and merge validated fields onto `base`.
 * Invalid or malformed JSON falls back safely to `base`.
 */
export function parseServerConfigJson(
  rawJson: string,
  base: ServerDefaults = DEFAULT_SERVER_CONFIG,
): ServerDefaults {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return base;
  }
  if (!isRecord(parsed)) return base;

  return {
    ...base,
    defaultExerciseId: typeof parsed.defaultExerciseId === "string" &&
        parsed.defaultExerciseId.trim().length > 0
      ? parsed.defaultExerciseId.trim()
      : base.defaultExerciseId,
    defaultVoiceModel: typeof parsed.defaultVoiceModel === "string" &&
        parsed.defaultVoiceModel.trim().length > 0
      ? parsed.defaultVoiceModel.trim()
      : base.defaultVoiceModel,
    messageLineTimeoutMs: parsePositiveInt(
      parsed.messageLineTimeoutMs,
      base.messageLineTimeoutMs,
      500,
      60_000,
    ),
    radarTickIntervalMs: parsePositiveInt(
      parsed.radarTickIntervalMs,
      base.radarTickIntervalMs,
      100,
      10_000,
    ),
    pttReleaseDelayMs: normalizePttReleaseDelayMs(
      parsed.pttReleaseDelayMs,
      base.pttReleaseDelayMs ?? DEFAULT_PTT_RELEASE_DELAY_MS,
    ),
  };
}

/**
 * Load optional `<rootDir>/config.json` merged onto `base`.
 * Missing or unreadable files fall back cleanly to `base`.
 */
export async function loadServerConfig(
  rootDir: string,
  base: ServerDefaults = DEFAULT_SERVER_CONFIG,
): Promise<ServerDefaults> {
  try {
    const raw = await Deno.readTextFile(join(rootDir, CONFIG_FILENAME));
    return parseServerConfigJson(raw, base);
  } catch {
    return base;
  }
}
