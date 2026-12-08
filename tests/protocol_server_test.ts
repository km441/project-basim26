import {
  assertEquals,
  assertExists,
  assertMatch,
  assertThrows,
} from "@std/assert";
import { createAppHandler } from "../server/main.ts";
import {
  createMessage,
  parseClientMessage,
  parseServerMessage,
  ProtocolError,
  type ServerMessage,
} from "../shared/protocol.ts";

class MessageQueue {
  readonly #messages: ServerMessage[] = [];
  readonly #waiters: ((msg: ServerMessage) => void)[] = [];

  push(msg: ServerMessage): void {
    const waiter = this.#waiters.shift();
    if (waiter) {
      waiter(msg);
    } else {
      this.#messages.push(msg);
    }
  }

  async next(
    predicate?: (msg: ServerMessage) => boolean,
    timeoutMs = 3000,
  ): Promise<ServerMessage> {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error("Timed out waiting for WebSocket ServerMessage");
      }
      const msg = await this.#takeOne(remaining);
      if (!predicate || predicate(msg)) {
        return msg;
      }
    }
  }

  drain(): ServerMessage[] {
    return this.#messages.splice(0, this.#messages.length);
  }

  #takeOne(timeoutMs: number): Promise<ServerMessage> {
    const existing = this.#messages.shift();
    if (existing) return Promise.resolve(existing);

    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        const idx = this.#waiters.indexOf(onMsg);
        if (idx >= 0) this.#waiters.splice(idx, 1);
        reject(new Error("Timed out waiting for WebSocket message"));
      }, timeoutMs);

      const onMsg = (msg: ServerMessage) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(msg);
      };
      this.#waiters.push(onMsg);
    });
  }
}

Deno.test("Protocol codec: validates valid messages and rejects malformed frames", () => {
  const valid = JSON.stringify(
    createMessage("sim:load", {
      exerciseId: "SEAM09_LANGEN_BASIC",
      voiceModel: "en-US",
    }),
  );
  const parsed = parseClientMessage(valid);
  assertEquals(parsed.type, "sim:load");

  assertThrows(() => parseClientMessage("{bad"), ProtocolError);
  assertThrows(
    () =>
      parseClientMessage(
        JSON.stringify({
          version: 99,
          type: "sim:start",
          timestamp: 1,
          payload: {},
        }),
      ),
    ProtocolError,
  );
  assertThrows(
    () =>
      parseClientMessage(
        JSON.stringify(createMessage("sim:speed", { multiplier: 99 })),
      ),
    ProtocolError,
  );
  assertThrows(
    () =>
      parseClientMessage(
        JSON.stringify(createMessage("unknown:cmd", {})),
      ),
    ProtocolError,
  );
});

