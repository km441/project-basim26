import {
  CoordinateParseError,
  parseDmsLat,
  parseDmsLon,
  parseDmsPair,
} from "../../shared/projection/dms.ts";
import {
  NAUTICAL_MILE_METERS,
  StereographicProjection,
} from "../../shared/projection/stereographic.ts";
import {
  type LatLonDeg,
  latLonDeg,
  type LineStyle,
  type MapElement,
  type MapFixElement,
  type MapLayer,
  type NavaidType,
  type ParsedMap,
  type WorldXY,
} from "../../shared/types.ts";

/** Structured error thrown when a radar XML map document cannot be parsed or validated. */
export class MapParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MapParseError";
  }
}

/** Minimal DOM-independent element representation for browser DOMParser and Deno headless tests. */
export interface XmlElementLike {
  readonly tagName: string;
  getAttribute(name: string): string | null;
  readonly children: readonly XmlElementLike[];
}

export interface XmlDocumentAdapter {
  parse(xmlText: string): XmlElementLike;
}

export interface ParsedRadarMapResult {
  readonly map: ParsedMap;
  readonly projection: StereographicProjection;
}

const VALID_LINE_STYLES: ReadonlySet<string> = new Set([
  "solid",
  "dashed",
  "dotted",
]);

const VALID_NAVAID_TYPES: ReadonlySet<string> = new Set([
  "VOR",
  "NDB",
  "DME",
  "TACAN",
  "VORDME",
]);

// ---------------------------------------------------------------------------
// Native Browser DOMParser Adapter
// ---------------------------------------------------------------------------

function wrapDomElement(el: Element): XmlElementLike {
  const children: XmlElementLike[] = [];
  for (let i = 0; i < el.children.length; i++) {
    children.push(wrapDomElement(el.children[i]));
  }
  return {
    tagName: el.tagName,
    getAttribute: (name: string) => el.getAttribute(name),
    children,
  };
}

export class BrowserDomXmlAdapter implements XmlDocumentAdapter {
  parse(xmlText: string): XmlElementLike {
    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlText, "application/xml");
    const parserError = doc.querySelector("parsererror");
    if (parserError) {
      throw new MapParseError(
        `XML parse error: ${
          parserError.textContent?.trim() || "malformed XML"
        }`,
      );
    }
    if (!doc.documentElement) {
      throw new MapParseError("XML document has no root element");
    }
    return wrapDomElement(doc.documentElement);
  }
}

// ---------------------------------------------------------------------------
// Zero-Dependency Pure-TS XML Adapter (for Deno server & headless unit tests)
// ---------------------------------------------------------------------------

