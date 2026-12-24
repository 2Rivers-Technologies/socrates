# Next Session Handoff — Socrates (Session 2: Live Demo Critique + Vertex AI + M1 Polish)

**Date:** 2026-12-17 · **Status:** **MILESTONE 1 (PLAYABLE ALPHA — SLICES 1–4) COMPLETE, PUSHED TO `origin/main`, AND RUNNING NATIVELY ON ADRI'S MAC.**

---

## What Shipped in Session 1

All 6 workspaces (`@socrates/contracts`, `@socrates/core`, `@socrates/providers`, `@socrates/pedagogy`, `@socrates/visualizers-sdk`, `@socrates/desktop`) were built end-to-end, security-audited, pushed to `2Rivers-Technologies/socrates` (`main`), and verified on BOTH Linux (`<dev-host>`) and macOS (Adri's MacBook):

- **10 / 12 Carbon Sign-Off Invariants 100% green** (every M1 invariant is verified; only M2-scoped #6 Phone-over-Paper and the M2 `WebContentsView` half of #10 remain — see `docs/CARBON-SIGNOFF-CHECKLIST.md`).
- **Verification (all green on commit `099d8d1`):**
  - `npm run verify:schema` — all `0001_init.sql` triggers & constraints pass live in `sqlite3`.
  - `npm run typecheck && npm run build` — 0 errors across all 6 packages.
  - `npm test` — **9 Vitest test suites, 60/60 tests passing** (`core-daemon`, `slice2-core`, `m1-integration`, `providers`, `pedagogy`, `visualizers`, `vault` incl. macOS Keychain + Linux `basic_text` rejection, `bridge`, `ui`).
  - `npm run test:smoke` — **PASSED on both Linux and macOS** (boots Electron → spawns Core Engine → applies `0001_init.sql` → blocks `secrets.inject` from Renderer with `FORBIDDEN_METHOD` → completes 0-key onboarding installing real MIR Cardiology & Stanford CS336 packs → opens Lesson Workspace with `TREE` + sandboxed `<iframe sandbox="allow-scripts">` visualizer → runs Review / Strengthen & persists a real `ts-fsrs` rating → shuts down cleanly and unlinks socket).
- **Post-alpha fixes already landed & pushed:**
  - `5bad7a2`: Dynamic dev/prod CSP in Electron Main (`onHeadersReceived`, keeping strict `connect-src 'none'` in production while allowing Vite HMR in dev) + Wayland/Hyprland Ozone auto-detection (`apps/desktop/scripts/dev.mjs`).
  - `099d8d1`: Handled Electron's Linux-only `safeStorage.getSelectedStorageBackend()` cleanly on macOS (`'keychain'`) and Windows (`'dpapi'`).
- **Installed & tested on Adri's Mac (`~/socrates`):** Built natively and launched on his Mac screen. *(Note: Adri always works from his Mac, never at `<dev-host>`'s physical monitor — recorded in JARVIS memory `<local-notes>`. Note also that `gh` / GitHub SSH isn't authed on the Mac yet, so until he runs `gh auth login` on the Mac, sync from hub via `rsync -az --exclude=node_modules --exclude=dist --exclude=out /tmp/socrates-test/socrates/ <mac-host>:~/socrates/`.)*

### Quick Commands on Adri's Mac
```zsh
cd ~/socrates
npm run dev
```

---

## Exact Starting Plan for Session 2 (Tonight / Later Today)

1. **Ingest Adri's Live Demo / Loom Walkthrough Critique (Priority #1):**
   - Adri played with v1 on his Mac ("looks good, very mature for 3 hours, but we need to improve it a lot") and plans to record a live demo / Loom walking through every UX, visual, workflow, and pedagogical flaw he spots.
   - Turn his Loom / feedback list into targeted, high-leverage M1.1 polish commits (and verify live on his Mac after each batch!).
2. **Add First-Class `vertex_ai` Provider Adapter (Requested — OpenCode Go Tokens Exhausted):**
   - Wire `vertex_ai` into `@socrates/contracts`, `@socrates/providers`, `@socrates/core`, and `SettingsPanel.tsx` so Adri can use his **$300 Google Cloud Vertex AI free trial** (`<gcp-project-id>`, `location: global`, active through ~2027-01-19):
     - Support **both** Vertex Express API Key (`https://aiplatform.googleapis.com/v1/publishers/google/models/{model}:generateContent?key=...`) **and** User ADC JSON (`adc.json` refresh-token exchange against `https://oauth2.googleapis.com/token` → `Authorization: Bearer <token>`, zero `gcloud` CLI dependency!).
     - Also audit default model IDs in `packages/providers/src/defaults.ts` against live Vertex AI / Gemini / Anthropic / OpenRouter model IDs so every online slot answers live on the first try!
3. **Interactive Real-AI Smoke Test (Online Study Modes):**
   - Once `vertex_ai` (or Anthropic/OpenRouter) is connected on the Mac, test live online **Alvar Predict-Teach-Check**, **Strict Socratic Exam**, **Riddled Highlight-to-Ask Margins**, and **SpendBudgetGate** spend ledger persistence end-to-end.
4. **Milestone 2 — The Wow Layer (After M1.1 Critique Polish Lands):**
   - Gemini Live Duplex 1 (live cents meter, 15s spend heartbeats, **10-min silence auto-disconnect**, Post-Session Graph Extractor w/ verbatim unprompted-recall quotes).
   - Continuity Camera / Virtual Webcam + LAN QR Phone-over-Paper bridge (Carbon #6).
   - Unlabelled Presentation / Feynman Defense mode.
   - Killable `WebContentsView` Native 3D/CAD/Anatomy Visualizers (`Three.js` + `occt-import-js`, cutaway clipping planes, animation scrubber, `port.close()` + `view.webContents.close()` — completes Carbon #10) + **Dual-Path 3D Asset Pipeline** (verified open anatomical `.glb` atlases like a 3D beating heart for MIR Cardiology + headless Blender `bpy` AI scripting for procedural/sliced `.glb` assets).
   - **Two-Tier Interactive Code Lab** (added 2026-12-24): Tier 1 zero-install sandboxed WASM compiler & runner (**Pyodide** Python + **Clang/LLVM-WASM** C/C++ in isolated Web Workers, wired into Alvar/Socratic test-grading) + Tier 2 opt-in native PTY shell (`xterm.js` + `node-pty` in isolated per-course scratch workspace for CS336/PyTorch/native toolchains).
   - AI Film Director (`packages/media-director`: Nano Banana 3 + Remotion/Manim + visual style presets).
   - Cross-edition PDF calibration & mTLS/Tailscale LAN GPU-Rig mode.

---

## Recent Decisions & Research (2026-12-24)
- **Blood language (`anomalyco/blood`) evaluated & rejected as app stack** (full deep research: `<internal-workspace>/research/2026-12-24-blood-language-for-socrates.md`): stays on locked TS/Node Core + Electron Shell. Blood (`v0.0.22`) is impressive for CLI/WASM, but pre-alpha with unaudited TLS/crypto, ownership gaps, no `VACUUM INTO` in `bsqlite`, experimental Windows, and no 3D/WebRTC/rich-text/WASM-code-runner ecosystem. Revisit strictly for optional isolated WASM compute plugins in M3+.

---

## External Inputs Available for M1.1 / M2 Tuning
- **Ultra Deep Research (UDR):** 4-pillar run (`2026-12-17-human-learning-science-history-ai` in `<research-runs>/`) covering cognitive science, pedagogy effect sizes, EdTech history, and AI-augmented learning RCTs.
- ***Learning How to Learn* transcripts:** Already transcribed — mine key evidence-based rules for prompt refinements.
