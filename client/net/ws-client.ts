import {
  type ClientMessage,
  createMessage,
  parseServerMessage,
  type ServerMessage,
} from "../../shared/protocol.ts";

export interface WsClientHandlers {
  readonly onMessage: (msg: ServerMessage) => void;
  readonly onClose: () => void;
  readonly onError: (message: string) => void;
}

/**
 * Browser WebSocket client with typed protocol dispatch & runtime validation.
 */
export class RadarWsClient {
  readonly #handlers: WsClientHandlers;
  #socket: WebSocket | null = null;

  constructor(handlers: WsClientHandlers) {
    this.#handlers = handlers;
  }

  get isOpen(): boolean {
    return this.#socket !== null && this.#socket.readyState === WebSocket.OPEN;
  }

  connect(url?: string): void {
    this.disconnect();
    const targetUrl = url ?? this.#defaultWsUrl();
    const ws = new WebSocket(targetUrl);
    this.#socket = ws;

    ws.onmessage = (ev: MessageEvent) => {
      if (this.#socket !== ws) return;
      if (typeof ev.data !== "string") return;
      try {
        const msg = parseServerMessage(ev.data);
        this.#handlers.onMessage(msg);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        this.#handlers.onError(`Protocol error: ${detail}`);
      }
    };

    ws.onerror = () => {
      if (this.#socket !== ws) return;
      this.#handlers.onError("WebSocket connection error");
    };

    ws.onclose = () => {
      if (this.#socket !== ws) return;
      this.#socket = null;
      this.#handlers.onClose();
    };
  }

  disconnect(): void {
    if (!this.#socket) return;
    const ws = this.#socket;
    this.#socket = null;
    ws.onmessage = null;
    ws.onerror = null;
    ws.onclose = null;
    if (
      ws.readyState === WebSocket.OPEN ||
      ws.readyState === WebSocket.CONNECTING
    ) {
      ws.close();
    }
  }

  send(msg: ClientMessage): boolean {
    if (!this.#socket || this.#socket.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.#socket.send(JSON.stringify(msg));
    return true;
  }

  loadExercise(exerciseId: string, voiceModel: string): boolean {
    return this.send(
      createMessage("sim:load", { exerciseId, voiceModel }),
    );
  }

  start(): boolean {
    return this.send(createMessage("sim:start", {}));
  }

  pause(): boolean {
    return this.send(createMessage("sim:pause", {}));
  }

  resume(): boolean {
    return this.send(createMessage("sim:resume", {}));
  }

  terminate(): boolean {
    return this.send(createMessage("sim:terminate", {}));
  }

  setSpeed(multiplier: number): boolean {
    return this.send(createMessage("sim:speed", { multiplier }));
  }

  sendClearance(
    text: string,
    source: "speech" | "text",
    voiceModel: string,
  ): boolean {
    return this.send(
      createMessage("voice:clearance", { text, source, voiceModel }),
    );
  }

  sendAudioClearance(
    audioBase64: string,
    format: "wav",
    voiceModel: string,
  ): boolean {
    return this.send(
      createMessage("voice:audio", { audioBase64, format, voiceModel }),
    );
  }

  #defaultWsUrl(): string {
    const protocol = globalThis.location.protocol === "https:" ? "wss:" : "ws:";
    return `${protocol}//${globalThis.location.host}/ws`;
  }
}
