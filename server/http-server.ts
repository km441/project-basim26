import { extname, join } from "@std/path";
import {
  DEFAULT_PTT_RELEASE_DELAY_MS,
  type ServerDefaults,
} from "../shared/types.ts";

export const DEFAULT_SERVER_CONFIG: ServerDefaults = {
  defaultExerciseId: "SEAM09_LANGEN_BASIC",
  defaultVoiceModel: "en-US",
  messageLineTimeoutMs: 6000,
  radarTickIntervalMs: 1000,
  pttReleaseDelayMs: DEFAULT_PTT_RELEASE_DELAY_MS,
};

export interface HttpServerOptions {
  readonly rootDir?: string;
  readonly defaults?: ServerDefaults;
  readonly onWebSocket?: (req: Request) => Response;
  readonly getExercises?: () => unknown;
  readonly getHealth?: () => Record<string, unknown>;
}

const SAFE_ID_RE = /^[A-Za-z0-9_-]+$/;
const SAFE_FILENAME_RE = /^[A-Za-z0-9_.-]+$/;

function contentTypeFor(filePath: string): string {
  switch (extname(filePath).toLowerCase()) {
    case ".html":
      return "text/html; charset=utf-8";
    case ".css":
      return "text/css; charset=utf-8";
    case ".js":
      return "text/javascript; charset=utf-8";
    case ".map":
    case ".json":
      return "application/json; charset=utf-8";
    case ".xml":
      return "application/xml; charset=utf-8";
    case ".svg":
      return "image/svg+xml";
    default:
      return "application/octet-stream";
  }
}

async function serveFile(
  filePath: string,
  overrideContentType?: string,
): Promise<Response> {
  try {
    const bytes = await Deno.readFile(filePath);
    return new Response(bytes, {
      status: 200,
      headers: {
        "content-type": overrideContentType ?? contentTypeFor(filePath),
        "cache-control": "no-cache",
      },
    });
  } catch (err) {
    if (err instanceof Deno.errors.NotFound) {
      return new Response("Not Found", { status: 404 });
    }
    throw err;
  }
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

/**
 * Create the HTTP request handler serving static client assets, bundled JS + source map,
 * XML radar maps, configuration defaults, and (Phase 3+) exercises & WebSocket upgrade.
 */
export function createHttpHandler(
  options: HttpServerOptions = {},
): (req: Request) => Promise<Response> | Response {
  const rootDir = options.rootDir ?? Deno.cwd();
  const defaults = options.defaults ?? DEFAULT_SERVER_CONFIG;

  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    const { pathname } = url;

    if (pathname === "/ws" && options.onWebSocket) {
      return options.onWebSocket(req);
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      return new Response("Method Not Allowed", { status: 405 });
    }

    if (pathname === "/" || pathname === "/index.html") {
      return await serveFile(join(rootDir, "client", "index.html"));
    }

    if (pathname.startsWith("/styles/")) {
      const file = pathname.slice("/styles/".length);
      if (!SAFE_FILENAME_RE.test(file) || file.includes("..")) {
        return new Response("Bad Request", { status: 400 });
      }
      return await serveFile(join(rootDir, "client", "styles", file));
    }

    if (pathname.startsWith("/dist/")) {
      const file = pathname.slice("/dist/".length);
      if (!SAFE_FILENAME_RE.test(file) || file.includes("..")) {
        return new Response("Bad Request", { status: 400 });
      }
      return await serveFile(join(rootDir, "dist", file));
    }

    if (pathname === "/api/config") {
      return jsonResponse(defaults);
    }

    if (pathname === "/api/health") {
      return jsonResponse({
        ok: true,
        ...(options.getHealth ? options.getHealth() : {}),
      });
    }

    if (pathname === "/api/exercises" && options.getExercises) {
      return jsonResponse(options.getExercises());
    }

    if (pathname.startsWith("/api/maps/")) {
      const mapId = pathname.slice("/api/maps/".length);
      if (!SAFE_ID_RE.test(mapId)) {
        return jsonResponse({ error: "Invalid map id" }, 400);
      }
      return await serveFile(
        join(rootDir, "maps", `${mapId}.xml`),
        "application/xml; charset=utf-8",
      );
    }

    return new Response("Not Found", { status: 404 });
  };
}
