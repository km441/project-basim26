import {
  createMessage,
  parseClientMessage,
  ProtocolError,
  type ServerMessage,
} from "../shared/protocol.ts";
import type { ServerDefaults } from "../shared/types.ts";
import type {
  AudioClearanceResolverFn,
  ClearanceResolverFn,
} from "./ai/ollama-nlu.ts";
import { DEFAULT_SERVER_CONFIG } from "./http-server.ts";
import type { ExerciseLoader } from "./sim/exercise-loader.ts";
import {
  type ClearanceLogEntry,
  type ClearanceParserFn,
  SimulationSession,
} from "./sim/session.ts";

export interface WsGatewayOptions {
  readonly loader: ExerciseLoader;
  readonly defaults?: ServerDefaults;
  readonly tickBaseMs?: number;
  readonly loadDelayMs?: number;
  readonly parseClearance?: ClearanceParserFn;
  readonly resolveClearance?: ClearanceResolverFn;
  readonly resolveAudioClearance?: AudioClearanceResolverFn;
  readonly onClearanceLog?: (entry: ClearanceLogEntry) => void;
  readonly startupNotice?: string;
}

/**
 * WebSocket gateway creating an isolated `SimulationSession` per browser connection
 * (SimControlD equivalent, Thesis Ch. 5 & 10.2).
 */
export function createWsGateway(
  options: WsGatewayOptions,
): (req: Request) => Response {
  const defaults = options.defaults ?? DEFAULT_SERVER_CONFIG;

  return (req: Request): Response => {
    const upgradeHeader = req.headers.get("upgrade")?.toLowerCase();
    if (upgradeHeader !== "websocket") {
      return new Response("Expected WebSocket upgrade", { status: 426 });
    }

    const { socket, response } = Deno.upgradeWebSocket(req);
    const sessionId = crypto.randomUUID();

    const send = (msg: ServerMessage): void => {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(msg));
      }
    };

    const session = new SimulationSession({
      sessionId,
      loader: options.loader,
      onSend: send,
      tickBaseMs: options.tickBaseMs,
      loadDelayMs: options.loadDelayMs,
      parseClearance: options.parseClearance,
      resolveClearance: options.resolveClearance,
      resolveAudioClearance: options.resolveAudioClearance,
      onClearanceLog: options.onClearanceLog,
    });

    socket.onopen = () => {
      send(
        createMessage("session:welcome", {
          sessionId,
          exercises: options.loader.listSummaries(),
          defaults,
        }),
      );
      send(
        createMessage("sim:state", {
          state: session.state,
          exerciseId: session.exerciseId,
          simTimeSec: session.simTimeSec,
          speed: session.speed,
        }),
      );
      if (options.startupNotice) {
        send(
          createMessage("sim:notice", {
            level: "info",
            text: options.startupNotice,
          }),
        );
      }
    };

    socket.onmessage = (ev: MessageEvent) => {
      if (typeof ev.data !== "string") {
        send(
          createMessage("sim:notice", {
            level: "error",
            text: "Binary WebSocket frames are not supported",
          }),
        );
        return;
      }

      try {
        const msg = parseClientMessage(ev.data);
        session.handleMessage(msg);
      } catch (err) {
        const text = err instanceof ProtocolError
          ? err.message
          : "Malformed protocol message";
        send(createMessage("sim:notice", { level: "error", text }));
      }
    };

    socket.onclose = () => {
      session.dispose();
    };

    socket.onerror = () => {
      session.dispose();
    };

    return response;
  };
}