Deno.test("HTTP + WebSocket integration: bundle smoke test, kinematic lifecycle, and ADS-B replay", async () => {
  // Ensure dist/client.js exists for bundle smoke test
  let bundleExists = false;
  try {
    await Deno.stat("dist/client.js");
    bundleExists = true;
  } catch {
    bundleExists = false;
  }
  if (!bundleExists) {
    const build = new Deno.Command(Deno.execPath(), {
      args: [
        "bundle",
        "--platform=browser",
        "--sourcemap=linked",
        "-o",
        "dist/client.js",
        "client/main.ts",
      ],
    });
    const out = await build.output();
    assertEquals(out.success, true, "Failed to build dist/client.js");
  }

  const handler = await createAppHandler({
    tickBaseMs: 25,
    loadDelayMs: 10,
    liveOptions: {
      fetchFn: () =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              time: 1733569200,
              states: [
                [
                  "3c6441",
                  "DLH999  ",
                  "Germany",
                  1733569199,
                  1733569200,
                  8.65,
                  50.05,
                  6096,
                  false,
                  210,
                  270,
                  0,
                  null,
                  6200,
                  "1000",
                  false,
                  0,
                ],
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        ),
    },
  });

  const server = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen() {} },
    handler,
  );
  const port = server.addr.port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. HTTP endpoints + /dist/client.js smoke test
    const indexRes = await fetch(`${baseUrl}/`);
    assertEquals(indexRes.status, 200);
    assertMatch(await indexRes.text(), /map-canvas/);

    const bundleRes = await fetch(`${baseUrl}/dist/client.js`);
    assertEquals(bundleRes.status, 200);
    const bundleBody = await bundleRes.text();
    assertEquals(bundleBody.length > 1000, true);

    const exRes = await fetch(`${baseUrl}/api/exercises`);
    assertEquals(exRes.status, 200);
    const exercises = (await exRes.json()) as { id: string; kind: string }[];
    assertEquals(exercises.length, 4);
    assertEquals(
      exercises.some((e) =>
        e.id === "SEAM09_LANGEN_BASIC" && e.kind === "kinematic"
      ),
      true,
    );
    assertEquals(
      exercises.some((e) =>
        e.id === "ADSB_EDDF_REPLAY" && e.kind === "adsb-replay"
      ),
      true,
    );
    assertEquals(
      exercises.some((e) =>
        e.id === "ADSB_EDDF_LIVE" && e.kind === "adsb-live"
      ),
      true,
    );

    const mapRes = await fetch(`${baseUrl}/api/maps/langen-training`);
    assertEquals(mapRes.status, 200);
    assertMatch(await mapRes.text(), /<radarMap/);

    // 2. WebSocket lifecycle: welcome -> load -> ready -> start -> pause -> resume -> terminate
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const queue = new MessageQueue();
    ws.onmessage = (ev) => {
      queue.push(parseServerMessage(String(ev.data)));
    };

    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error("WebSocket failed to open"));
    });

    const welcome = await queue.next((m) => m.type === "session:welcome");
    assertEquals(welcome.type, "session:welcome");
    if (welcome.type === "session:welcome") {
      assertEquals(welcome.payload.exercises.length, 4);
    }

    // Load SEAM09_LANGEN_BASIC
    ws.send(
      JSON.stringify(
        createMessage("sim:load", {
          exerciseId: "SEAM09_LANGEN_BASIC",
          voiceModel: "en-US",
        }),
      ),
    );
    const loadingMsg = await queue.next(
      (m) => m.type === "sim:state" && m.payload.state === "loading",
    );
    assertEquals(loadingMsg.type, "sim:state");

    const readyMsg = await queue.next(
      (m) => m.type === "sim:state" && m.payload.state === "ready",
    );
    assertEquals(readyMsg.type, "sim:state");

    // Start simulation and confirm tracks + clock advance
    ws.send(JSON.stringify(createMessage("sim:start", {})));
    const firstTracks = await queue.next(
      (m) => m.type === "radar:tracks" && m.payload.simTimeSec >= 2,
    );
    assertEquals(firstTracks.type, "radar:tracks");
    if (firstTracks.type === "radar:tracks") {
      assertEquals(firstTracks.payload.aircraft.length, 8);
    }

    // Establish initial contact with entering AFR324 first (VC-11)
    ws.send(
      JSON.stringify(
        createMessage("voice:clearance", {
          text: "Air France three two four identified",
          source: "speech",
          voiceModel: "en-US",
        }),
      ),
    );
    const identReadback = await queue.next(
      (m) =>
        m.type === "voice:readback" &&
        m.payload.callsign === "AFR324" &&
        m.payload.commandSummary === "IDENT",
    );
    assertEquals(identReadback.type, "voice:readback");

    // Issue spoken compound ICAO clearance over WebSocket and verify readback + kinematic target update
    ws.send(
      JSON.stringify(
        createMessage("voice:clearance", {
          text:
            "Air France three two four climb flight level two eight zero turn right heading zero nine zero",
          source: "speech",
          voiceModel: "en-US",
        }),
      ),
    );
    const clearanceReadback = await queue.next(
      (m) =>
        m.type === "voice:readback" &&
        m.payload.callsign === "AFR324" &&
        m.payload.commandSummary !== "CHECK-IN",
    );
    assertEquals(clearanceReadback.type, "voice:readback");
    if (clearanceReadback.type === "voice:readback") {
      assertEquals(clearanceReadback.payload.accepted, true);
      assertMatch(
        clearanceReadback.payload.pilotText,
        /Climbing flight level two eight zero.*Turning right heading zero niner zero/i,
      );
    }

    const updatedTracks = await queue.next(
      (m) =>
        m.type === "radar:tracks" &&
        m.payload.aircraft.some(
          (a) =>
            a.callsign === "AFR324" &&
            a.targetFlightLevel === 280 &&
            a.targetHeadingDeg === 90 &&
            a.verticalTrend === "climbing",
        ),
    );
    assertEquals(updatedTracks.type, "radar:tracks");

    // Pause simulation and confirm clock freezes
    ws.send(JSON.stringify(createMessage("sim:pause", {})));
    await queue.next(
      (m) => m.type === "sim:state" && m.payload.state === "paused",
    );
    queue.drain();
    await new Promise((r) => setTimeout(r, 80));
    const tracksWhilePaused = queue.drain().filter(
      (m) => m.type === "radar:tracks",
    );
    assertEquals(tracksWhilePaused.length, 0);

    // Resume simulation and confirm clock resumes advancing
    ws.send(JSON.stringify(createMessage("sim:resume", {})));
    const resumedTracks = await queue.next((m) => m.type === "radar:tracks");
    assertEquals(resumedTracks.type, "radar:tracks");

    // Terminate and confirm aircraft clear
    ws.send(JSON.stringify(createMessage("sim:terminate", {})));
    await queue.next(
      (m) => m.type === "sim:state" && m.payload.state === "terminated",
    );
    const clearedTracks = await queue.next(
      (m) => m.type === "radar:tracks" && m.payload.aircraft.length === 0,
    );
    assertEquals(clearedTracks.type, "radar:tracks");

    // 3. Load and run ADS-B replay exercise + confirm clearances disabled
    ws.send(
      JSON.stringify(
        createMessage("sim:load", {
          exerciseId: "ADSB_EDDF_REPLAY",
          voiceModel: "en-US",
        }),
      ),
    );
    await queue.next(
      (m) => m.type === "sim:state" && m.payload.state === "ready",
    );

    ws.send(JSON.stringify(createMessage("sim:start", {})));
    const adsbTracks = await queue.next(
      (m) => m.type === "radar:tracks" && m.payload.aircraft.length === 8,
    );
    assertEquals(adsbTracks.type, "radar:tracks");

    ws.send(
      JSON.stringify(
        createMessage("voice:clearance", {
          text: "DLH401 FL280",
          source: "text",
          voiceModel: "en-US",
        }),
      ),
    );
    const readback = await queue.next((m) => m.type === "voice:readback");
    assertExists(readback);
    if (readback.type === "voice:readback") {
      assertEquals(readback.payload.accepted, false);
      assertEquals(
        readback.payload.pilotText,
        "ADS-B replay mode — clearances disabled",
      );
    }

    ws.send(JSON.stringify(createMessage("sim:terminate", {})));
    await queue.next(
      (m) => m.type === "sim:state" && m.payload.state === "terminated",
    );

    // 4. Load and run live OpenSky ADS-B monitoring pseudo-exercise (mocked fetch)
    ws.send(
      JSON.stringify(
        createMessage("sim:load", {
          exerciseId: "ADSB_EDDF_LIVE",
          voiceModel: "en-US",
        }),
      ),
    );
    await queue.next(
      (m) => m.type === "sim:state" && m.payload.state === "ready",
    );

    ws.send(JSON.stringify(createMessage("sim:start", {})));
    const liveTracks = await queue.next(
      (m) =>
        m.type === "radar:tracks" &&
        m.payload.aircraft.some((a) => a.callsign === "DLH999"),
    );
    assertEquals(liveTracks.type, "radar:tracks");

    ws.send(
      JSON.stringify(
        createMessage("voice:clearance", {
          text: "DLH999 FL280",
          source: "text",
          voiceModel: "en-US",
        }),
      ),
    );
    const liveReadback = await queue.next((m) => m.type === "voice:readback");
    if (liveReadback.type === "voice:readback") {
      assertEquals(liveReadback.payload.accepted, false);
      assertEquals(
        liveReadback.payload.pilotText,
        "ADS-B live monitoring mode — clearances disabled",
      );
    }

    ws.send(JSON.stringify(createMessage("sim:terminate", {})));
    await queue.next(
      (m) => m.type === "sim:state" && m.payload.state === "terminated",
    );

    const closed = new Promise<void>((resolve) => {
      ws.onclose = () => resolve();
    });
    ws.close();
    await closed;
  } finally {
    await server.shutdown();
  }
});
