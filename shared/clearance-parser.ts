import type {
  AltitudeAction,
  ClearanceCommand,
  TurnDirection,
} from "../server/sim/exercise-source.ts";

/** Airline telephony designators -> ICAO 3-letter callsign prefixes (Thesis Ch. 7.4). */
const AIRLINE_TELEPHONY: readonly (readonly [string, string])[] = [
  ["air france", "AFR"],
  ["air berlin", "BER"],
  ["airberlin", "BER"],
  ["british airways", "BAW"],
  ["speedbird", "BAW"],
  ["lufthansa", "DLH"],
  ["swiss", "SWR"],
  ["austrian", "AUA"],
  ["easyjet", "EZY"],
  ["easy jet", "EZY"],
  ["easy", "EZY"],
  ["ryanair", "RYR"],
  ["emirates", "UAE"],
  ["klm", "KLM"],
  ["lot", "LOT"],
  ["pollot", "LOT"],
];

/** NATO phonetic alphabet -> single uppercase letter. */
const NATO_PHONETIC: Readonly<Record<string, string>> = {
  alpha: "A",
  alfa: "A",
  bravo: "B",
  charlie: "C",
  delta: "D",
  echo: "E",
  foxtrot: "F",
  golf: "G",
  hotel: "H",
  india: "I",
  juliet: "J",
  juliett: "J",
  kilo: "K",
  lima: "L",
  mike: "M",
  november: "N",
  oscar: "O",
  papa: "P",
  quebec: "Q",
  romeo: "R",
  sierra: "S",
  tango: "T",
  uniform: "U",
  victor: "V",
  whiskey: "W",
  whisky: "W",
  xray: "X",
  "x-ray": "X",
  yankee: "Y",
  zulu: "Z",
};

/** Spoken digit words -> single digit character. */
const DIGIT_WORDS: Readonly<Record<string, string>> = {
  zero: "0",
  oh: "0",
  one: "1",
  wun: "1",
  two: "2",
  three: "3",
  tree: "3",
  four: "4",
  fower: "4",
  five: "5",
  fife: "5",
  six: "6",
  seven: "7",
  eight: "8",
  ait: "8",
  nine: "9",
  niner: "9",
};

