import {
  assertAlmostEquals,
  assertEquals,
  assertExists,
  assertThrows,
} from "@std/assert";
import {
  ConfigStore,
  DEFAULT_SERVER_DEFAULTS,
  type StorageLike,
} from "../client/config/config-store.ts";
import {
  MapParseError,
  MinimalXmlAdapter,
  parseRadarMapXml,
} from "../client/map/xml-map-parser.ts";
import {
  DEFAULT_SERVER_CONFIG,
  loadServerConfig,
  parseServerConfigJson,
} from "../server/config.ts";
import { NAUTICAL_MILE_METERS } from "../shared/projection/stereographic.ts";
import { nextThemePreference, resolveThemeMode } from "../shared/types.ts";

Deno.test("XML map parser: parses maps/langen-training.xml with all 8 primitives and 7 layers", async () => {
  const xmlText = await Deno.readTextFile("maps/langen-training.xml");
  const { map, projection } = parseRadarMapXml(
    xmlText,
    new MinimalXmlAdapter(),
  );

  assertEquals(map.id, "langen-training");
  assertEquals(map.name, "Langen Training Sector (EDGG)");
  assertAlmostEquals(map.projection.center.lat, 50 + 2 / 60, 1e-6);
  assertAlmostEquals(map.projection.center.lon, 8 + 34 / 60 + 14 / 3600, 1e-6);
  assertEquals(map.projection.initialSpanMeters, 280_000);

  // Verify layer roster & default visibility
  assertEquals(map.layers.length, 7);
  assertEquals(map.layersById["BASIC"]?.defaultVisible, true);
  assertEquals(map.layersById["ATS_ROUTES"]?.defaultVisible, true);
  assertEquals(map.layersById["FIXES"]?.defaultVisible, true);
  assertEquals(map.layersById["AIRPORTS"]?.defaultVisible, true);
  assertEquals(map.layersById["CTR"]?.defaultVisible, false);
  assertEquals(map.layersById["NAVAIDS"]?.defaultVisible, false);
  assertEquals(map.layersById["RESTRICTED"]?.defaultVisible, false);

  // Verify XML entity decoding (&amp; -> &)
  assertEquals(map.layersById["ATS_ROUTES"]?.name, "ATS Routes & Airways");

  // Verify all 8 geometry primitive kinds are represented
  const kinds = new Set<string>();
  for (const layer of map.layers) {
    for (const el of layer.elements) {
      kinds.add(el.kind);
    }
  }
  assertEquals(
    kinds,
    new Set([
      "polygon",
      "line",
      "fix",
      "airport",
      "runway",
      "navaid",
      "circle",
      "arc",
    ]),
  );

  // Verify fixes index & projected coordinates
  const psa = map.fixesById["PSA"];
  assertExists(psa);
  assertEquals(psa.name, "SPESSART");
  const expectedPsa = projection.project(psa.geo);
  assertAlmostEquals(psa.pos.x, expectedPsa.x, 1e-6);
  assertAlmostEquals(psa.pos.y, expectedPsa.y, 1e-6);
  // Spessart is east-southeast of Frankfurt (~55 km E, ~12 km S)
  assertEquals(psa.pos.x > 40_000 && psa.pos.x < 70_000, true);
  assertEquals(psa.pos.y < 0 && psa.pos.y > -25_000, true);

  assertExists(map.fixesById["KNG"]);

  // Verify circle NM -> meters conversion & arc degrees
  const ctrLayer = map.layersById["CTR"];
  assertExists(ctrLayer);
  const tma = ctrLayer.elements.find((e) => e.id === "EDDF_TMA");
  assertExists(tma);
  assertEquals(tma.kind, "circle");
  if (tma.kind === "circle") {
    assertAlmostEquals(tma.radiusMeters, 25 * NAUTICAL_MILE_METERS, 1e-6);
    assertEquals(tma.lineStyle, "dotted");
  }

  const arc = ctrLayer.elements.find((e) => e.id === "ILS_25_ARC");
  assertExists(arc);
  assertEquals(arc.kind, "arc");
  if (arc.kind === "arc") {
    assertAlmostEquals(arc.radiusMeters, 12 * NAUTICAL_MILE_METERS, 1e-6);
    assertEquals(arc.startDeg, 35);
    assertEquals(arc.endDeg, 125);
  }
});