interface MutableXmlNode {
  readonly tagName: string;
  readonly attrs: Record<string, string>;
  readonly children: MutableXmlNode[];
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

function toXmlElementLike(node: MutableXmlNode): XmlElementLike {
  const children = node.children.map(toXmlElementLike);
  return {
    tagName: node.tagName,
    getAttribute: (name: string) =>
      Object.prototype.hasOwnProperty.call(node.attrs, name)
        ? node.attrs[name]
        : null,
    children,
  };
}

/**
 * Lightweight strict XML parser used in non-browser runtimes (Deno server/tests)
 * where `window.DOMParser` is unavailable.
 */
export class MinimalXmlAdapter implements XmlDocumentAdapter {
  parse(xmlText: string): XmlElementLike {
    const src = xmlText;
    let pos = 0;
    const len = src.length;

    const skipWhitespace = () => {
      while (pos < len && /\s/.test(src[pos])) {
        pos++;
      }
    };

    const skipCommentsAndPi = () => {
      while (pos < len) {
        skipWhitespace();
        if (src.startsWith("<?", pos)) {
          const end = src.indexOf("?>", pos + 2);
          if (end === -1) {
            throw new MapParseError("Unterminated XML processing instruction");
          }
          pos = end + 2;
        } else if (src.startsWith("<!--", pos)) {
          const end = src.indexOf("-->", pos + 4);
          if (end === -1) {
            throw new MapParseError("Unterminated XML comment");
          }
          pos = end + 3;
        } else {
          break;
        }
      }
    };

    const readName = (): string => {
      const start = pos;
      while (pos < len && /[A-Za-z0-9_.:-]/.test(src[pos])) {
        pos++;
      }
      if (pos === start) {
        throw new MapParseError(`Expected XML identifier at offset ${pos}`);
      }
      return src.slice(start, pos);
    };

    const readAttrValue = (): string => {
      const quote = src[pos];
      if (quote !== '"' && quote !== "'") {
        throw new MapParseError(
          `Expected quoted attribute value at offset ${pos}`,
        );
      }
      pos++;
      const start = pos;
      while (pos < len && src[pos] !== quote) {
        pos++;
      }
      if (pos >= len) {
        throw new MapParseError("Unterminated XML attribute value");
      }
      const value = src.slice(start, pos);
      pos++;
      return decodeXmlEntities(value);
    };

    const parseElement = (): MutableXmlNode => {
      if (src[pos] !== "<") {
        throw new MapParseError(`Expected '<' at offset ${pos}`);
      }
      pos++;
      const tagName = readName();
      const attrs: Record<string, string> = {};

      while (pos < len) {
        skipWhitespace();
        if (src.startsWith("/>", pos)) {
          pos += 2;
          return { tagName, attrs, children: [] };
        }
        if (src[pos] === ">") {
          pos++;
          break;
        }
        const attrName = readName();
        skipWhitespace();
        if (src[pos] !== "=") {
          throw new MapParseError(
            `Expected '=' after attribute "${attrName}" in <${tagName}>`,
          );
        }
        pos++;
        skipWhitespace();
        attrs[attrName] = readAttrValue();
      }

      const children: MutableXmlNode[] = [];
      while (pos < len) {
        skipCommentsAndPi();
        if (pos >= len) {
          throw new MapParseError(`Unclosed XML element <${tagName}>`);
        }
        if (src.startsWith("</", pos)) {
          pos += 2;
          const closeName = readName();
          skipWhitespace();
          if (src[pos] !== ">") {
            throw new MapParseError(
              `Expected '>' closing </${closeName}> at offset ${pos}`,
            );
          }
          pos++;
          if (closeName !== tagName) {
            throw new MapParseError(
              `Mismatched closing tag </${closeName}> for <${tagName}>`,
            );
          }
          return { tagName, attrs, children };
        }
        if (src[pos] === "<") {
          children.push(parseElement());
        } else {
          // Skip inner text content until next tag
          const nextTag = src.indexOf("<", pos);
          if (nextTag === -1) {
            throw new MapParseError(`Unclosed XML element <${tagName}>`);
          }
          pos = nextTag;
        }
      }

      throw new MapParseError(`Unclosed XML element <${tagName}>`);
    };

    skipCommentsAndPi();
    if (pos >= len || src[pos] !== "<") {
      throw new MapParseError("Empty or malformed XML document");
    }
    const root = parseElement();
    skipCommentsAndPi();
    if (pos < len) {
      throw new MapParseError(
        `Unexpected trailing content after </${root.tagName}>`,
      );
    }
    return toXmlElementLike(root);
  }
}

export function getDefaultXmlAdapter(): XmlDocumentAdapter {
  return typeof DOMParser !== "undefined"
    ? new BrowserDomXmlAdapter()
    : new MinimalXmlAdapter();
}

// ---------------------------------------------------------------------------
// 4-Step Radar XML Map Parsing Pipeline (Thesis Ch. 6.5)
// ---------------------------------------------------------------------------

function requireAttr(el: XmlElementLike, name: string): string {
  const value = el.getAttribute(name)?.trim();
  if (!value) {
    throw new MapParseError(
      `Missing required attribute "${name}" on <${el.tagName}>`,
    );
  }
  return value;
}

function optionalAttr(el: XmlElementLike, name: string): string | undefined {
  const value = el.getAttribute(name)?.trim();
  return value && value.length > 0 ? value : undefined;
}

function parseBooleanAttr(
  el: XmlElementLike,
  name: string,
  defaultValue: boolean,
): boolean {
  const raw = el.getAttribute(name)?.trim().toLowerCase();
  if (raw === undefined || raw === "") return defaultValue;
  if (raw === "true") return true;
  if (raw === "false") return false;
  throw new MapParseError(
    `Invalid boolean "${raw}" for attribute "${name}" on <${el.tagName}>`,
  );
}

function parsePositiveNumberAttr(el: XmlElementLike, name: string): number {
  const raw = requireAttr(el, name);
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new MapParseError(
      `Expected positive number for "${name}" on <${el.tagName}>, got "${raw}"`,
    );
  }
  return value;
}

function parseFiniteNumberAttr(el: XmlElementLike, name: string): number {
  const raw = requireAttr(el, name);
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    throw new MapParseError(
      `Expected finite number for "${name}" on <${el.tagName}>, got "${raw}"`,
    );
  }
  return value;
}

