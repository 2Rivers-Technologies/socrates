# Next Session Handoff — Socrates (Coding Session 2)

**Date:** 2026-12-17 · **Status:** **M1 Slice 1 COMPLETE & VERIFIED** (Core Engine daemon + Electron Shell + Vault + `MessageChannelMain` + Onboarding/Dashboard + live headless Electron vertical smoke test all green).

---

## Where We Stopped (M1 Slice 1 Landed)

- **Monorepo & Contracts (`@socrates/contracts`):**
  - Workspace dependencies wired (`typescript`, `zod`, `better-sqlite3`, `ts-fsrs`, `electron`, `electron-vite`, `react`, `tailwindcss`, `vitest`, `@noble/hashes`, `lucide-react`).
  - Typed Zod IPC/RPC schemas in `packages/contracts/src/ipc.ts` with explicit `PRIVILEGED_MAIN_ONLY_METHODS` vs `RENDERER_ALLOWED_METHODS`.
- **Core Engine Daemon (`@socrates/core`):**
  - SQLite migration runner (`src/db/migrator.ts`) applying `0001_init.sql` with `WAL`, `foreign_keys = ON`, `busy_timeout = 5000`, `synchronous = NORMAL`, and SHA-256 checksum drift detection.
  - `SingleWriterQueue` (`src/db/writer-queue.ts`) serializing all writes FIFO and hard-rejecting `async` callbacks (`ASYNC_TRANSACTION_FORBIDDEN`, Carbon #8).
  - Boot crash-lease recovery (`src/db/crash-recovery.ts`) resetting stuck `pending_sync_queue` (`processing`), stuck `course_build_jobs` (`running`), and orphan `courses/.staging-*` dirs (Carbon #9).
  - Kernel-enforced `ProcessLock` (`src/daemon/process-lock.ts`) with `SIGKILL` recovery + in-process guard, `<80`-byte UDS (`<tmpdir>/la-<uid>/c.sock`, `0o700` dir, `0o600` socket) / Windows Named Pipe NDJSON server (`src/daemon/transport.ts`), RAM-only `SecretsStore` (snapshot-sync on `secrets.inject`, redacted inspection), and stdin pipe-EOF clean shutdown (`src/daemon/main.ts`) (Carbon #10).
  - Source-grounded starter pack seeder (`mir-cardiology`, `stanford-cs336`) obeying all `0001_init.sql` grounding triggers and `ts-fsrs` initialization (`src/db/demo-seeder.ts`).
- **Thin Electron Shell (`@socrates/desktop`):**
  - Hardened Main process (`app.requestSingleInstanceLock()`, `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, GPU `child-process-gone` recovery, zero `better-sqlite3` anywhere in `apps/desktop`).
  - `VaultService` (`src/main/vault.ts`) checking `safeStorage.getSelectedStorageBackend()`, hard-rejecting `'basic_text'` (Linux/Hyprland `"peanuts"` fallback), and falling back to Argon2id + AES-256-GCM (`private/secrets.vault.enc`, `0o600`).
  - Main-terminated UDS client (`src/main/uds-client.ts`), clean-env `CoreSupervisor` (`src/main/core-supervisor.ts`), and `MessageChannelMain` zero-copy bridge (`src/main/bridge.ts` + CJS sandboxed `src/preload/index.ts`) blocking privileged methods from Renderer (Carbon #4).
  - Apple-simple React 19 + Tailwind CSS v4 UI: deterministic zero-key Onboarding Wizard + Main Dashboard shell (multi-tab strip, Course Cards with `Continue Learning` & `Review / Strengthen`, live SQLite course overview tab, and Settings w/ Vault status & collapsed `Advanced` diagnostics).
- **Verification (All Passing):**
  - `npm run typecheck` — 0 errors
  - `npm run build` — `@socrates/contracts`, `@socrates/core`, `@socrates/desktop` built cleanly
  - `npm test` — `verify-schema.sh` (all SQLite triggers) + 4 Vitest suites (11/11 tests)
  - `npm run test:smoke` — live Electron 45 vertical smoke test (`apps/desktop/scripts/smoke-test.mjs`): boots Electron → spawns Core Engine → applies `0001_init.sql` → verifies `MessageChannelMain` round-trip & `FORBIDDEN_METHOD` enforcement → completes 0-key onboarding → renders Dashboard + opens Course Tab → cleanly exits & unlinks socket.

---

## Exact Starting Order for Session 2

1. **Optional Parallel Pre-Code Gate (1 Evening — recommended before locking default prompts/models):**
   Run the empirical model bake-off comparing **DeepSeek V4.1 Flash**, **DeepSeek V4 Pro**, **Gemini 4 Neon**, and **Claude Opus 5.5** on 1 real MIR Cardiology chapter + 1 Stanford CS336 lecture (Course Compilation + Lesson Generation + Blind-Verified MCQs) to lock data-backed defaults and 🟢/🟠/🔴 burn ratings.
2. **M1 Slice 2 — Grounding Gate, Course Package Loader, FSRS & Backups (NEXT):**
   - Implement multi-span normalized excerpt verifier in `packages/core` (Carbon #7: 1 contiguous span per `proposition_sources` row, no `"..."`, Unicode `NFKC` + linebreak de-hyphenation `/\p{L}-\s*\n\s*\p{L}/u` + token n-gram containment fallback for CS336 math & Spanish MIR tables).
   - Implement Two-Layer Course Package loader/exporter (`courses/.staging-<job_id>/` atomic compile, hard privacy boundary check rejecting personal state in `courses/`, immutable `lesson_uuid` enforcement — Carbon #9, #11).
   - Implement `ts-fsrs` scheduler + review logging + read-time `exam_targets` horizon priority scorer + stale mastery overwrite guard (`created_at < last_tested_at` — Carbon #9).
   - Implement non-blocking `worker_thread` `VACUUM INTO` → local `private/.tmp-backup.sqlite` → async copy + atomic rename to user cloud folder (Carbon #8).
3. **M1 Slice 3 — Modular Provider Router, Lazy STT & Pedagogical State Machines:**
   - Implement the 7 swappable provider slots (`packages/providers`), in-memory `spent_mtd + reserved_in_flight <= monthly_cap_usd` gate (Carbon #12), 4-tier Quota-Exhaustion Fallback (incl. Zero-AI Offline Study Mode), and lazy `parakeet-tdt-0.6b-v3` / `whisper.cpp` download w/ progress bar.
   - Implement `packages/pedagogy`: Alvar Predict-Teach-Check (+ blind solver-verifier MCQ pass), Jane Street Strict Socratic Exam (typed JSON turns + scoped `socratic_synthetic_again`), One-Click Endless **"Review / Strengthen"**, Riddled fuzzy-anchored margins + orphan drawer + gated `Think With You`, Learning How to Learn heuristics (Sleep-Gated Mastery, Einstellung Escape, Cover-Up/Setup-Only, Knowledge-Collapse Protection), and staged Anki `.apkg` / MIR JSONL / PDF importers.
4. **M1 Slice 4 — Apple-Simple UI, Nonce-CSP 2D/SVG Visualizers & Starter Course Packs:**
   - Responsive single/multi-tab lesson workspace (`<1400px` single-column + popover margins; `>=1400px` 3-column `claude.dev` `TREE` + center + Riddled rail).
   - Full `Settings → AI` tab (🟢/🟠/🔴 burn lines, `?` tooltips, collapsed `Advanced` editable system prompts, opt-in MCP server).
   - `packages/visualizers-sdk` Nonce-CSP `srcdoc` iframe host (Carbon #3) with `layered-svg` (label toggle!) + `step-diagram`.
   - Compile & verify starter **MIR Course Pack** (for Adri's cousin) and **Demographics / CS336 Pack** (for Adri).

---

## External Inputs Still Running / Arriving Later
- **Ultra Deep Research (UDR):** 4-pillar run (`2026-12-17-human-learning-science-history-ai` in `<research-runs>/`) covering cognitive science, pedagogy effect sizes, EdTech history, and AI-augmented learning RCTs — mine its synthesis for M2/M3 pedagogical tuning.
- ***Learning How to Learn* transcripts:** Already transcribed — mine key evidence-based rules (chunking, interleaving, illusions of competence — skipping Pomodoro) for M2 prompt refinements.