Deno.test("XML map parser: rejects malformed XML and invalid schema elements", () => {
  const adapter = new MinimalXmlAdapter();

  const badDocs: readonly { readonly name: string; readonly xml: string }[] = [
    { name: "empty", xml: "" },
    { name: "unclosed tag", xml: `<radarMap id="x"><projection` },
    { name: "mismatched closing tag", xml: `<radarMap id="x"></other>` },
    { name: "wrong root", xml: `<map id="x"></map>` },
    {
      name: "missing projection",
      xml: `<radarMap id="x"><layers></layers></radarMap>`,
    },
    {
      name: "missing layers",
      xml:
        `<radarMap id="x"><projection centerLat="50" centerLon="8" initialSpanMeters="100000" /></radarMap>`,
    },
    {
      name: "invalid DMS coord",
      xml: `<radarMap id="x">
        <projection centerLat="50" centerLon="8" initialSpanMeters="100000" />
        <layers><layer id="L1"><fix id="BAD" pos="N99 00 00.00 E008 00 00.00" /></layer></layers>
      </radarMap>`,
    },
    {
      name: "invalid lineStyle",
      xml: `<radarMap id="x">
        <projection centerLat="50" centerLon="8" initialSpanMeters="100000" />
        <layers><layer id="L1">
          <circle id="C1" centerPos="N50 00 00.00 E008 00 00.00" radiusNm="5" lineStyle="wavy" />
        </layer></layers>
      </radarMap>`,
    },
    {
      name: "invalid navaid type",
      xml: `<radarMap id="x">
        <projection centerLat="50" centerLon="8" initialSpanMeters="100000" />
        <layers><layer id="L1">
          <navaid id="N1" type="LASER" pos="N50 00 00.00 E008 00 00.00" />
        </layer></layers>
      </radarMap>`,
    },
    {
      name: "closed polygon with fewer than 3 points",
      xml: `<radarMap id="x">
        <projection centerLat="50" centerLon="8" initialSpanMeters="100000" />
        <layers><layer id="L1">
          <polygon id="P1" closed="true">
            <point pos="N50 00 00.00 E008 00 00.00" />
            <point pos="N50 10 00.00 E008 10 00.00" />
          </polygon>
        </layer></layers>
      </radarMap>`,
    },
    {
      name: "duplicate layer id",
      xml: `<radarMap id="x">
        <projection centerLat="50" centerLon="8" initialSpanMeters="100000" />
        <layers><layer id="DUP" /><layer id="DUP" /></layers>
      </radarMap>`,
    },
    {
      name: "unknown element inside layer",
      xml: `<radarMap id="x">
        <projection centerLat="50" centerLon="8" initialSpanMeters="100000" />
        <layers><layer id="L1"><triangle id="T1" /></layer></layers>
      </radarMap>`,
    },
  ];

  for (const tc of badDocs) {
    assertThrows(
      () => parseRadarMapXml(tc.xml, adapter),
      MapParseError,
      undefined,
      `Expected MapParseError for case: ${tc.name}`,
    );
  }
});