function parseLineStyleAttr(el: XmlElementLike): LineStyle {
  const raw = optionalAttr(el, "lineStyle") ?? "solid";
  if (!VALID_LINE_STYLES.has(raw)) {
    throw new MapParseError(
      `Invalid lineStyle "${raw}" on <${el.tagName}>`,
    );
  }
  return raw as LineStyle;
}

function parseAxisCoord(
  raw: string,
  axis: "lat" | "lon",
  context: string,
): number {
  // Accept signed decimal degrees or sexagesimal DMS strings
  const asNum = Number(raw);
  if (raw.length > 0 && Number.isFinite(asNum)) {
    const limit = axis === "lat" ? 90 : 180;
    if (asNum < -limit || asNum > limit) {
      throw new MapParseError(`${context}: ${axis} out of range: ${raw}`);
    }
    return asNum;
  }
  try {
    return axis === "lat" ? parseDmsLat(raw) : parseDmsLon(raw);
  } catch (err) {
    if (err instanceof CoordinateParseError) {
      throw new MapParseError(`${context}: ${err.message}`);
    }
    throw err;
  }
}

function parseGeoPairAttr(
  el: XmlElementLike,
  attrName: string,
): LatLonDeg {
  const raw = requireAttr(el, attrName);
  try {
    return parseDmsPair(raw);
  } catch (err) {
    if (err instanceof CoordinateParseError) {
      throw new MapParseError(
        `Invalid coordinate in <${el.tagName} ${attrName}="${raw}">: ${err.message}`,
      );
    }
    throw err;
  }
}

function parsePointChildren(
  parent: XmlElementLike,
  projection: StereographicProjection,
  minPoints: number,
): readonly WorldXY[] {
  const points: WorldXY[] = [];
  for (const child of parent.children) {
    if (child.tagName !== "point") {
      throw new MapParseError(
        `Unexpected child <${child.tagName}> inside <${parent.tagName}>; expected <point>`,
      );
    }
    const geo = parseGeoPairAttr(child, "pos");
    points.push(projection.project(geo));
  }
  if (points.length < minPoints) {
    throw new MapParseError(
      `<${parent.tagName} id="${
        optionalAttr(parent, "id") ?? ""
      }"> requires at least ${minPoints} <point> elements, found ${points.length}`,
    );
  }
  return points;
}

function parseMapElement(
  el: XmlElementLike,
  projection: StereographicProjection,
): MapElement {
  const id = requireAttr(el, "id");
  const color = optionalAttr(el, "color");

  switch (el.tagName) {
    case "polygon": {
      const closed = parseBooleanAttr(el, "closed", true);
      const points = parsePointChildren(el, projection, closed ? 3 : 2);
      return {
        kind: "polygon",
        id,
        label: optionalAttr(el, "label"),
        color,
        lineStyle: parseLineStyleAttr(el),
        closed,
        points,
      };
    }

    case "line": {
      const points = parsePointChildren(el, projection, 2);
      return {
        kind: "line",
        id,
        label: optionalAttr(el, "label"),
        color,
        lineStyle: parseLineStyleAttr(el),
        points,
      };
    }

    case "fix": {
      const geo = parseGeoPairAttr(el, "pos");
      return {
        kind: "fix",
        id,
        name: optionalAttr(el, "name") ?? id,
        geo,
        pos: projection.project(geo),
        color,
      };
    }

    case "airport": {
      const geo = parseGeoPairAttr(el, "pos");
      return {
        kind: "airport",
        id,
        name: optionalAttr(el, "name") ?? id,
        geo,
        pos: projection.project(geo),
        color,
      };
    }

    case "runway": {
      const startGeo = parseGeoPairAttr(el, "startPos");
      const endGeo = parseGeoPairAttr(el, "endPos");
      return {
        kind: "runway",
        id,
        label: optionalAttr(el, "label") ?? id,
        start: projection.project(startGeo),
        end: projection.project(endGeo),
        color,
      };
    }

    case "navaid": {
      const geo = parseGeoPairAttr(el, "pos");
      const rawType = requireAttr(el, "type").toUpperCase();
      if (!VALID_NAVAID_TYPES.has(rawType)) {
        throw new MapParseError(
          `Invalid navaid type "${rawType}" on <navaid id="${id}">`,
        );
      }
      return {
        kind: "navaid",
        id,
        navaidType: rawType as NavaidType,
        name: optionalAttr(el, "name") ?? id,
        geo,
        pos: projection.project(geo),
        color,
      };
    }

    case "circle": {
      const centerGeo = parseGeoPairAttr(el, "centerPos");
      const radiusNm = parsePositiveNumberAttr(el, "radiusNm");
      return {
        kind: "circle",
        id,
        label: optionalAttr(el, "label"),
        center: projection.project(centerGeo),
        radiusMeters: radiusNm * NAUTICAL_MILE_METERS,
        color,
        lineStyle: parseLineStyleAttr(el),
      };
    }

    case "arc": {
      const centerGeo = parseGeoPairAttr(el, "centerPos");
      const radiusNm = parsePositiveNumberAttr(el, "radiusNm");
      const startDeg = parseFiniteNumberAttr(el, "startDeg");
      const endDeg = parseFiniteNumberAttr(el, "endDeg");
      return {
        kind: "arc",
        id,
        label: optionalAttr(el, "label"),
        center: projection.project(centerGeo),
        radiusMeters: radiusNm * NAUTICAL_MILE_METERS,
        startDeg,
        endDeg,
        color,
        lineStyle: parseLineStyleAttr(el),
      };
    }

    default:
      throw new MapParseError(
        `Unknown map element <${el.tagName}> inside <layer>`,
      );
  }
}

