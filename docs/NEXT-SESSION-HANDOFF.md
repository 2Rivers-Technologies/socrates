# Next Session Handoff — Socrates (Coding Session 1)

**Date:** 2026-12-17 · **Status:** Repo scaffolded, v3 Architecture locked, `0001_init.sql` live-verified in `sqlite3`.

---

## Where We Stopped
- Full 15-point product discovery completed and distilled into `docs/VISION-AND-PRODUCT.md`.
- Pre-build research settled:
  - **Desktop stack:** Decoupled Local Core Engine (TypeScript/Node over UDS/Named Pipe) + Thin Electron Shell (React 19 + Tailwind + Radix + TipTap).
  - **Student AI stack:** OpenCode Go ($10/mo flat, 1 key) or OpenRouter (`DeepSeek V4.1 Flash`) + optional Google AI Studio key for Nano Banana 3 (`gemini-nano-banana-3` Native Layered SVGs + 3–6 layer PNG decomposition) & Gemini Live Duplex 1 ($0.09–$0.105/min, **10-min silence auto-disconnect**). Power users can plug in credited Google Developer/Vertex keys, Anthropic keys, or local Ollama/vLLM endpoints.
  - **Local STT:** Default lazy-downloaded `parakeet-tdt-0.6b-v3` (ONNX, $0/min, 25 EU languages) + dropdown for `whisper.cpp` (Catalan + 99 languages) or cloud STT.
- Full 4-specialist technical roast + **Gemini 4 Carbon** Distinguished Engineer sign-off completed. All 12 findings are captured in `docs/ARCHITECTURE.md` and `docs/CARBON-SIGNOFF-CHECKLIST.md`.
- `packages/core/migrations/0001_init.sql` is written and **passes every automated `sqlite3` assertion** in `packages/core/tests/verify-schema.sh`.

---

## Exact Starting Order for Session 1

1. **Optional Parallel Pre-Code Gate (1 Evening — recommended before locking default prompts/models):**
   Run the empirical model bake-off comparing **DeepSeek V4.1 Flash**, **DeepSeek V4 Pro**, **Gemini 4 Neon**, and **Claude Opus 5.5** on 1 real MIR Cardiology chapter + 1 Stanford CS336 lecture (Course Compilation + Lesson Generation + Blind-Verified MCQs) to lock data-backed defaults and 🟢/🟠/🔴 burn ratings.
2. **M1 Slice 1 — Core Daemon + Electron Shell Bootstrap:**
   - Install workspace dependencies (`npm install` — `typescript`, `zod`, `better-sqlite3`, `ts-fsrs`, `electron`, `electron-vite`, `react`, `tailwindcss`, `vitest`).
   - Implement `packages/core` migration runner (`0001_init.sql`), single-writer SQLite queue (`busy_timeout=5000`, sync-only transactions), boot crash-lease reset, and UDS (`<tmpdir>/la-<uid>/c.sock`, `0600`) / Named Pipe daemon with `flock` + stdin pipe-EOF exit.
   - Implement `apps/desktop` Electron Main (`app.requestSingleInstanceLock()`, `safeStorage` w/ `basic_text` rejection + Argon2id/AES-256-GCM vault fallback, `MessageChannelMain` bridge to sandboxed Renderer).
   - Ship vertical smoke test: Electron launches → spawns Core Engine → applies `0001_init.sql` → renders static zero-key Onboarding + empty Dashboard.
3. **M1 Slice 2 — Grounding Gate, Course Package Loader, FSRS & Backups:**
   - Implement multi-span normalized excerpt verifier (Unicode `NFKC` + linebreak de-hyphenation + token n-gram fallback).
   - Implement Two-Layer Course Package loader/exporter (`.staging-<job_id>/` atomic compile, hard privacy boundary, immutable `lesson_uuid`).
   - Implement `ts-fsrs` + read-time `exam_targets` horizon scorer + `worker_thread` `VACUUM INTO` cloud backup.
4. **M1 Slice 3 — Modular Provider Router, Lazy STT & Pedagogical State Machines:**
   - Implement the 7 swappable provider slots, in-memory spend reservation gate, 4-tier Quota-Exhaustion Fallback (incl. Zero-AI Offline Study Mode), and lazy `parakeet-tdt-0.6b-v3` / `whisper.cpp` download w/ progress bar.
   - Implement Alvar Predict-Teach-Check (+ blind solver-verifier MCQ pass), Jane Street Strict Socratic Exam (typed JSON turns + scoped `socratic_synthetic_again`), One-Click Endless **"Review / Strengthen"**, Riddled fuzzy-anchored margins + orphan drawer + gated `Think With You`, and staged Anki `.apkg` / MIR JSONL / PDF importers.
5. **M1 Slice 4 — Apple-Simple UI, Nonce-CSP 2D/SVG Visualizers & Starter Course Packs:**
   - Responsive single/multi-tab shell (`<1400px` single-column + popover margins; `>=1400px` 3-column `claude.dev` `TREE` + center + Riddled rail).
   - `Settings → AI` tab (🟢/🟠/🔴 burn lines, `?` tooltips, collapsed `Advanced` editable system prompts, opt-in MCP server).
   - `packages/visualizers-sdk` Nonce-CSP `srcdoc` iframe host with `layered-svg` (label toggle!) + `step-diagram`.
   - Compile & verify starter **MIR Course Pack** (for Adri's cousin) and **Demographics / CS336 Pack** (for Adri).

---

## External Inputs Still Running / Arriving Later
- **Ultra Deep Research (UDR):** 4-pillar run (`2026-12-17-human-learning-science-history-ai` in `<research-runs>/`) covering cognitive science, pedagogy effect sizes, EdTech history, and AI-augmented learning RCTs — mine its synthesis for M2/M3 pedagogical tuning.
- ***Learning How to Learn* transcripts:** Already transcribed — mine key evidence-based rules (chunking, interleaving, illusions of competence — skipping Pomodoro) for M2 prompt refinements.
