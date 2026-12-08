# ADR-001: Modern Vanilla JavaScript (+ JSDoc) vs. TypeScript in a Deno 2.x Web Radar Project

- **Status**: Accepted — **Option B (Erasable TypeScript End-to-End)**
- **Date**: 2026-12-07
- **Context**: Modernization of the 2015 Master's Thesis (*Entwurf und prototypische Implementierung einer webbasierten Radaranzeige für Flugverkehrskontrollsimulationen*, Chapter 8.1–8.5)
- **Runtime Baseline**: Deno `2.9.8` (V8 `15.0`, TypeScript `6.0.3`), Evergreen Modern Browsers (Chrome, Firefox, Safari, Edge)
- **Browser Delivery**: Native `deno bundle --platform=browser --sourcemap` (zero external bundler dependencies)

---

## 1. Historical Context from the 2015 Thesis (Chapter 8)

In Chapter 8 (*Objekt-Systeme, Typisierung und Gültigkeitsbereiche*), the thesis author confronted three concrete weaknesses of **ECMAScript 5.1 (2015)**:

1. **No native class/inheritance syntax** (Ch. 8.2): Required hand-rolled constructor functions, `prototype` chains, and custom `_extends(_sub, _super)` helpers prone to subtle ordering bugs.
2. **Function-only scoping via `var`** (Ch. 8.3): Forced Immediately-Invoked Function Expressions (IIFEs) to avoid accidental global leakage.
3. **Dynamic typing without language-level contracts** (Ch. 8.4–8.5): Made multi-component codebases hard to refactor and prone to runtime type bugs.

In 2015, the author explicitly evaluated **TypeScript** (Ch. 8.4, 8.5.2) alongside transpiled languages (GWT, CoffeeScript, Emscripten) and **rejected build-time transpilation** in favor of **Vanilla ES5 + JSDoc annotations**, citing:
- The **"semantische Lücke" (semantic gap)** between authored source code and browser-executed code when debugging production errors.
- **Tooling & build overhead** (requiring a compiler pipeline like Traceur or `tsc` before running in the browser).
- The fact that ES6 (`class`, `extends`, `let`) was still emerging and unshipped in browsers.

---

## 2. What Changed Between 2015 and Today (2026)

Every single premise of the 2015 trade-off has shifted dramatically:

| 2015 Pain Point | Modern Vanilla JS (ES2024+) Today | TypeScript 6.x + Deno 2.x Today |
| :--- | :--- | :--- |
| **OOP & Encapsulation** | Solved natively: `class`, `extends`, `super`, `#private` fields/methods, ES Modules (`import`/`export`). | Identical runtime syntax + `interface`, `abstract`, `readonly`, `implements`, discriminated unions. |
| **Scoping** | Solved natively: `const` and `let` block scoping, strict mode by default in ES Modules. | Identical, plus exhaustiveness and definite-assignment checking at edit/check time. |
| **Runtime Execution in Deno** | Runs directly in Deno with zero build step. | **Also runs directly in Deno with zero build step** (`deno run`, `deno test`, `deno check`). |
| **Browser Execution** | Runs directly in browsers via native `<script type="module">` with zero build step. | Requires a single fast type-stripping/bundling step (`deno bundle` or on-the-fly transpile in the Deno dev server) — browsers still do not execute TypeScript annotations directly. |
| **"Semantische Lücke"** | Zero gap — authored code *is* executed code. | Effectively **eliminated** when using type-stripping only (no syntax transforms like `enum`/namespaces): emitted JS is line-for-line identical to TS minus type annotations, backed by 1:1 source maps. |
| **Static Type Checking** | Available via **JSDoc + `// @ts-check`** checked by `deno check` / IDE (powered by TypeScript's own checker under the hood!). | Native, concise, first-class syntax checked identically by `deno check` and IDEs without verbose comment syntax. |

---

## 3. Options Considered

### Option A: Pure Modern Vanilla JavaScript (ES2024+) + JSDoc (`// @ts-check`)
Write client, server, and shared modules in modern ES2024+ `.js` files (`const`/`let`, `class`, `#private`, native ES Modules) with structured JSDoc `@typedef` / `@param` / `@returns` comments checked via `deno check`.

**Pros:**
- **True zero-build workflow** for both Deno and the browser: static `.js` files served straight from disk execute natively in `<script type="module">` with zero transpilation or bundling.
- **Zero semantic gap**: Browser DevTools shows the exact authored source file without even needing source maps.
- **Direct philosophical continuity** with Chapter 8.4 of the thesis ("use modern JS standards directly, annotate types with JSDoc").
- Still gets strong IDE autocomplete and CI type verification if paired with `// @ts-check` and `deno check`.

**Cons:**
- **Verbose & brittle for complex domain types**: Our architecture includes a bidirectional **WebSocket JSON protocol** (~15 message types as a discriminated union), **XML map AST nodes** (8+ geometry primitives), a **Supervisor finite state machine**, and **aircraft kinematics**. Expressing discriminated unions, generics, and `readonly` invariants in JSDoc comments is significantly noisier and easier to let drift than native TypeScript.
- **Weaker refactoring safety**: Renaming a field on `AircraftTelemetry` or adding a new WebSocket message variant in JSDoc is less ergonomic and easier to bypass accidentally (e.g., forgetting a `@type` cast) than strict TypeScript.
- **Runtime vs. static drift in `shared/`**: Code shared between the Deno ATC backend and the browser client benefits most from ironclad compile-time contracts.

---

### Option B: TypeScript End-to-End (Deno Server + Shared + Browser Client)
Write the entire project in strict, **erasable-syntax TypeScript** (avoiding non-standard runtime transforms like `enum` or parameter properties so TS = ES2024+ JS + erasable types). Deno executes server and test code directly; the Deno HTTP server serves client bundles via `deno bundle` (or on-the-fly transpilation in dev with inline source maps).

**Pros:**
- **First-class citizen in Deno 2.9.8**: `deno run`, `deno test`, `deno check`, `deno lint`, and `deno fmt` support `.ts` natively out of the box with zero `package.json`, `tsconfig` boilerplate, or external compiler setup.
- **Ironclad Client ↔ Server Contract**: Shared WebSocket message envelopes (`ClientMessage` / `ServerMessage` discriminated unions), projection types (`GeoPoint`, `CartesianPoint`, `ScreenPoint`), XML map model types, and Supervisor FSM states are verified statically across both server and client in a single `deno check` pass.
- **Eliminates the 2015 "Semantische Lücke"**: Using erasable TypeScript syntax (`type`, `interface`, `as const` objects instead of `enum`), type stripping produces virtually identical ES2024 JavaScript with exact line-for-line debugging and source maps.
- **Superior AI-agent & human maintainability**: Strict types catch coordinate-system mix-ups (e.g., passing degrees where radians are expected, or world meters where canvas pixels are expected via branded types), protocol mismatches, and unhandled FSM/message cases immediately during `deno check` / `deno test`.
- **Matches the thesis's own forward-looking conclusion (Ch. 8.5.2)**: Even in 2015, the author praised TypeScript's readable output and alignment with modern ECMAScript; the only blockers were immature tooling and build friction—both solved by Deno 2.x.

**Cons:**
- **Requires a lightweight browser delivery step**: Because browsers do not natively execute `.ts` files, the Deno server must either transpile `.ts` → `.js` on the fly during development or run `deno bundle` to emit client JS. (In Deno 2.x this is ~15 lines of server code or one `deno task` command, not a webpack/Vite maze.)
- Slightly departs from "strictly Vanilla JS in the browser."

---

### Option C: Hybrid — TypeScript for Deno Backend/Shared/Tests, Vanilla JS + JSDoc for Client
Write `server/` and `tests/` in TypeScript, and `client/` in Vanilla JS importing JSDoc types from `shared/`.

**Pros:**
- Zero build step for browser files while keeping TypeScript on the server.

**Cons:**
- **Two mental models and two type syntaxes** in a small, cohesive repo.
- Shared modules (`shared/projection`, `shared/protocol`, `shared/clearance-parser`) would still have to be `.js` (with JSDoc) if imported directly by the browser without transpilation—forfeiting TypeScript precisely where it adds the highest value (shared math & wire protocol).

---

## 4. Deep-Dive: Why TypeScript Is Arguably the Better Choice Today

Even though modern Vanilla JS (`const`/`let`, ES Modules, `class`, `#private`, `fetch`, `WebSocket`) completely eliminates the 2015 ES5 ergonomic complaints (Ch. 8.2–8.3), **TypeScript solves a different, higher-order class of bugs** that are uniquely acute in an ATC Radar Simulator:

1. **Coordinate-Space Safety**: This codebase continuously transforms between four distinct 2D spaces:
   - Geographic Degrees (`LatLonDeg`)
   - Geographic Radians (`LatLonRad`)
   - Stereographic World Plane (`WorldXY` in meters)
   - Canvas Screen / HiDPI Pixels (`CanvasIJ` in CSS px vs. backing-store px)
   With TypeScript (optionally with branded types), accidentally passing a `WorldXY` into a `CanvasIJ` drawing function becomes a compile-time error instead of a silently misplaced radar target.
2. **Exhaustive Protocol & FSM Handling**: Both the Supervisor lifecycle (`Disconnected | Connected | Loading | Ready | Running | Paused | Terminated`) and the WebSocket JSON protocol (`sim:state`, `sim:tick`, `radar:tracks`, `voice:clearance`, `voice:readback`, etc.) are textbook discriminated unions. TypeScript guarantees every handler covers every message and state transition.
3. **Zero Extra Toolchain with Deno**: In 2015, choosing TypeScript meant adopting Node, npm, `tsc`, watch scripts, and bundler configs. With **Deno `2.9.8`**, TypeScript is built into the exact single binary we are already using for the server and `deno test`.
4. **Future-Proofing ("Type Annotations as Comments" Trajectory)**: Writing erasable-only TypeScript aligns directly with TC39's *Types as Comments* proposal and Deno's native type-stripping, keeping code 100% standard ES2024+ JavaScript at runtime.

---

## 5. Decision

- **Accepted Choice**: **Option B — Erasable TypeScript end-to-end**, executed natively by Deno `2.9.8` for the server, shared modules, and tests, and compiled to a single browser bundle with source maps via **native `deno bundle --platform=browser --sourcemap`** (auto-built on server start and `--watch` in development, zero external bundler dependencies).
- **Conventions Enforced**:
  1. **Erasable TypeScript syntax only** (`interface`, `type`, `as const` objects — no `enum`, no `namespace`, no parameter properties, no legacy decorators) so the emitted JS remains line-for-line standard ES2024+.
  2. Strict typing across coordinate spaces (`LatLonDeg`, `WorldXY`, `CanvasIJ`), WebSocket protocol discriminated unions, Supervisor FSM states, and XML map primitives.
  3. `deno check`, `deno lint`, `deno fmt --check`, and `deno test` as mandatory verification gates for every phase.