/**
 * Parse a NEWSIM-inspired `<radarMap>` XML string into a projected immutable `ParsedMap`
 * and its configured `StereographicProjection`.
 */
export function parseRadarMapXml(
  xmlText: string,
  adapter: XmlDocumentAdapter = getDefaultXmlAdapter(),
): ParsedRadarMapResult {
  // Step 1: Parse XML document
  const root = adapter.parse(xmlText);
  if (root.tagName !== "radarMap") {
    throw new MapParseError(
      `Expected root element <radarMap>, got <${root.tagName}>`,
    );
  }

  const mapId = requireAttr(root, "id");
  const mapName = optionalAttr(root, "name") ?? mapId;

  // Step 2: Read <projection> and instantiate StereographicProjection
  const projEl = root.children.find((c) => c.tagName === "projection");
  if (!projEl) {
    throw new MapParseError("Missing <projection> element in <radarMap>");
  }

  const centerLat = parseAxisCoord(
    requireAttr(projEl, "centerLat"),
    "lat",
    "<projection centerLat>",
  );
  const centerLon = parseAxisCoord(
    requireAttr(projEl, "centerLon"),
    "lon",
    "<projection centerLon>",
  );
  const initialSpanMeters = parsePositiveNumberAttr(
    projEl,
    "initialSpanMeters",
  );

  const projection = new StereographicProjection({
    centerLatDeg: centerLat,
    centerLonDeg: centerLon,
  });

  // Step 3 & 4: Parse <layers>, project all coordinates once, build indexed ParsedMap
  const layersEl = root.children.find((c) => c.tagName === "layers");
  if (!layersEl) {
    throw new MapParseError("Missing <layers> element in <radarMap>");
  }

  const layers: MapLayer[] = [];
  const layersById: Record<string, MapLayer> = {};
  const fixesById: Record<string, MapFixElement> = {};

  for (const layerEl of layersEl.children) {
    if (layerEl.tagName !== "layer") {
      throw new MapParseError(
        `Unexpected element <${layerEl.tagName}> inside <layers>; expected <layer>`,
      );
    }
    const layerId = requireAttr(layerEl, "id");
    if (layersById[layerId]) {
      throw new MapParseError(`Duplicate layer id "${layerId}"`);
    }
    const layerName = optionalAttr(layerEl, "name") ?? layerId;
    const defaultVisible = parseBooleanAttr(layerEl, "defaultVisible", true);

    const elements: MapElement[] = [];
    for (const child of layerEl.children) {
      const element = parseMapElement(child, projection);
      elements.push(element);
      if (element.kind === "fix") {
        fixesById[element.id.toUpperCase()] = element;
      }
    }

    const layer: MapLayer = {
      id: layerId,
      name: layerName,
      defaultVisible,
      elements,
    };
    layers.push(layer);
    layersById[layerId] = layer;
  }

  const map: ParsedMap = {
    id: mapId,
    name: mapName,
    projection: {
      center: latLonDeg(centerLat, centerLon),
      initialSpanMeters,
    },
    layers,
    layersById,
    fixesById,
  };

  return { map, projection };
}
