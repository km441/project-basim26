import { join } from "@std/path";
import {
  MinimalXmlAdapter,
  parseRadarMapXml,
} from "../../client/map/xml-map-parser.ts";
import type { ExerciseSummary, MapFixElement } from "../../shared/types.ts";
import {
  type AdsbLiveExerciseDefinition,
  AdsbLiveExerciseSource,
  type AdsbLiveOptions,
} from "./adsb-live.ts";
import {
  type AdsbReplayExerciseDefinition,
  AdsbReplayExerciseSource,
} from "./adsb-replay.ts";
import type { ExerciseSource } from "./exercise-source.ts";
import {
  type KinematicExerciseDefinition,
  KinematicExerciseSource,
} from "./kinematics.ts";

type ExerciseDefinition =
  | KinematicExerciseDefinition
  | AdsbReplayExerciseDefinition
  | AdsbLiveExerciseDefinition;

/**
 * Loads `exercises/*.json` scenarios and resolves map fix coordinates from `maps/*.xml`
 * so both kinematic training exercises and offline OpenSky ADS-B replays share one catalog.
 */
export class ExerciseLoader {
  readonly #definitions = new Map<string, ExerciseDefinition>();
  readonly #orderedIds: string[] = [];
  readonly #mapFixes = new Map<
    string,
    Readonly<Record<string, MapFixElement>>
  >();
  readonly #liveOptions: AdsbLiveOptions;

  constructor(liveOptions: AdsbLiveOptions = {}) {
    this.#liveOptions = liveOptions;
  }

  static async loadFromDisk(
    rootDir = Deno.cwd(),
    liveOptions: AdsbLiveOptions = {},
  ): Promise<ExerciseLoader> {
    const loader = new ExerciseLoader(liveOptions);
    const exercisesDir = join(rootDir, "exercises");
    const mapsDir = join(rootDir, "maps");

    const fileNames: string[] = [];
    for await (const entry of Deno.readDir(exercisesDir)) {
      if (entry.isFile && entry.name.endsWith(".json")) {
        fileNames.push(entry.name);
      }
    }
    fileNames.sort();

    const xmlAdapter = new MinimalXmlAdapter();

    for (const fileName of fileNames) {
      const raw = await Deno.readTextFile(join(exercisesDir, fileName));
      const def = JSON.parse(raw) as ExerciseDefinition;
      if (!def.id || !def.mapId || !def.kind) {
        throw new Error(`Invalid exercise definition in ${fileName}`);
      }

      if (!loader.#mapFixes.has(def.mapId)) {
        const xmlPath = join(mapsDir, `${def.mapId}.xml`);
        const xmlText = await Deno.readTextFile(xmlPath);
        const parsed = parseRadarMapXml(xmlText, xmlAdapter);
        loader.#mapFixes.set(def.mapId, parsed.map.fixesById);
      }

      loader.#definitions.set(def.id, def);
      loader.#orderedIds.push(def.id);
    }

    // Prefer SEAM09_LANGEN_BASIC first in catalog order for guided UX
    loader.#orderedIds.sort((a, b) => {
      if (a === "SEAM09_LANGEN_BASIC") return -1;
      if (b === "SEAM09_LANGEN_BASIC") return 1;
      return a.localeCompare(b);
    });

    return loader;
  }

  listSummaries(): readonly ExerciseSummary[] {
    return this.#orderedIds.map((id) => {
      const def = this.#definitions.get(id)!;
      return {
        id: def.id,
        name: def.name,
        description: def.description,
        kind: def.kind,
        mapId: def.mapId,
        defaultVoiceModel: def.defaultVoiceModel,
        defaultLevelBand: def.defaultLevelBand,
      };
    });
  }

  hasExercise(id: string): boolean {
    return this.#definitions.has(id);
  }

  getFixesForMap(mapId: string): readonly MapFixElement[] {
    const fixes = this.#mapFixes.get(mapId);
    return fixes ? Object.values(fixes) : [];
  }

  createSource(id: string): ExerciseSource {
    const def = this.#definitions.get(id);
    if (!def) {
      throw new Error(`Unknown exercise id "${id}"`);
    }
    if (def.kind === "adsb-replay") {
      return new AdsbReplayExerciseSource(def);
    }
    if (def.kind === "adsb-live") {
      return new AdsbLiveExerciseSource(def, this.#liveOptions);
    }
    const fixes = this.#mapFixes.get(def.mapId) ?? {};
    return new KinematicExerciseSource(def, fixes);
  }
}
