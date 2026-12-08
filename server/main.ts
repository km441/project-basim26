import type { AiBackendInfo, ServerDefaults } from "../shared/types.ts";
import {
  type AudioClearanceResolverFn,
  type ClearanceResolverFn,
  OllamaClearanceNlu,
  type OllamaNluStatus,
  probeOllamaAvailability,
  readOllamaConfigFromEnv,
} from "./ai/ollama-nlu.ts";
import { DEFAULT_SERVER_CONFIG, loadServerConfig } from "./config.ts";
import { createHttpHandler } from "./http-server.ts";
import type { AdsbLiveOptions } from "./sim/adsb-live.ts";
import { ExerciseLoader } from "./sim/exercise-loader.ts";
import type { ClearanceLogEntry, ClearanceParserFn } from "./sim/session.ts";
import { createWsGateway } from "./ws-gateway.ts";

export interface AppServerOptions {
  readonly rootDir?: string;
  readonly tickBaseMs?: number;
  readonly loadDelayMs?: number;
  readonly parseClearance?: ClearanceParserFn;
  readonly resolveClearance?: ClearanceResolverFn;
  readonly resolveAudioClearance?: AudioClearanceResolverFn;
  readonly onClearanceLog?: (entry: ClearanceLogEntry) => void;
  readonly aiNluStatus?: OllamaNluStatus;
  readonly liveOptions?: AdsbLiveOptions;
}

function buildAiBackendInfo(
  status: OllamaNluStatus | undefined,
): AiBackendInfo {
  if (!status || !status.available) {
    return {
      available: false,
      audioCapable: false,
      model: null,
      mode: "deterministic",
      strictIcao: false,
    };
  }
  return {
    available: true,
    audioCapable: status.audioCapable,
    model: status.model,
    mode: status.mode,
    strictIcao: status.strictIcao,
  };
}

export async function createAppHandler(
  options: AppServerOptions = {},
): Promise<(req: Request) => Promise<Response> | Response> {
  const rootDir = options.rootDir ?? Deno.cwd();
  const loader = await ExerciseLoader.loadFromDisk(
    rootDir,
    options.liveOptions,
  );
  const fileConfig = await loadServerConfig(rootDir, DEFAULT_SERVER_CONFIG);
  const defaults: ServerDefaults = {
    ...fileConfig,
    aiBackend: buildAiBackendInfo(options.aiNluStatus),
  };

  const startupNotice = options.aiNluStatus?.available
    ? `Local AI active (${options.aiNluStatus.model}, ${options.aiNluStatus.mode} mode${
      options.aiNluStatus.audioCapable ? ", audio STT ready" : ""
    }${options.aiNluStatus.strictIcao ? ", strict ICAO" : ""})`
    : undefined;

  const wsHandler = createWsGateway({
    loader,
    defaults,
    tickBaseMs: options.tickBaseMs,
    loadDelayMs: options.loadDelayMs,
    parseClearance: options.parseClearance,
    resolveClearance: options.resolveClearance,
    resolveAudioClearance: options.resolveAudioClearance,
    onClearanceLog: options.onClearanceLog,
    startupNotice,
  });

  return createHttpHandler({
    rootDir,
    defaults,
    getExercises: () => loader.listSummaries(),
    getHealth: options.aiNluStatus
      ? () => ({ aiNlu: options.aiNluStatus })
      : undefined,
    onWebSocket: wsHandler,
  });
}

function parsePort(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 && n <= 65535 ? n : fallback;
}

function readEnvSafe(name: string): string | undefined {
  try {
    return Deno.env.get(name);
  } catch {
    return undefined;
  }
}

function formatAiConversationLog(
  entry: ClearanceLogEntry,
  model: string,
): string {
  const engineLabel = entry.engine === "ollama"
    ? `ollama:${model}`
    : "deterministic";
  const status = entry.result.accepted
    ? `ACCEPTED${
      entry.result.commandSummary ? ` ${entry.result.commandSummary}` : ""
    }`
    : "REJECTED";
  const lines = [
    `[AI NLU][${entry.source}] ATC   -> "${entry.inputText}"`,
    `[AI NLU][${engineLabel} ${entry.durationMs}ms] Parse -> ${
      entry.command ? JSON.stringify(entry.command) : "null"
    }`,
    ...(entry.command === null && entry.rawResponse
      ? [`[AI NLU][raw]   Model -> ${entry.rawResponse}`]
      : []),
    `[AI NLU][${status}] Pilot -> "${entry.result.pilotText}"`,
  ];
  return lines.join("\n");
}

if (import.meta.main) {
  const port = parsePort(readEnvSafe("PORT"), 8080);
  const hostname = readEnvSafe("HOST") ?? "127.0.0.1";

  const ollamaConfig = readOllamaConfigFromEnv();
  const aiNluStatus = await probeOllamaAvailability(ollamaConfig);
  let resolveClearance: ClearanceResolverFn | undefined;
  let resolveAudioClearance: AudioClearanceResolverFn | undefined;
  let onClearanceLog: ((entry: ClearanceLogEntry) => void) | undefined;
  if (aiNluStatus.available) {
    const nlu = new OllamaClearanceNlu({
      config: ollamaConfig,
      onWarn: (msg) => console.warn(`[AI NLU] ${msg}`),
    });
    nlu.warmup();
    resolveClearance = (ctx) => nlu.resolve(ctx);
    if (aiNluStatus.audioCapable) {
      resolveAudioClearance = (ctx) => nlu.resolveAudio(ctx);
    }
    onClearanceLog = (entry) => {
      console.log(formatAiConversationLog(entry, aiNluStatus.model));
    };
  }

  const handler = await createAppHandler({
    resolveClearance,
    resolveAudioClearance,
    onClearanceLog,
    aiNluStatus,
  });

  Deno.serve(
    {
      hostname,
      port,
      onListen({ hostname: host, port: boundPort }) {
        console.log(
          `ATC Synthetic Radar Server listening at http://${host}:${boundPort}`,
        );
        if (aiNluStatus.available) {
          console.log(
            `Local AI NLU active: ${aiNluStatus.model} (${aiNluStatus.mode} mode${
              aiNluStatus.audioCapable ? ", audio STT ready" : ""
            }${
              aiNluStatus.strictIcao ? ", strict ICAO" : ""
            } via ${aiNluStatus.host})`,
          );
        } else {
          console.log(
            `Local AI NLU inactive (${
              aiNluStatus.reason ?? "disabled"
            }) — using deterministic ICAO parser`,
          );
        }
      },
    },
    handler,
  );
}
