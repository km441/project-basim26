import { assertEquals } from "@std/assert";
import {
  ConversationTracker,
  isInitialRadioContact,
} from "../client/audio/conversation-tracker.ts";
import {
  createMessage,
  type VoiceReadbackMessage,
} from "../shared/protocol.ts";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => globalThis.setTimeout(resolve, ms));
}

function makeCheckin(callsign: string, text?: string): VoiceReadbackMessage {
  return createMessage("voice:readback", {
    callsign,
    accepted: true,
    commandSummary: "CHECK-IN",
    pilotText: text ?? `Langen Radar, ${callsign}, flight level two four zero`,
  });
}

function makeReply(
  callsign: string | null,
  pilotText: string,
  opts: { accepted?: boolean; commandSummary?: string } = {},
): VoiceReadbackMessage {
  return createMessage("voice:readback", {
    callsign,
    accepted: opts.accepted ?? true,
    ...(opts.commandSummary ? { commandSummary: opts.commandSummary } : {}),
    pilotText,
  });
}

Deno.test("ConversationTracker: delivers initial contacts immediately when disabled", () => {
  const delivered: VoiceReadbackMessage[] = [];
  const tracker = new ConversationTracker({
    enabled: false,
    settleDelayMs: 40,
    onDeliverCheckin: (msg) => delivered.push(msg),
  });
  tracker.setSimRunning(true);
  tracker.setPttActive(true);

  const checkin = makeCheckin("AFR324");
  assertEquals(isInitialRadioContact(checkin), true);
  assertEquals(tracker.handleReadback(checkin), true);
  assertEquals(tracker.deferredCount, 0);
  assertEquals(delivered.length, 0);

  tracker.dispose();
});

Deno.test("ConversationTracker: postpones check-in while PTT is active, awaits clearance readback & TTS, then delivers after settle delay", async () => {
  const delivered: string[] = [];
  const counts: number[] = [];

  const tracker = new ConversationTracker({
    enabled: true,
    settleDelayMs: 45,
    onDeliverCheckin: (msg) => {
      delivered.push(msg.payload.callsign ?? "");
    },
    onDeferredCountChange: (count) => counts.push(count),
  });
  tracker.setSimRunning(true);

  // User starts talking on PTT
  tracker.setPttActive(true);

  // Incoming initial contact during PTT must be postponed
  assertEquals(tracker.handleReadback(makeCheckin("LOT121")), false);
  assertEquals(tracker.deferredCount, 1);

  // User releases PTT — post-PTT grace window holds the channel during async WAV/STT
  tracker.setPttActive(false);
  await delay(15);
  assertEquals(delivered, []);

  // Client submits clearance before settle delay expires
  tracker.noteClearanceSent();
  await delay(60);
  assertEquals(delivered, []);

  // Direct pilot reply arrives — always delivered immediately
  const reply = makeReply("AFR324", "Climbing flight level two eight zero");
  assertEquals(tracker.handleReadback(reply), true);

  // Pilot TTS speaks the reply — check-in stays postponed
  tracker.setTtsActive(true);
  await delay(60);
  assertEquals(delivered, []);

  // Pilot TTS finishes — delivered after settle delay
  tracker.setTtsActive(false);
  assertEquals(delivered, []);
  await delay(70);
  assertEquals(delivered, ["LOT121"]);
  assertEquals(tracker.deferredCount, 0);
  assertEquals(counts, [1, 0]);

  tracker.dispose();
});

Deno.test("ConversationTracker: re-pressing PTT during settle window keeps check-in postponed", async () => {
  const delivered: string[] = [];
  const tracker = new ConversationTracker({
    enabled: true,
    settleDelayMs: 50,
    onDeliverCheckin: (msg) => delivered.push(msg.payload.callsign ?? ""),
  });
  tracker.setSimRunning(true);
  tracker.setPttActive(true);
  assertEquals(tracker.handleReadback(makeCheckin("DLH15X")), false);

  tracker.setPttActive(false);
  await delay(20);
  // Trainee starts speaking again before the settle window elapses
  tracker.setPttActive(true);
  await delay(60);
  assertEquals(delivered, []);

  // Final release lets check-in deliver after settle delay
  tracker.setPttActive(false);
  await delay(75);
  assertEquals(delivered, ["DLH15X"]);

  tracker.dispose();
});

