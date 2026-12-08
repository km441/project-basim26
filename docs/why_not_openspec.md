 For this project right now, continuing the way we're doing it makes more sense than adding OpenSpec.
 ┃
 ┃   Why Continuing As-Is Fits Better Here
 ┃
 ┃   • You already have the useful parts of spec-driven development without the ceremony:
 ┃       • ARCHITECTURE.md & IMPLEMENTATION_PLAN.md hold the thesis baseline.
 ┃       • ADR-001-js-vs-typescript.md captures big architectural decisions.
 ┃       • VIBE_CODING_EXTENSIONS.md tracks every post-baseline addition (VC-01–VC-10) cleanly.
 ┃   • No extra toolchain friction: The repo is currently pure Deno with zero Node/npm tooling. OpenSpec adds CLI setup (openspec/specs/, openspec/changes/,
 ┃   proposal/delta/archive steps) that slows down quick 2-minute iterations like "add radio check" or "request mic permission on load".
 ┃   • You still have structured planning when you want it: For larger upcoming features (e.g., local TTS, STCA conflict alerts, or multi-sector handoffs), you can just
 ┃   use /plan or /grill-me before coding and append a VC-XX entry (or ADR-002) afterward.
 ┃
 ┃   When OpenSpec Would Make Sense
 ┃
 ┃   It becomes worth the overhead if this grows from a solo thesis prototype into a long-lived, larger simulator where you:
 ┃
 ┃   1. Run many large, overlapping epics across weeks/months and want strict proposal → delta spec → tasks → archive governance.
 ┃   2. Collaborate with multiple people or switch frequently across different AI coding tools (Claude Code, Cursor, Codex, Antigravity) that all need one standardized
 ┃   spec workflow.
 ┃
 ┃   Bottom line: Stick with the lightweight docs/ + VC-XX changelog workflow for now, and only reach for OpenSpec if the codebase and feature backlog grow big enough
 ┃   that keeping docs/ in sync starts feeling painful.