/** Spoken compound number words (e.g. "twenty" -> 20, "eighty" -> 80). */
const TEENS_AND_TENS: Readonly<Record<string, number>> = {
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fourty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

/** Known spoken waypoint/fix names -> 3/5-letter ICAO fix IDs from langen-training.xml. */
const SPOKEN_FIX_NAMES: Readonly<Record<string, string>> = {
  spessart: "PSA",
  koenig: "KNG",
  könig: "KNG",
  konig: "KNG",
  gedern: "GED",
  taunus: "TAU",
  ried: "RID",
  dinkelsbuehl: "DKB",
  dinkelsbühl: "DKB",
  dinkelsbuhl: "DKB",
  metro: "MTR",
  charlie: "CHA",
};

/** Keywords that mark the start of an ATC instruction (terminating a callsign prefix). */
const INSTRUCTION_KEYWORDS: ReadonlySet<string> = new Set([
  "climb",
  "climbing",
  "descend",
  "descending",
  "descent",
  "maintain",
  "maintaining",
  "stop",
  "fl",
  "flight",
  "level",
  "altitude",
  "turn",
  "turning",
  "left",
  "right",
  "fly",
  "hdg",
  "heading",
  "proceed",
  "dct",
  "direct",
  "spd",
  "speed",
  "reduce",
  "increase",
  "identified",
  "ident",
  "radar",
  "radio",
  "comm",
  "com",
  "comcheck",
  "commcheck",
  "how",
]);

function tokenize(raw: string): string[] {
  // Normalize punctuation, keep hyphen inside "x-ray" -> "xray", then split remaining hyphens
  // so spoken digit sequences like "zero-three-zero" tokenize cleanly.
  const normalized = raw
    .toLowerCase()
    .replaceAll("x-ray", "xray")
    .replaceAll("x ray", "xray")
    .replaceAll("-", " ")
    .replace(/[,;:.!?]+/g, " ")
    .trim();
  if (!normalized) return [];
  return normalized.split(/\s+/);
}

/**
 * Consume a spoken or numeric aviation integer starting at `tokens[index]`.
 * Handles:
 * - Numeric literals: `"280"`, `"090"`, `"250"`
 * - Digit-by-digit spoken numbers: `"two eight zero"` -> 280, `"zero nine zero"` -> 90
 * - Spoken tens/hundreds: `"two eighty"` -> 280, `"two hundred fifty"` -> 250, `"one eighty"` -> 180
 */
function parseSpokenNumber(
  tokens: readonly string[],
  startIdx: number,
): { readonly value: number; readonly nextIdx: number } | null {
  if (startIdx >= tokens.length) return null;

  const first = tokens[startIdx];
  // Direct numeric token like "280", "090", "FL280" stripped beforehand
  if (/^\d{1,4}$/.test(first)) {
    // Handle numeric + "thousand" (e.g. "5 thousand" -> 5000)
    if (startIdx + 1 < tokens.length && tokens[startIdx + 1] === "thousand") {
      let val = Number(first) * 1000;
      let nextIdx = startIdx + 2;
      if (
        nextIdx + 1 < tokens.length &&
        tokens[nextIdx + 1] === "hundred" &&
        (/^\d$/.test(tokens[nextIdx]) || tokens[nextIdx] in DIGIT_WORDS)
      ) {
        const h = tokens[nextIdx] in DIGIT_WORDS
          ? Number(DIGIT_WORDS[tokens[nextIdx]])
          : Number(tokens[nextIdx]);
        val += h * 100;
        nextIdx += 2;
      }
      return { value: val, nextIdx };
    }
    // Check if followed by more single/pair digits spoken separately by STT (e.g. "2 8 0" or "2 80")
    let combined = first;
    let idx = startIdx + 1;
    while (
      idx < tokens.length &&
      combined.length < 3 &&
      (/^\d{1,2}$/.test(tokens[idx]) || tokens[idx] in DIGIT_WORDS)
    ) {
      const part = tokens[idx] in DIGIT_WORDS
        ? DIGIT_WORDS[tokens[idx]]
        : tokens[idx];
      if (combined.length + part.length > 3) break;
      combined += part;
      idx++;
    }
    return { value: Number(combined), nextIdx: idx };
  }

  // Spoken word sequence
  let idx = startIdx;
  let digits = "";
  let numericValue: number | null = null;

  while (idx < tokens.length) {
    const tok = tokens[idx];
    if (tok === "thousand") {
      if (digits.length >= 1 && digits.length <= 2) {
        numericValue = (numericValue ?? 0) + Number(digits) * 1000;
        digits = "";
        idx++;
        continue;
      }
      if (numericValue !== null && numericValue < 100) {
        numericValue *= 1000;
        idx++;
        continue;
      }
      break;
    }

    if (tok === "hundred") {
      if (digits.length === 1) {
        numericValue = (numericValue ?? 0) + Number(digits) * 100;
        digits = "";
        idx++;
        continue;
      }
      if (numericValue !== null && numericValue < 10) {
        numericValue *= 100;
        idx++;
        continue;
      }
      break;
    }

    if (tok === "and" && numericValue !== null) {
      idx++;
      continue;
    }

    if (tok in DIGIT_WORDS) {
      const d = DIGIT_WORDS[tok];
      if (numericValue !== null) {
        // e.g. "two hundred" + "five" -> 205, or "two eighty" + "five" -> 285
        numericValue += Number(d);
        idx++;
        continue;
      }
      digits += d;
      idx++;
      if (digits.length >= 3) break;
      continue;
    }

    if (tok in TEENS_AND_TENS) {
      const n = TEENS_AND_TENS[tok];
      if (digits.length === 1) {
        // e.g. "two eighty" -> 280, "one eighty" -> 180
        numericValue = Number(digits) * 100 + n;
        digits = "";
        idx++;
        continue;
      }
      if (numericValue !== null) {
        numericValue += n;
        idx++;
        continue;
      }
      numericValue = n;
      idx++;
      continue;
    }

    if (
      /^\d{1,2}$/.test(tok) && digits.length > 0 &&
      digits.length + tok.length <= 3
    ) {
      digits += tok;
      idx++;
      if (digits.length >= 3) break;
      continue;
    }

    break;
  }

  if (numericValue !== null) {
    return { value: numericValue, nextIdx: idx };
  }
  if (digits.length > 0) {
    return { value: Number(digits), nextIdx: idx };
  }
  return null;
}

/**
 * Convert a slice of callsign tokens (spoken telephony, NATO phonetics, digits, or raw ICAO)
 * into a canonical uppercase callsign string.
 */
function normalizeCallsignTokens(tokens: readonly string[]): string {
  if (tokens.length === 0) return "";

  let idx = 0;
  let prefix = "";

  // 1. Check multi-word and single-word airline telephony prefixes
  const joined = tokens.join(" ");
  let extraTailTokens: string[] = [];
  for (const [phrase, icao] of AIRLINE_TELEPHONY) {
    const phraseTokens = phrase.split(" ");
    if (
      tokens.length >= phraseTokens.length &&
      phraseTokens.every((pt, i) => tokens[i] === pt)
    ) {
      prefix = icao;
      idx = phraseTokens.length;
      break;
    }
    // Handle glued airline + digits (e.g. "lufthansa15xray" -> DLH + "15" + "xray")
    if (
      phraseTokens.length === 1 &&
      tokens[0].startsWith(phrase) &&
      tokens[0].length > phrase.length &&
      /^\d/.test(tokens[0].slice(phrase.length))
    ) {
      prefix = icao;
      idx = 1;
      const tail = tokens[0].slice(phrase.length);
      extraTailTokens = tail.match(/\d+|[a-z]+/gi) ?? [tail];
      break;
    }
  }

  // Handle "k l m ..." / "l o t ..." spaced letters
  if (!prefix && joined.startsWith("k l m")) {
    prefix = "KLM";
    idx = 3;
  } else if (!prefix && joined.startsWith("l o t")) {
    prefix = "LOT";
    idx = 3;
  }

  // 2. If single alphanumeric compact callsign like "afr324" or "dlh15x"
  if (!prefix && tokens.length === 1 && /^[a-z0-9]{3,8}$/i.test(tokens[0])) {
    return tokens[0].toUpperCase();
  }

  // 3. Parse remaining suffix tokens (digits, NATO letters, or raw alphanumerics)
  const suffixTokens = [...extraTailTokens, ...tokens.slice(idx)];
  let suffix = "";
  for (const tok of suffixTokens) {
    if (tok in DIGIT_WORDS) {
      suffix += DIGIT_WORDS[tok];
    } else if (tok in TEENS_AND_TENS) {
      suffix += String(TEENS_AND_TENS[tok]);
    } else if (tok in NATO_PHONETIC) {
      suffix += NATO_PHONETIC[tok];
    } else if (/^[a-z0-9]+$/i.test(tok)) {
      suffix += tok.toUpperCase();
    }
  }

  return `${prefix}${suffix}`.toUpperCase();
}

/**
 * Extract the leading callsign and return the starting index of the instruction body.
 */
function extractCallsign(
  tokens: readonly string[],
  activeCallsigns: readonly string[],
): { readonly callsign: string; readonly bodyStartIdx: number } | null {
  if (tokens.length < 2) return null;

  const activeSet = new Set(activeCallsigns.map((c) => c.toUpperCase()));

  // Find first token that is clearly an instruction keyword (or compact FLxxx token)
  let splitIdx = -1;
  for (let i = 1; i < tokens.length; i++) {
    const tok = tokens[i];
    if (INSTRUCTION_KEYWORDS.has(tok) || /^fl\d{1,3}$/i.test(tok)) {
      splitIdx = i;
      break;
    }
  }

  if (splitIdx === -1) {
    return null;
  }

  // Try exact match against active callsigns first using shortest/longest prefix up to splitIdx
  if (activeSet.size > 0) {
    for (let end = splitIdx; end >= 1; end--) {
      const candidate = normalizeCallsignTokens(tokens.slice(0, end));
      if (activeSet.has(candidate)) {
        return { callsign: candidate, bodyStartIdx: end };
      }
    }
  }

  const fallback = normalizeCallsignTokens(tokens.slice(0, splitIdx));
  if (fallback.length < 3 || !/[A-Z]/.test(fallback)) {
    return null;
  }
  return { callsign: fallback, bodyStartIdx: splitIdx };
}

function normalizeFixToken(token: string): string {
  const lower = token.toLowerCase();
  if (lower in SPOKEN_FIX_NAMES) {
    return SPOKEN_FIX_NAMES[lower];
  }
  return token.toUpperCase();
}

function parseAltitudeAt(
  tokens: readonly string[],
  i: number,
): {
  readonly targetFlightLevel: number;
  readonly altitudeAction?: AltitudeAction;
  readonly nextIdx: number;
} | null {
  const tok = tokens[i];

  // Compact FL token: "fl280", "fl090"
  const compactFl = /^fl(\d{1,3})$/i.exec(tok);
  if (compactFl) {
    return { targetFlightLevel: Number(compactFl[1]), nextIdx: i + 1 };
  }

  // "stop climb [at] [flight level] ..." / "stop descent [at] [flight level] ..."
  let action: AltitudeAction | undefined;
  let j = i;
  if (
    tok === "stop" &&
    i + 1 < tokens.length &&
    (tokens[i + 1] === "climb" ||
      tokens[i + 1] === "climbing" ||
      tokens[i + 1] === "descend" ||
      tokens[i + 1] === "descending" ||
      tokens[i + 1] === "descent")
  ) {
    action = "maintain";
    j = i + 2;
  } else if (tok === "climb" || tok === "climbing") {
    action = "climb";
    j = i + 1;
  } else if (
    tok === "descend" || tok === "descending" || tok === "descent"
  ) {
    action = "descend";
    j = i + 1;
  } else if (tok === "maintain" || tok === "maintaining") {
    action = "maintain";
    j = i + 1;
  } else if (
    tok === "flight" || tok === "fl" || tok === "level" || tok === "altitude"
  ) {
    j = i + 1;
  } else {
    return null;
  }

  // Skip optional filler words: "to", "at", "and", "maintain", "flight", "level", "fl", "altitude"
  while (
    j < tokens.length &&
    (tokens[j] === "to" ||
      tokens[j] === "at" ||
      tokens[j] === "and" ||
      tokens[j] === "maintain" ||
      tokens[j] === "flight" ||
      tokens[j] === "level" ||
      tokens[j] === "fl" ||
      tokens[j] === "altitude")
  ) {
    j++;
  }

  if (j >= tokens.length) return null;

  const inlineFl = /^fl(\d{1,3})$/i.exec(tokens[j]);
  if (inlineFl) {
    return {
      targetFlightLevel: Number(inlineFl[1]),
      ...(action !== undefined ? { altitudeAction: action } : {}),
      nextIdx: j + 1,
    };
  }

  const num = parseSpokenNumber(tokens, j);
  if (!num) return null;

  // If spoken in feet (>= 1000, e.g. 5000 ft), convert to FL
  const targetFlightLevel = num.value >= 1000
    ? Math.round(num.value / 100)
    : num.value;
  let nextIdx = num.nextIdx;
  if (
    nextIdx < tokens.length &&
    (tokens[nextIdx] === "feet" || tokens[nextIdx] === "ft")
  ) {
    nextIdx++;
  }
  return {
    targetFlightLevel,
    ...(action !== undefined ? { altitudeAction: action } : {}),
    nextIdx,
  };
}

function parseHeadingAt(
  tokens: readonly string[],
  i: number,
): {
  readonly targetHeadingDeg: number;
  readonly turnDirection?: TurnDirection;
  readonly nextIdx: number;
} | null {
  const tok = tokens[i];
  if (
    tok !== "turn" &&
    tok !== "turning" &&
    tok !== "left" &&
    tok !== "right" &&
    tok !== "fly" &&
    tok !== "hdg" &&
    tok !== "heading"
  ) {
    return null;
  }

  let j = i;
  let turnDirection: TurnDirection | undefined;
  if (
    tokens[j] === "turn" || tokens[j] === "turning" || tokens[j] === "fly"
  ) {
    j++;
  }
  if (j < tokens.length && tokens[j] === "left") {
    turnDirection = "left";
    j++;
  } else if (j < tokens.length && tokens[j] === "right") {
    turnDirection = "right";
    j++;
  }
  while (
    j < tokens.length &&
    (tokens[j] === "hdg" ||
      tokens[j] === "heading" ||
      tokens[j] === "to" ||
      tokens[j] === "degrees")
  ) {
    j++;
  }

  const num = parseSpokenNumber(tokens, j);
  if (!num) return null;

  let nextIdx = num.nextIdx;
  if (nextIdx < tokens.length && tokens[nextIdx] === "degrees") {
    nextIdx++;
  }
  return {
    targetHeadingDeg: num.value,
    ...(turnDirection !== undefined ? { turnDirection } : {}),
    nextIdx,
  };
}

/**
 * Extract explicit altitude target & vertical verb ("climb" | "descend" | "maintain")
 * from raw spoken/transcribed ATC text without requiring callsign matching.
 */
export function extractSpokenAltitude(rawText: string): {
  readonly targetFlightLevel?: number;
  readonly altitudeAction?: AltitudeAction;
} {
  const tokens = tokenize(rawText);
  let targetFlightLevel: number | undefined;
  let altitudeAction: AltitudeAction | undefined;
  let i = 0;
  while (i < tokens.length) {
    const parsed = parseAltitudeAt(tokens, i);
    if (parsed) {
      targetFlightLevel = parsed.targetFlightLevel;
      if (parsed.altitudeAction !== undefined) {
        altitudeAction = parsed.altitudeAction;
      }
      i = parsed.nextIdx;
      continue;
    }
    // Capture standalone vertical verb even if number is repaired separately (e.g. text-mode STT)
    const tok = tokens[i];
    if (
      tok === "stop" &&
      i + 1 < tokens.length &&
      (tokens[i + 1] === "climb" ||
        tokens[i + 1] === "climbing" ||
        tokens[i + 1] === "descend" ||
        tokens[i + 1] === "descending" ||
        tokens[i + 1] === "descent")
    ) {
      altitudeAction = "maintain";
      i += 2;
      continue;
    }
    if (tok === "climb" || tok === "climbing") {
      altitudeAction = "climb";
    } else if (
      tok === "descend" || tok === "descending" || tok === "descent"
    ) {
      altitudeAction = "descend";
    }
    i++;
  }
  return {
    ...(targetFlightLevel !== undefined ? { targetFlightLevel } : {}),
    ...(altitudeAction !== undefined ? { altitudeAction } : {}),
  };
}

/**
 * Extract explicit heading target & turn direction from raw spoken/transcribed
 * ATC text without requiring callsign matching.
 */
export function extractSpokenHeading(rawText: string): {
  readonly targetHeadingDeg?: number;
  readonly turnDirection?: TurnDirection;
} {
  const tokens = tokenize(rawText);
  let targetHeadingDeg: number | undefined;
  let turnDirection: TurnDirection | undefined;
  let i = 0;
  while (i < tokens.length) {
    const parsed = parseHeadingAt(tokens, i);
    if (parsed) {
      targetHeadingDeg = parsed.targetHeadingDeg;
      if (parsed.turnDirection !== undefined) {
        turnDirection = parsed.turnDirection;
      }
      i = parsed.nextIdx;
      continue;
    }
    i++;
  }
  return {
    ...(targetHeadingDeg !== undefined ? { targetHeadingDeg } : {}),
    ...(turnDirection !== undefined ? { turnDirection } : {}),
  };
}

/**
 * Parse spoken English/ICAO ATC phraseology or compact text commands into a structured
 * `ClearanceCommand` (Thesis Ch. 7.4; Req. 32).
 *
 * Examples:
 * - `"Air France three two four climb flight level two eight zero"` -> `{ callsign: "AFR324", targetFlightLevel: 280, altitudeAction: "climb" }`
 * - `"Lufthansa one five x-ray turn left heading two one zero"` -> `{ callsign: "DLH15X", targetHeadingDeg: 210, turnDirection: "left" }`
 * - `"Air Berlin eight one one three proceed direct Spessart"` -> `{ callsign: "BER8113", directFix: "PSA" }`
 * - `"LOT one two one reduce speed two five zero knots"` -> `{ callsign: "LOT121", targetSpeedKt: 250 }`
 * - `"AFR324 FL180 HDG 090"` -> `{ callsign: "AFR324", targetFlightLevel: 180, targetHeadingDeg: 90 }`
 */
export function parseAtcClearance(
  rawText: string,
  activeCallsigns: readonly string[] = [],
): ClearanceCommand | null {
  const tokens = tokenize(rawText);
  const extracted = extractCallsign(tokens, activeCallsigns);
  if (!extracted) return null;

  const { callsign, bodyStartIdx } = extracted;

  let identified: boolean | undefined;
  let radioCheck: boolean | undefined;
  let targetFlightLevel: number | undefined;
  let altitudeAction: AltitudeAction | undefined;
  let targetHeadingDeg: number | undefined;
  let turnDirection: TurnDirection | undefined;
  let directFix: string | undefined;
  let targetSpeedKt: number | undefined;

  let i = bodyStartIdx;
  while (i < tokens.length) {
    const tok = tokens[i];

    // Radar identification ("identified", "ident", "radar contact")
    if (tok === "identified" || tok === "ident") {
      identified = true;
      i++;
      continue;
    }
    if (
      tok === "radar" &&
      i + 1 < tokens.length &&
      (tokens[i + 1] === "contact" || tokens[i + 1] === "identified")
    ) {
      identified = true;
      i += 2;
      continue;
    }

    // Radio / comm check ("radio check", "comm check", "com check", "comcheck", "how do you read")
    if (tok === "comcheck" || tok === "commcheck") {
      radioCheck = true;
      i++;
      continue;
    }
    if (
      (tok === "radio" || tok === "comm" || tok === "com") &&
      i + 1 < tokens.length &&
      tokens[i + 1] === "check"
    ) {
      radioCheck = true;
      i += 2;
      continue;
    }
    if (
      tok === "how" &&
      i + 3 < tokens.length &&
      tokens[i + 1] === "do" &&
      tokens[i + 2] === "you" &&
      tokens[i + 3] === "read"
    ) {
      radioCheck = true;
      i += 4;
      continue;
    }

    // Altitude / Flight Level instructions
    const altParsed = parseAltitudeAt(tokens, i);
    if (altParsed) {
      targetFlightLevel = altParsed.targetFlightLevel;
      if (altParsed.altitudeAction !== undefined) {
        altitudeAction = altParsed.altitudeAction;
      }
      i = altParsed.nextIdx;
      continue;
    }

    // Turn direction & Heading instructions
    const hdgParsed = parseHeadingAt(tokens, i);
    if (hdgParsed) {
      targetHeadingDeg = hdgParsed.targetHeadingDeg;
      if (hdgParsed.turnDirection !== undefined) {
        turnDirection = hdgParsed.turnDirection;
      }
      i = hdgParsed.nextIdx;
      continue;
    }

    // Direct to Fix instructions
    if (tok === "proceed" || tok === "direct" || tok === "dct") {
      let j = i + 1;
      while (
        j < tokens.length &&
        (tokens[j] === "direct" || tokens[j] === "dct" || tokens[j] === "to")
      ) {
        j++;
      }
      if (j < tokens.length && !INSTRUCTION_KEYWORDS.has(tokens[j])) {
        directFix = normalizeFixToken(tokens[j]);
        i = j + 1;
        continue;
      }
      i++;
      continue;
    }

    // Speed instructions
    if (
      tok === "spd" ||
      tok === "speed" ||
      tok === "reduce" ||
      tok === "increase"
    ) {
      let j = i + 1;
      while (
        j < tokens.length &&
        (tokens[j] === "speed" ||
          tokens[j] === "spd" ||
          tokens[j] === "to" ||
          tokens[j] === "at")
      ) {
        j++;
      }
      const num = parseSpokenNumber(tokens, j);
      if (num) {
        targetSpeedKt = num.value;
        i = num.nextIdx;
        if (
          i < tokens.length &&
          (tokens[i] === "knots" || tokens[i] === "kt" || tokens[i] === "kts")
        ) {
          i++;
        }
        continue;
      }
      i++;
      continue;
    }

    i++;
  }

  if (
    identified !== true &&
    radioCheck !== true &&
    targetFlightLevel === undefined &&
    targetHeadingDeg === undefined &&
    directFix === undefined &&
    targetSpeedKt === undefined
  ) {
    return null;
  }

  return {
    callsign,
    ...(identified === true ? { identified: true } : {}),
    ...(radioCheck === true ? { radioCheck: true } : {}),
    ...(targetFlightLevel !== undefined ? { targetFlightLevel } : {}),
    ...(altitudeAction !== undefined ? { altitudeAction } : {}),
    ...(targetHeadingDeg !== undefined ? { targetHeadingDeg } : {}),
    ...(turnDirection !== undefined ? { turnDirection } : {}),
    ...(directFix !== undefined ? { directFix } : {}),
    ...(targetSpeedKt !== undefined ? { targetSpeedKt } : {}),
  };
}
