# Next Session Handoff — Socrates (M1 Playable Alpha Complete → M2 / Live Testing)

**Date:** 2026-12-17 · **Status:** **MILESTONE 1 (PLAYABLE ALPHA — SLICES 1–4) COMPLETE & VERIFIED END-TO-END.**

---

## What Is Built & Ready to Run Right Now

All 5 M1 packages (`@socrates/contracts`, `@socrates/core`, `@socrates/providers`, `@socrates/pedagogy`, `@socrates/visualizers-sdk`, `@socrates/desktop`) are implemented, typechecked, built, security-audited, and verified with **9 Vitest test suites (59/59 tests)**, live `sqlite3` schema trigger verification, and a live headless Electron 45 end-to-end vertical smoke test:

1. **Core Engine Daemon & SQLite Kernel (`packages/core`):**
   - `0001_init.sql` migration runner (WAL, `foreign_keys=ON`, `busy_timeout=5000`, SHA-256 checksum drift checks) + FIFO sync-only `SingleWriterQueue` rejecting `async` callbacks (Carbon #8).
   - Boot crash-lease reset (`pending_sync_queue`, `course_build_jobs`, orphan `courses/.staging-*`), kernel-enforced `ProcessLock` (`SIGKILL` instant recovery), `<80`-byte `0600` UDS / Named Pipe NDJSON server, RAM-only `SecretsStore`, stdin pipe-EOF shutdown (Carbon #9, #10).
   - Multi-Span Normalized Excerpt Verifier (`NFKC` + linebreak de-hyphenation + token n-gram containment + hard ellipsis rejection, Carbon #7).
   - Two-Layer Course Package Loader & Exporter (`courses/.staging-<job_id>/`, hard privacy boundary guard, immutable `lesson_uuid` frontmatter enforcement, v1→v2 mastery-preserving upgrade + deprecation auto-suspend + margin re-anchoring, Carbon #9, #11).
   - Pure `ts-fsrs` scheduler + read-time `exam_targets` horizon scorer + Sleep-Gated Mastery + Knowledge-Collapse Protection + stale mastery overwrite guard.
   - Dedicated `worker_thread` `VACUUM INTO` cloud backup → local `.tmp-backup.sqlite` → async copy + atomic rename + 14-snapshot rolling prune + `notes/*.md` mirror (Carbon #8).
   - Staged Anki JSON, MIR JSONL, and text/PDF source importers (Carbon #1, #2).
   - Opt-In Local MCP Server (`127.0.0.1`, disabled by default, routing `graph.search`, `graph.get_concept`, `graph.upsert_mastery`, `review.get_due`, `course.list` through `SingleWriterQueue`).
   - Two real MIT-licensed, source-grounded Starter Course Packs under `packages/core/starter-packs/`:
     - **`mir-cardiology/`** (3 lessons, 6 verified MIR clinical vignettes, `MIR 2027` exam target, interactive **`cardiac-chambers.svg`** Layered SVG w/ toggleable labels).
     - **`stanford-cs336/`** (3 lessons, 6 verified conceptual/quantitative questions, interactive **`kv-cache-flow.json`** Step Diagram).
2. **Modular AI Provider Router & Lazy STT (`packages/providers`):**
   - 7 swappable role slots (`DEFAULT_ROLE_SLOTS`, 🟢/🟠/🔴 burn tiers, `?` tooltips, editable system prompts w/ reset to default).
   - Synchronous atomic micro-USD `SpendBudgetGate` preventing TOCTOU overshoots + idempotent 15s `live_voice` heartbeat settlement (Carbon #12).
   - Adapters for OpenCode Go, OpenRouter (`:online`), Gemini (`google_search`), Anthropic, and local Ollama/llama.cpp/vLLM.
   - 4-tier automatic fallback (`primary_cloud` w/ 2× Zod schema-repair → `secondary_cheap_api` → `opt_in_local_llm` → `zero_ai_offline`), CAPTCHA-safe grounded search, and lazy `SttManager` (`parakeet-tdt-0.6b-v3` default / `whisper.cpp` / `cloud_stt` w/ progress, SHA-256 check, and `AbortController` cancel).
3. **Deterministic Pedagogical State Machines (`packages/pedagogy`):**
   - Alvar Predict-Teach-Check (Kahn's DAG pruning + cycle detection, high-confidence `>= 75%` misconception repair, honest `"I don't know"`), Blind Solver-Verifier MCQ gate, Jane Street Strict Socratic Exam (debounced Carbon #12 `socratic_synthetic_again`, 2-miss explanation unlock, Devil's Advocate), all 4 *Learning How to Learn* heuristics (Sleep-Gated Mastery, Einstellung Escape / Park-and-Return, Cover-Up Recall & Setup-Only grader, Knowledge-Collapse Protection), Endless Review interleaving, and Riddled fuzzy re-anchoring + `ThinkWithYouGuard`.
4. **Sandboxed Visualizers SDK (`packages/visualizers-sdk`):**
   - Carbon #3 per-mount 128-bit cryptographic nonce CSP (`default-src 'none'; script-src 'nonce-<rand>' 'wasm-unsafe-eval'; ...; connect-src 'none';`) with `sandbox="allow-scripts"` only, zero-copy `MessageChannel` `ArrayBuffer` loading, and built-in `layered-svg` (label stripping, explode, part click/hover) & `step-diagram` plugins.
5. **Thin Electron Shell & Responsive Apple-Simple UI (`apps/desktop`):**
   - `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `app.requestSingleInstanceLock()`, GPU `child-process-gone` recovery, `safeStorage` `basic_text` hard-rejection + Argon2id/AES-256-GCM passphrase vault fallback (`private/secrets.vault.enc`, `0o600`), Main-terminated UDS + `MessageChannelMain` zero-copy bridge (Carbon #4, #7, #10).
   - Zero-key Onboarding Wizard, Multi-tab Main Dashboard (`Continue Learning` & `Review / Strengthen`), Responsive `claude.dev` Lesson Workspace (`<1400px` single-column w/ slide-out `TREE` & Margins; `>=1400px` 3-column w/ embedded Nonce-CSP `VisualizerFrame` + Strip Labels + Riddled highlight-to-ask + `Orphaned Notes` drawer), Endless FSRS Review / Strengthen w/ Cover-Up Recall, Alvar & Strict Socratic tabs, standalone Riddled Blank-Page Notes, Importer / Cloud Backup modal, and Student-Simple `Settings → AI` w/ burn legend, Lazy STT, and collapsed `Advanced` drawer.

---

## Ready for Adri (Quick Commands)

```bash
cd ~/socrates
npm test                 # Schema triggers + 9 Vitest suites (59/59 tests)
npm run test:smoke       # Live headless Electron 45 vertical E2E smoke test
npm --workspace @socrates/desktop run dev   # Launch Socrates desktop app locally!
```

---

## Next Milestones (Needs Adri's Direction / Keys Before Starting)

1. **Live Interactive Playtest + Optional Model Bake-Off:**
   - Launch Socrates locally (`npm --workspace @socrates/desktop run dev`), walk through Onboarding → MIR Cardiology lesson + Strip Labels SVG → Review / Strengthen → Riddled Margins → Settings (try pasting an OpenCode Go or OpenRouter key + verifying Argon2id passphrase vault on Hyprland!).
   - Optionally run the empirical model bake-off (DeepSeek V4.1 Flash / V4 Pro / Gemini 4 Neon / Claude Opus 5.5) on a full MIR chapter + Stanford CS336 lecture to refine default burn ratings & prompts.
   - Push local `main` commits to `origin/main` when ready.
2. **Milestone 2 — The Wow Layer:**
   - Gemini Live Duplex 1 real-time voice/vision tutor (live cents meter, 15s spend heartbeats, **10-min silence auto-disconnect**, Post-Session Graph Extractor w/ verbatim unprompted-recall quotes).
   - Continuity Camera / Virtual Webcam + LAN QR Phone-over-Paper bridge (Carbon #6).
   - Unlabelled Presentation / Feynman Defense mode.
   - Killable `WebContentsView` 3D/CAD/WASM visualizers (`Three.js` + `occt-import-js`, `port.close()` + `view.webContents.close()` — completes Carbon #10).
   - AI Film Director (`packages/media-director`: Nano Banana 3 + Remotion/Manim + visual style presets).
   - Cross-edition PDF calibration & mTLS/Tailscale LAN GPU-Rig mode.
3. **Milestone 3 — Public Open-Source Launch:**
   - Signed/notarized cross-OS installers, Plugin SDK docs & templates, Git-based Community Course Sharing Registry, integration of 4-pillar UDR findings (`<research-runs>/`).
