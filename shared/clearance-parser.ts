import type {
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
  "maintain",
  "maintaining",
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
  let suffix = "";
  while (idx < tokens.length) {
    const tok = tokens[idx];
    if (tok in DIGIT_WORDS) {
      suffix += DIGIT_WORDS[tok];
    } else if (tok in TEENS_AND_TENS) {
      suffix += String(TEENS_AND_TENS[tok]);
    } else if (tok in NATO_PHONETIC) {
      suffix += NATO_PHONETIC[tok];
    } else if (/^[a-z0-9]+$/i.test(tok)) {
      suffix += tok.toUpperCase();
    }
    idx++;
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

/**
 * Parse spoken English/ICAO ATC phraseology or compact text commands into a structured
 * `ClearanceCommand` (Thesis Ch. 7.4; Req. 32).
 *
 * Examples:
 * - `"Air France three two four climb flight level two eight zero"` -> `{ callsign: "AFR324", targetFlightLevel: 280 }`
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

    // Compact FL token: "fl280", "fl090"
    const compactFl = /^fl(\d{1,3})$/i.exec(tok);
    if (compactFl) {
      targetFlightLevel = Number(compactFl[1]);
      i++;
      continue;
    }

    // Altitude / Flight Level instructions
    if (
      tok === "climb" ||
      tok === "climbing" ||
      tok === "descend" ||
      tok === "descending" ||
      tok === "maintain" ||
      tok === "maintaining" ||
      tok === "flight" ||
      tok === "fl" ||
      tok === "level" ||
      tok === "altitude"
    ) {
      let j = i + 1;
      // Skip optional filler words: "to", "and", "maintain", "flight", "level", "fl", "altitude"
      while (
        j < tokens.length &&
        (tokens[j] === "to" ||
          tokens[j] === "and" ||
          tokens[j] === "maintain" ||
          tokens[j] === "flight" ||
          tokens[j] === "level" ||
          tokens[j] === "fl" ||
          tokens[j] === "altitude")
      ) {
        j++;
      }

      if (j < tokens.length) {
        const inlineFl = /^fl(\d{1,3})$/i.exec(tokens[j]);
        if (inlineFl) {
          targetFlightLevel = Number(inlineFl[1]);
          i = j + 1;
          continue;
        }
        const num = parseSpokenNumber(tokens, j);
        if (num) {
          // If spoken in feet (>= 1000, e.g. 5000 ft), convert to FL
          targetFlightLevel = num.value >= 1000
            ? Math.round(num.value / 100)
            : num.value;
          i = num.nextIdx;
          if (
            i < tokens.length && (tokens[i] === "feet" || tokens[i] === "ft")
          ) {
            i++;
          }
          continue;
        }
      }
      i++;
      continue;
    }

    // Turn direction & Heading instructions
    if (
      tok === "turn" ||
      tok === "turning" ||
      tok === "left" ||
      tok === "right" ||
      tok === "fly" ||
      tok === "hdg" ||
      tok === "heading"
    ) {
      let j = i;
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
      if (num) {
        targetHeadingDeg = num.value;
        i = num.nextIdx;
        if (i < tokens.length && tokens[i] === "degrees") {
          i++;
        }
        continue;
      }
      i++;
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
    ...(targetHeadingDeg !== undefined ? { targetHeadingDeg } : {}),
    ...(turnDirection !== undefined ? { turnDirection } : {}),
    ...(directFix !== undefined ? { directFix } : {}),
    ...(targetSpeedKt !== undefined ? { targetSpeedKt } : {}),
  };
}