Deno.test("ConversationTracker: drains multiple postponed check-ins FIFO one at a time", async () => {
  const delivered: string[] = [];
  const tracker = new ConversationTracker({
    enabled: true,
    settleDelayMs: 30,
    onDeliverCheckin: (msg) => {
      delivered.push(msg.payload.callsign ?? "");
      // Simulate pilot TTS activating immediately on delivery
      tracker.setTtsActive(true);
    },
  });
  tracker.setSimRunning(true);
  tracker.setPttActive(true);

  assertEquals(tracker.handleReadback(makeCheckin("AFR324")), false);
  assertEquals(tracker.handleReadback(makeCheckin("LOT121")), false);
  assertEquals(tracker.deferredCount, 2);

  tracker.setPttActive(false);
  await delay(55);
  // Only first check-in delivered while TTS is active
  assertEquals(delivered, ["AFR324"]);
  assertEquals(tracker.deferredCount, 1);

  // Still held while first pilot speaks
  await delay(50);
  assertEquals(delivered, ["AFR324"]);

  // First pilot finishes speaking -> second check-in delivers after settle pause
  tracker.setTtsActive(false);
  await delay(55);
  assertEquals(delivered, ["AFR324", "LOT121"]);
  assertEquals(tracker.deferredCount, 0);

  tracker.dispose();
});

Deno.test("ConversationTracker: drops stale deferred check-in if aircraft was proactively identified", async () => {
  const delivered: string[] = [];
  const tracker = new ConversationTracker({
    enabled: true,
    settleDelayMs: 30,
    onDeliverCheckin: (msg) => delivered.push(msg.payload.callsign ?? ""),
  });
  tracker.setSimRunning(true);
  tracker.setPttActive(true);
  assertEquals(tracker.handleReadback(makeCheckin("BER8113")), false);
  assertEquals(tracker.deferredCount, 1);

  tracker.setPttActive(false);
  tracker.noteClearanceSent();
  assertEquals(
    tracker.handleReadback(
      makeReply("BER8113", "Roger, Air Berlin eight one one three", {
        accepted: true,
        commandSummary: "IDENT",
      }),
    ),
    true,
  );
  assertEquals(tracker.deferredCount, 0);

  await delay(55);
  assertEquals(delivered, []);
  tracker.dispose();
});

Deno.test("ConversationTracker: respects pause/resume, flushes when disabled, and clears on resetSession", async () => {
  const delivered: string[] = [];
  const tracker = new ConversationTracker({
    enabled: true,
    settleDelayMs: 30,
    onDeliverCheckin: (msg) => delivered.push(msg.payload.callsign ?? ""),
  });
  tracker.setSimRunning(true);
  tracker.setPttActive(true);
  assertEquals(tracker.handleReadback(makeCheckin("SWR5593")), false);

  // Pause simulation before releasing PTT -> must NOT deliver while paused
  tracker.setSimRunning(false);
  tracker.setPttActive(false);
  await delay(55);
  assertEquals(delivered, []);
  assertEquals(tracker.deferredCount, 1);

  // Resume simulation -> delivers after settle delay
  tracker.setSimRunning(true);
  await delay(55);
  assertEquals(delivered, ["SWR5593"]);

  // Toggling OFF while a check-in is held flushes immediately
  tracker.setPttActive(true);
  assertEquals(tracker.handleReadback(makeCheckin("AUA6MY")), false);
  tracker.setEnabled(false);
  assertEquals(delivered, ["SWR5593", "AUA6MY"]);
  assertEquals(tracker.deferredCount, 0);

  // resetSession discards deferred check-ins on terminate/disconnect
  tracker.setEnabled(true);
  tracker.setPttActive(true);
  assertEquals(tracker.handleReadback(makeCheckin("DIEWA")), false);
  assertEquals(tracker.deferredCount, 1);
  tracker.resetSession();
  assertEquals(tracker.deferredCount, 0);
  tracker.setSimRunning(true);
  await delay(55);
  assertEquals(delivered, ["SWR5593", "AUA6MY"]);

  tracker.dispose();
});

Deno.test("ConversationTracker: expires unanswered pending clearance via safety timeout", async () => {
  const delivered: string[] = [];
  const tracker = new ConversationTracker({
    enabled: true,
    settleDelayMs: 20,
    pendingResponseTimeoutMs: 100,
    onDeliverCheckin: (msg) => delivered.push(msg.payload.callsign ?? ""),
  });
  tracker.setSimRunning(true);
  tracker.noteClearanceSent();
  assertEquals(tracker.handleReadback(makeCheckin("DEPOR")), false);

  await delay(50);
  assertEquals(delivered, []);

  // Once safety timeout + settle delay pass, deferred check-in still gets delivered
  await delay(100);
  assertEquals(delivered, ["DEPOR"]);

  tracker.dispose();
});
