import { assertEquals } from "@std/assert";
import { callsignColorSlot, RadioChatStore } from "../client/ui/radio-chat.ts";

Deno.test("RadioChatStore: resolves pending AI Audio bubble in-place and ignores CHECK-IN for pending queue", () => {
  const store = new RadioChatStore();
  store.addSystemEvent("Exercise started", 0);

  // AI Audio transmission starts -> immediate "Transcribing…" bubble
  const pending = store.addPendingControllerMessage(12);
  assertEquals(pending.pending, true);
  assertEquals(pending.text, "Transcribing…");

  // Unrelated aircraft CHECK-IN arrives while AI Audio is transcribing -> must NOT consume pending bubble
  store.recordVoiceReadback(
    {
      callsign: "DLH15X",
      accepted: true,
      commandSummary: "CHECK-IN",
      pilotText:
        "Langen Radar, Lufthansa one five x-ray, flight level two two zero",
    },
    13,
  );
  assertEquals(pending.pending, true);
  assertEquals(pending.text, "Transcribing…");

  // Gemma 4 audio response arrives -> updates pending bubble in-place and appends aircraft reply
  const reply = store.recordVoiceReadback(
    {
      callsign: "AFR324",
      accepted: true,
      commandSummary: "FL280",
      transcript: "Air France three two four climb flight level two eight zero",
      pilotText:
        "Climbing flight level two eight zero, Air France three two four",
    },
    14,
  );

  assertEquals(pending.pending, false);
  assertEquals(
    pending.text,
    "Air France three two four climb flight level two eight zero",
  );
  assertEquals(pending.callsign, "AFR324");
  assertEquals(reply.kind, "aircraft");
  assertEquals(reply.callsign, "AFR324");
  assertEquals(store.getCallsigns(), ["DLH15X", "AFR324"]);
});

Deno.test("RadioChatStore: back-fills callsign on typed/STT controller messages and filters cleanly by callsign", () => {
  const store = new RadioChatStore();

  const ctrl1 = store.addControllerMessage("AFR324 FL280", 20);
  assertEquals(ctrl1.callsign, null);

  store.recordVoiceReadback(
    {
      callsign: "AFR324",
      accepted: true,
      commandSummary: "FL280",
      pilotText:
        "Climbing flight level two eight zero, Air France three two four",
    },
    21,
  );
  // Controller bubble was retroactively attributed to AFR324
  assertEquals(ctrl1.callsign, "AFR324");

  store.addControllerMessage("DLH15X identified", 30);
  store.recordVoiceReadback(
    {
      callsign: "DLH15X",
      accepted: true,
      commandSummary: "IDENT",
      pilotText: "Roger, Lufthansa one five x-ray",
    },
    31,
  );

  // Filter to AFR324 -> shows both controller & aircraft bubbles for AFR324 only
  store.setFilterCallsign("AFR324");
  const afrOnly = store.getVisibleEntries();
  assertEquals(afrOnly.length, 2);
  assertEquals(afrOnly[0].kind, "controller");
  assertEquals(afrOnly[1].kind, "aircraft");

  // Pending AI Audio bubble stays visible even when a callsign filter is active
  store.addPendingControllerMessage(40);
  assertEquals(store.getVisibleEntries().length, 3);

  // Reset to All
  store.setFilterCallsign(null);
  assertEquals(store.getVisibleEntries().length, 5);
});

Deno.test("RadioChatStore: cancelPending removes stuck transcribing bubbles while preserving debrief history, clear resets all", () => {
  const store = new RadioChatStore();
  store.addControllerMessage("AFR324 identified", 5);
  store.recordVoiceReadback(
    {
      callsign: "AFR324",
      accepted: true,
      commandSummary: "IDENT",
      pilotText: "Roger, Air France three two four",
    },
    6,
  );
  store.addPendingControllerMessage(10);
  assertEquals(store.entries.length, 3);

  // Terminate cancels unresolved pending bubble while keeping prior transcript
  assertEquals(store.cancelPending(), true);
  assertEquals(store.entries.length, 2);
  assertEquals(store.cancelPending(), false);

  store.addSystemEvent("Exercise terminated", 10);
  assertEquals(store.entries.length, 3);

  store.clear();
  assertEquals(store.entries.length, 0);
  assertEquals(store.getCallsigns(), []);
  assertEquals(store.filterCallsign, null);
});

Deno.test("callsignColorSlot: deterministically maps callsigns into [0..5]", () => {
  for (const cs of ["AFR324", "DLH15X", "BER8113", "LOT121", "SWR5593"]) {
    const slot = callsignColorSlot(cs);
    assertEquals(Number.isInteger(slot) && slot >= 0 && slot < 6, true);
    assertEquals(callsignColorSlot(cs), slot);
  }
});