Deno.test("ConfigStore: persists theme, layers, and viewport cleanly without clobbering defaults", () => {
  const mem = new Map<string, string>();
  const storage: StorageLike = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => {
      mem.set(k, v);
    },
    removeItem: (k) => {
      mem.delete(k);
    },
  };

  const store = new ConfigStore(DEFAULT_SERVER_DEFAULTS, storage);
  assertEquals(store.get().theme, "system");
  assertEquals(store.get().showDescriptions, true);
  assertEquals(store.get().advancedConversationTracking, false);
  assertEquals(store.get().radioChatOpen, false);

  store.update({
    theme: "daylight",
    showDescriptions: false,
    advancedConversationTracking: true,
    radioChatOpen: true,
  });
  store.setViewport("langen-training", {
    centerX: 1200,
    centerY: -3400,
    scale: 0.003,
  });

  // Viewport save must NOT populate an empty visibleLayers array
  assertEquals(store.getMapConfig("langen-training")?.visibleLayers, undefined);

  store.setVisibleLayers("langen-training", ["BASIC", "CTR"]);

  // Reload into a fresh ConfigStore instance
  const reloaded = new ConfigStore(DEFAULT_SERVER_DEFAULTS, storage);
  assertEquals(reloaded.get().theme, "daylight");
  assertEquals(reloaded.get().showDescriptions, false);
  assertEquals(reloaded.get().advancedConversationTracking, true);
  assertEquals(reloaded.get().radioChatOpen, true);
  assertEquals(reloaded.getMapConfig("langen-training")?.visibleLayers, [
    "BASIC",
    "CTR",
  ]);
  assertEquals(reloaded.getMapConfig("langen-training")?.viewport, {
    centerX: 1200,
    centerY: -3400,
    scale: 0.003,
  });

  // Corrupted JSON falls back safely to defaults
  storage.setItem("atc-radar:v1:config", "{corrupt-json");
  const recovered = new ConfigStore(DEFAULT_SERVER_DEFAULTS, storage);
  assertEquals(recovered.get().theme, "system");
  assertEquals(recovered.get().advancedConversationTracking, false);
  assertEquals(recovered.get().radioChatOpen, false);
});

Deno.test("ThemePreference: follows OS system state and cycles manual overrides cleanly", () => {
  // System mode tracks OS prefers-color-scheme
  assertEquals(resolveThemeMode("system", true), "dark");
  assertEquals(resolveThemeMode("system", false), "daylight");
  // Manual overrides ignore OS state
  assertEquals(resolveThemeMode("daylight", true), "daylight");
  assertEquals(resolveThemeMode("dark", false), "dark");

  // Dark OS cycle: system (dark) -> daylight (immediate flip) -> dark -> system
  assertEquals(nextThemePreference("system", true), "daylight");
  assertEquals(nextThemePreference("daylight", true), "dark");
  assertEquals(nextThemePreference("dark", true), "system");

  // Light OS cycle: system (light) -> dark (immediate flip) -> daylight -> system
  assertEquals(nextThemePreference("system", false), "dark");
  assertEquals(nextThemePreference("dark", false), "daylight");
  assertEquals(nextThemePreference("daylight", false), "system");
});

Deno.test("Server config.json loader: loads config.json, clamps pttReleaseDelayMs, and falls back safely", async () => {
  // Loads repo root config.json
  const fromDisk = await loadServerConfig(Deno.cwd());
  assertEquals(fromDisk.pttReleaseDelayMs, 100);
  assertEquals(
    fromDisk.defaultExerciseId,
    DEFAULT_SERVER_CONFIG.defaultExerciseId,
  );

  // Valid custom value & clamping
  assertEquals(
    parseServerConfigJson(JSON.stringify({ pttReleaseDelayMs: 250 }))
      .pttReleaseDelayMs,
    250,
  );
  assertEquals(
    parseServerConfigJson(JSON.stringify({ pttReleaseDelayMs: 5000 }))
      .pttReleaseDelayMs,
    2000,
  );
  assertEquals(
    parseServerConfigJson(JSON.stringify({ pttReleaseDelayMs: -15 }))
      .pttReleaseDelayMs,
    0,
  );

  // Malformed JSON or missing directory falls back cleanly to defaults
  assertEquals(
    parseServerConfigJson("{broken").pttReleaseDelayMs,
    DEFAULT_SERVER_CONFIG.pttReleaseDelayMs,
  );
  const missing = await loadServerConfig("/nonexistent-dir-for-config-test");
  assertEquals(
    missing.pttReleaseDelayMs,
    DEFAULT_SERVER_CONFIG.pttReleaseDelayMs,
  );
});
