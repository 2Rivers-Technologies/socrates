---
title: "Socrates — Technical Architecture & Modular Specification (v3 — Carbon-Hardened & Locked)"
date: 2026-12-17
status: locked-ready-to-build
name: Socrates
repo: https://github.com/2Rivers-Technologies/socrates (local: ~/socrates)
licence: MIT (TwoRivers Technologies)
---

# Socrates — Technical Architecture & Modular Specification (v3 — Locked)

> **Design North Star:** Apple-like surface simplicity (*"fewest moving parts"* — zero cockpit clutter on Screen 1) backed by a maximally modular, local-first, MIT-licensed AI learning kernel built to make human learning dramatically faster across any domain (CS/math/engineering, high-stakes medical boards like Spain's MIR, humanities, and languages).

---

## 1. Non-Negotiable Architectural Invariants

Every subsystem and PR must obey these 8 invariants:

1. **Local-First & Zero Central User-Data Server:** All learner data (Knowledge Graph, Riddled notes/margins, voice/presentation recordings, spend logs) lives exclusively on the user's machine outside live cloud-sync folders. Backup runs SQLite `VACUUM INTO` inside a dedicated Node `worker_thread` targeting a local temp file first, then asynchronously copies and atomically renames the immutable snapshot into the user's chosen Drive/iCloud/Dropbox folder (never live-syncing an open `-wal`/`-shm` DB and never freezing the main event loop).
2. **Hard Privacy Split:** A **Shareable Course Core** NEVER contains personal learner state (`margins/`, `recordings/`, `knowledge.db`, copyrighted user PDFs, API keys). Sharing a course can never leak a user's recordings or notes.
3. **Unbypassable Source-Grounding Gate:** Every Knowledge Graph proposition, lesson claim, and scheduled question MUST attach at least one verified `proposition_sources` / `sources` row whose contiguous `excerpt` is programmatically matched (`match_score >= 0.85` after Unicode `NFKC` + linebreak de-hyphenation + token n-gram fallback) against parsed source text — OR be explicitly marked `'human_confirmed'` (e.g., user-approved Anki imports). Uncited or retracted claims are badged `'unverified'`, blocked by SQLite `INSERT` and `UPDATE` triggers from entering FSRS, and auto-suspended on retraction, source deletion, or content deprecation.
4. **Decoupled Core Engine (Single Writer):** The Electron desktop shell holds zero business logic and zero direct SQLite access. Every capability—including the opt-in MCP server—writes through the **Local Core Engine's single-writer transaction queue** (`busy_timeout = 5000`, synchronous-only `db.transaction()` blocks executed *after* async AI calls resolve).
5. **Modular Provider Slots + 4-Tier Graceful Degradation:** Every AI capability is a typed adapter behind a role slot. Hitting a weekly subscription cap or losing internet NEVER locks a student out of studying — it degrades cleanly down to **Zero-AI Offline Study Mode** without corrupting mid-flight course builds or sessions.
6. **Zero-Cockpit Progressive Disclosure:** Day-1 onboarding is a deterministic static wizard (works with 0 API keys; AI personalization activates only after a key is entered). Screen 1 shows active courses with **`Continue Learning`** and **`Review / Strengthen`**. All 7 AI provider slots, editable system prompts, Knowledge Graph explorer, and internal pedagogical knobs stay behind `Advanced`.
7. **Live Voice Budget Safety:** Real-time audio/video tutors (`gemini-live-duplex-1`) ALWAYS display a live session timer + estimated cents meter, flush spend heartbeats every 15s, enforce in-memory `spent_mtd + reserved_in_flight <= monthly_cap_usd`, and **hard auto-disconnect after 10 minutes of silence**.
8. **Sandboxed Visualizers & Strict Licence Hygiene:** 2D/SVG visualizers run in `srcdoc` sandboxed `<iframe>`s using a per-mount 128-bit cryptographic CSP nonce (`default-src 'none'; script-src 'nonce-<rand>' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none';`); heavy 3D/CAD/WASM visualizers run in killable Electron `WebContentsView`s (`port.close()` + `view.webContents.close()` on unmount); assets transfer zero-copy via `MessageChannelMain` `ArrayBuffer`s. Zero unlicenced third-party code; clean MIT repo at `2Rivers-Technologies/socrates`.

---

## 2. Standalone Repository & Monorepo Layout (`~/socrates`)

```text
socrates/
├── LICENSE                         # MIT (TwoRivers Technologies)
├── README.md                       # Public overview & quickstart
├── AGENTS.md           # Agent handbook & locked invariants
├── package.json                    # npm workspaces
├── tsconfig.base.json
├── docs/
│   ├── VISION-AND-PRODUCT.md       # Full product vision, goals, 5 modes, UX, roadmap
│   ├── ARCHITECTURE.md             # This locked v3 Carbon-hardened spec
│   ├── CARBON-SIGNOFF-CHECKLIST.md # 12 Carbon engineering checks tracked across M1–M3
│   └── NEXT-SESSION-HANDOFF.md     # Exact starting checklist for coding Session 1
├── packages/
│   ├── contracts/                  # Shared TS types & Zod schemas (Graph, Course Package, Providers, Visualizer RPC, IPC)
│   ├── core/                       # Local Core Engine (UDS/Named-Pipe daemon, single-writer SQLite+FTS5, migrations/0001_init.sql, FSRS, Grounding Gate, Checkpointed Course Compiler, MCP)
│   ├── providers/                  # Pluggable AI adapters (OpenCode Go, OpenRouter, Gemini, Anthropic, OpenAI-compat/Ollama/vLLM, Parakeet ONNX, whisper.cpp, Nano Banana 3, Wan/Kling)
│   ├── pedagogy/                   # Pure deterministic state machines (Alvar, Jane Street Socratic, Presentation Defense, Riddled Margins, Post-Call Extractor)
│   ├── media-director/             # M2: AI Film Director storyboard compiler + Remotion/Manim/Nano Banana 3 pipeline
│   └── visualizers-sdk/            # Nonce-CSP iframe + killable WebContentsView host + VisualizerPlugin SDK + built-in plugins
└── apps/
    └── desktop/                    # Thin Electron shell (Main UDS/MessageChannelMain bridge + React 19 + Tailwind + Radix + TipTap)
```

---

## 3. Process Topology, IPC & Security Boundaries (Carbon-Hardened)

```mermaid
flowchart TB
    subgraph Electron["Thin Electron Shell (UI Only)"]
        Main["Electron Main Process\n(Single-Instance Lock, Keychain/Vault,\nUDS/NamedPipe Client, MessageChannelMain Minting,\nCore Engine Lifecycle via Pipe EOF)"]
        Renderer["Sandboxed Renderer (Chromium)\ncontextIsolation:true · nodeIntegration:false · sandbox:true\nReact 19 + Responsive Tabs + TipTap"]
        VizHost["Isolated Visualizer Host\n2D/SVG: Nonce-CSP srcdoc Iframe\n3D/WASM: Killable WebContentsView (webContents.close() on unmount)"]
    end

    subgraph Core["Decoupled Local Core Engine (Single-Writer Daemon · flock)"]
        IPC["Local Transport:\nLinux/macOS UDS: <tmpdir>/la-<uid>/c.sock (<80 bytes, chmod 0600)\nWindows Named Pipe (current-user DACL)"]
        Queue["Single-Writer SQLite Queue\n(busy_timeout=5000 · synchronous-only db.transaction)"]
        MCP["Opt-In Local MCP Server\n(Disabled by default · routes ALL writes through Queue)"]
        DB[("Hot SQLite + WAL + FTS5\n<LocalAppData>/private/knowledge.db\n(STRICTLY outside cloud sync folders)")]
        Backup["worker_thread VACUUM INTO -> local .tmp -> async copy+rename to Cloud Folder"]
        Router["AI Provider Router\n(7 Role Slots + 4-Tier Fallback + In-Memory Spend Reservation + Grounded Search)"]
        STT["Lazy-Downloaded Local STT Worker\nparakeet-tdt-0.6b-v3 (ONNX) / whisper.cpp"]
        Cam["M2: Continuity Camera / Virtual Webcam (primary)\n+ QR LAN http:// photo capture / optional local CA wss:// WebRTC"]
    end

    Main -->|spawns w/ stdin EOF + setpgid/JobObject + in-memory secrets over 0600 pipe| Core
    Main <-->|MessageChannelMain port1 -> webContents.postMessage -> window.postMessage| Renderer
    Main <-->|MessageChannelMain port2 zero-copy ArrayBuffers + JSON-RPC| VizHost
    Main <-->|UDS / Named Pipe| IPC
    IPC --> Queue --> DB
    MCP --> Queue
    DB -.->|worker_thread snapshot| Backup
    Router --> Providers["OpenCode Go · OpenRouter · Gemini · Anthropic · Ollama/vLLM · Nano Banana 3 · Live Duplex"]
    Router --> STT
```

### Concrete OS & Electron Security Rules (All Carbon #3, #4, #6, #8, #10 Applied)
- **Main-Terminated UDS/Named Pipe + Zero-Copy `MessageChannelMain`:** Because Renderer + Preload run with `sandbox: true`, Electron **Main** owns the UDS/Named Pipe client. Short macOS-safe UDS path: `<tmpdir>/la-<uid>/c.sock` (`< 80` bytes, well under macOS `sun_path`'s 104-byte limit, `chmod 0600`). Main mints `new MessageChannelMain()` pairs and passes `port1` to Renderer via `webContents.postMessage` (forwarded in preload via `window.postMessage('*', [port])`, bypassing `contextBridge` structured-cloning) and `port2` to Core Engine streams or sibling `WebContentsView` visualizers for true zero-copy `Transferable` `ArrayBuffer`s.
- **Single-Instance & Sleep-Safe Lifecycle:** `app.requestSingleInstanceLock()` in Electron + `.lock` `flock` in Core Engine prevent dual-daemon DB contention. Core Engine terminates cleanly on **stdin pipe EOF** (plus `setpgid`/`killpg` on Unix, `KILL_ON_JOB_CLOSE` Job Object on Windows) — never killed by laptop sleep.
- **Key Storage Vault:** Check `safeStorage.isEncryptionAvailable()` AND `safeStorage.getSelectedStorageBackend()`. **Hard reject `basic_text`** (Linux/Hyprland `"peanuts"` fallback) → fall back to Argon2id + AES-256-GCM passphrase vault (`private/secrets.vault.enc`). Unlocked keys pass from Main → Core Engine in-memory over the `0600` pipe (never `process.env` or CLI args, never enter Renderer).
- **Non-Blocking Atomic Backups:** Run `VACUUM INTO` inside a dedicated Node `worker_thread` writing to local `<LocalAppData>/private/.tmp-backup.sqlite`, then async `fs.copyFile` + atomic rename into the user's Drive/iCloud/Dropbox backup folder.
- **GPU & View Lifecycle:** Always call `port.close()` + `view.webContents.close()` on `WebContentsView` unmount (prevents Electron 30+ multi-hundred-MB WebGL leaks) and subscribe to `app.on('child-process-gone')` (`type === 'gpu'`) for automatic visualizer recovery.
- **Phone-over-Paper Mobile SecureContext (M2):** Primary 30fps live path on macOS/Windows uses native **Continuity Camera / Virtual Webcam** inside Electron (`localhost` SecureContext, 0 certs). Cross-OS LAN QR bridge supports zero-cert `<input type="file" accept="image/*" capture="environment">` over `http://` for instant paper snapshots, plus an optional 1-time QR local root CA (`/ca.crt`) + local `https://`/`wss://` for live mobile WebRTC.
- **LAN GPU-Rig Mode (P2):** Requires **Tailscale (WireGuard)** or **mTLS** (`https://`/`wss://`); plaintext LAN tokens forbidden.

---

## 4. Two-Layer Filesystem & Course Package Format

```text
<LocalAppData>/ (NEVER synced live by Google Drive / iCloud / Dropbox!)
├── courses/                              # SHAREABLE COURSE CORES (Public-safe, Git-friendly, exportable as .course.zip)
│   ├── .staging-<job_id>/                # Atomic staging dir during compilation; renamed only on status='completed'
│   └── mir-cardiology-v1/
│       ├── course.json                   # course_uuid, slug, schema_version, content_version (semver), lesson_uuid map, licence
│       ├── graph.json                    # Course-local concept map (canonical UUIDs + course slugs + prerequisites + target levels)
│       ├── sources/
│       │   ├── index.json                # Verified source registry (SHA-256 fast-cache + heading anchors + normalized excerpts)
│       │   └── refs/                     # Optional redistributable open sources (copyrighted PDFs NEVER here)
│       ├── lessons/
│       │   └── 01-cardiac-cycle.md       # Frontmatter mandates immutable `lesson_uuid` + inline citations [^src:id:anchor]
│       ├── questions/
│       │   ├── mir-bank.jsonl            # Pre-baked verified MCQs / clinical vignettes (powers Zero-AI Offline Mode!)
│       │   └── socratic-rubrics.json     # Exam & Presentation Defense rubrics
│       ├── visuals/                      # Layered SVGs (<g> + toggleable <text>), .glb/.step 3D models, step-diagrams/*.json
│       └── media/storyboards/*.json      # M2 AI Film Director declarative scenes (+ optional cached .mp4)
│
└── private/                              # STRICTLY PRIVATE PERSONAL STATE (NEVER exported in course shares)
    ├── knowledge.db                      # Hot SQLite WAL DB (NEVER synced live!)
    ├── .tmp-backup.sqlite                # Local worker_thread VACUUM INTO staging file
    ├── secrets.vault.enc                 # Fallback Argon2id+AES-256-GCM vault (only if OS keychain unavailable)
    ├── notes/                            # Standalone Riddled blank-page notes (.md)
    ├── recordings/                       # Private voice thinking fields, Presentation Defense & Live Tutor audio/transcripts
    └── copyrighted-sources/              # User's personal PDFs/textbooks (matched via normalized excerpt + SHA-256 fast cache)

<UserChosenCloudBackupFolder>/ (Google Drive / iCloud / Dropbox — immutable snapshots ONLY)
├── snapshots/knowledge-YYYY-MM-DD.sqlite # Rolling last 14 atomic snapshots
├── notes/                                # Lightweight private/notes/*.md mirror
└── recordings/                           # Opt-in only (off by default)
```

---

## 5. SQLite Schema (`packages/core/migrations/0001_init.sql`) — Live-Verified DDL

Canonical migration lives in `packages/core/migrations/0001_init.sql` (live-tested against `sqlite3` on every CI run). Key Carbon-hardened guarantees:
- **Exact table order:** `courses` → `sources` → `concepts` → `course_concept_map` (`UNIQUE(course_id, course_version, concept_id)`) → `concept_aliases` → `concept_edges` → `propositions` → `proposition_sources` (per-span `match_score REAL NOT NULL`) → `question_bank` (`course_id` nullable `ON DELETE SET NULL`, `CHECK(verification_status != 'verified_source' OR source_id IS NOT NULL)`) → `anki_staging` → `study_sessions` (defined *before* `review_logs`!) → `fsrs_cards` → `review_logs` → `exam_targets` → `margin_threads` → `margin_messages` → `course_build_jobs` (partial unique active-build index) → `pending_sync_queue` (`idempotency_key UNIQUE`, `attempt_count`, `locked_at`, `next_retry_at`) → `spend_ledger` (`idempotency_key UNIQUE`).
- **Complete Grounding & Deprecation Triggers:**
  - `enforce_grounded_fsrs_insert` + `enforce_grounded_fsrs_update` (require verified `proposition_sources` with `match_score >= 0.85` OR `human_confirmed`).
  - `retract_prop_on_last_source_delete` (`AFTER DELETE ON proposition_sources`) → flips `propositions.verification_status = 'unverified'` → cascades cleanly into `suspend_cards_on_prop_retract`.
  - `suspend_cards_on_prop_retract` + `suspend_cards_on_question_retract`.
  - `suspend_cards_on_concept_deprecate` / `prop_deprecate` / `question_deprecate` (`suspend_reason = 'content_deprecated'`).
- **Full Indexing & FTS5:** External-content `concepts_fts` and `propositions_fts` (`USING fts5` + sync triggers), partial unique active-card indexes on `fsrs_cards`, B-tree indexes on due queues `(suspended, due_at)` and `(course_id, suspended, due_at)`, all child foreign keys, `margin_threads(target_type, target_id)`, and `spend_ledger(ts)`.
- **Multi-Span Excerpt Matching (`§5.2`):** Each `proposition_sources` row stores ONE contiguous span (forbids `"..."` ellipses) with its own `match_score REAL NOT NULL`. Normalized via **Unicode `NFKC` + linebreak de-hyphenation (`/\p{L}-\s*\n\s*\p{L}/u`) + whitespace-insensitive token n-gram containment** fallback for CS336 math equations and Spanish MIR clinical tables.

---

## 6. Modular AI Provider Router, Grounded Search & 4-Tier Fallback (`packages/providers`)

- **7 Swappable Role Slots:** `tutor_reasoning`, `fast_inline`, `course_builder` (100% in-app default; optional external CLI/SDK adapter), `image_gen` (`gemini-nano-banana-3` / MiniMax / ComfyUI), `video_gen` (Off/Code-only default; opt-in Wan 3.0 / Kling / Veo / ComfyUI with cost preview), `live_voice` (`gemini-live-duplex-1` w/ live cents meter + **10-min silence auto-disconnect** + 15s idempotent spend heartbeats), `stt` (**lazy-downloaded local `parakeet-tdt-0.6b-v3` ONNX** default w/ progress bar & cancel; dropdown for local `whisper.cpp` covering Catalan + 99 languages or cloud STT).
- **Atomic Budget Gate:** In-memory `spent_mtd + reserved_in_flight <= monthly_cap_usd` reservation before parallel dispatch prevents TOCTOU cap overshoots.
- **Grounded Search Without CAPTCHA Deadlocks:** Local course sources first → provider-native grounding (Gemini / OpenRouter `:online`) or official Search API (Brave/Tavily/Serper) → explicit CAPTCHA/empty detection with non-blocking local-only banner.
- **4-Tier Automatic Quota-Exhaustion Fallback:** Tier 1 Primary (pinned per session/stage + 2× Zod schema-repair retries) → Tier 2 Secondary Cheap API (compact structured handoff summary on switch; `course_build_jobs` checkpointed per stage + boot stale-lock reset) → Tier 3 Opt-In Local Model (Ollama/llama.cpp/vLLM) → Tier 4 **Zero-AI Offline Study Mode** (local FSRS over verified `question_bank`/Anki, compiled lessons/videos/visualizers, Riddled notes + existing margins, queued local STT thinking fields in `pending_sync_queue` with stale-timestamp guard so offline sync never overwrites newer mastery).
- **Settings → `AI` Tab UX:** Simple 1-key onboarding card (OpenCode Go $10/mo, OpenRouter, or Gemini — power users can plug in Google AI Pro's included $10/mo Developer credit key for ~300–580 Nano Banana 3 diagrams/mo at $0 extra) + **🟢 Green / 🟠 Amber / 🔴 Red** burn lines + `?` plain-English tooltips + collapsed **`Advanced`** drawer (editable system prompts w/ *Reset to Default*, M2/M3 AI Film Director visual style presets, MCP toggle, mTLS/Tailscale LAN Engine URL).

---

## 7. Pedagogical State Machines (`packages/pedagogy`)

Deterministic TypeScript state machines enforcing strict Zod JSON turn schemas:
- **Alvar Core Loop:** `PROBE` → `PLAN` (DAG cycle-checked + pruned against Knowledge Graph) → `PREDICT_TEACH_CHECK` (Voice/Text Thinking Field + Confidence Slider → cited 1-step explanation → mutated-distractor MCQ + *"I don't know"*). **Blind Solver-Verifier Pass:** Second blind call verifies every AI-generated MCQ has one unambiguous answer before storing (`solver_verified = 1`).
- **Jane Street Strict Socratic Exam:** Typed JSON turn schema forbids multi-question lectures; explanation unlocked only after `consecutive_misses >= 2`; devil's advocate injected probabilistically on hits; `independent_checks >= 2` (≥1 delayed) to level up; misses log `socratic_synthetic_again` scoped strictly to the probed `proposition_id`'s card (debounced to **max 1 per `(card_id, session_id)`**).
- **One-Click "Review / Strengthen":** Pure `ts-fsrs` stability + read-time `exam_targets` horizon priority scorer + endless adaptive stream (`Adaptive MCQ/Thinking Field` ↔ `Strict Socratic` ↔ `M2 Live Voice`). Works 100% offline on verified `question_bank`.
- **Riddled Margin Engine:** Standalone blank-page notes AND inline highlight-to-ask on lessons (never mutates user prose). Resilient fuzzy re-anchoring + **`Orphaned Notes` drawer** on lesson updates. `Think With You` gated by `>= 120` net-new chars, `60s` cooldown, and hourly token cap.
- **Post-Session Graph Extractor (M2):** Requires **verbatim unprompted-recall quotes** from the learner and stages mastery proposals into `pending_sync_queue` (`awaiting_user_approval`) for 1-click confirmation—zero inflated mastery from polite `"makes sense"`.
- **Cognitive-Science Heuristics (*Learning How to Learn* Delta — Baked into State Machines):**
  1. **Sleep-Gated Mastery & Overlearning Cap (M1):** Cap same-session mastery gains after initial pass; block promotion to levels `4–5` until a post-sleep (`>= 12h` / next-day) unprompted recall succeeds.
  2. **Einstellung Escape & Park-and-Return (M1):** On `consecutive_misses >= 2`, halt linear hint ladders — force a contrasting metaphor/method switch or 1-click **Park & Return** (saves attempt log to resurface fresh next session after diffuse consolidation).
  3. **Cover-Up Recall & "Setup-Only" Mode (M1):** Optionally hide MCQ distractors until an unaided prediction/Thinking Field is submitted (kills recognition illusions); discount hinted answers; add a quantitative **Setup-Only** drill grading knowns, unknowns, and governing equation without repetitive algebra.
  4. **Knowledge-Collapse Protection (M1):** Treat sudden dips on mastered nodes (levels `3–5`) during new-material integration as restructuring rather than total forgetting — re-anchor via prerequisite edges with gentler stability recovery instead of resetting to `0`.
  5. **Metaphor Breakdown Check (M2):** Every AI- or learner-generated analogy in Teach / Live Voice must explicitly state **where the metaphor breaks down** against the true mechanism.

---

## 8. Universal Visualizer Plugin Contract (`packages/visualizers-sdk`) — "Tony Stark Hologram" + Code Lab

- **2D / SVG / Step-Diagram Plugins:** `<iframe sandbox="allow-scripts" srcdoc="...">` with per-mount 128-bit cryptographic nonce CSP (`default-src 'none'; script-src 'nonce-<rand>' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none';`).
- **Native 3D / CAD / Anatomy Plugins (`Three.js` + `occt-import-js`, M2):** Killable Electron `WebContentsView` with mandatory `port.close()` + `view.webContents.close()` on unmount and GPU crash recovery (Carbon #10).
  - **Supported Formats:** `.glb`/`.gltf` (anatomical organs, Blender exports with named mesh nodes & animations) and `.step`/`.iges`/`.stl` (CAD assemblies via `occt-import-js` WASM).
  - **Interactive Study Primitives:** Orbit/zoom, exploded view, **cross-section clipping planes** (slice open a 3D heart or engine block live), **animation phase scrubber** (e.g., cardiac cycle systole/diastole synced with ECG), click-to-inspect part, and label-stripping for Presentation Defense.
  - **3D Asset Authoring Pipeline (Dual-Path):**
    1. *Verified Open Atlases & User CAD First:* For medical/engineering truth (e.g., MIR Cardiology heart), ingest verified CC-BY/open anatomical `.glb` models (e.g., BodyParts3D / NIH 3D) or user `.step` files with named sub-meshes anchored to `sources/index.json` (prevents AI-hallucinated anatomy).
    2. *Headless Blender (`bpy`) AI Script Pipeline:* Course Builder / `media-director` can run headless `blender --background --python <script.py>` locally to procedurally build engineering/physics demos, add cutaways/animations/part-tags to base meshes, and export compressed `.glb` into `courses/<slug>/visuals/` (100% offline replayable).
- **Two-Tier Interactive Code Lab (`packages/visualizers-sdk` + `packages/core`, M2):**
  - **Tier 1 — Zero-Install Sandboxed WASM Runner & Compiler (Default):** Runs **Pyodide** (Python + NumPy/SymPy/Matplotlib) and **Clang/LLVM-WASM** (C/C++ compiling to `wasm32`) inside dedicated sandboxed Web Workers / killable `WebContentsView`s (`sandbox: true`, `connect-src 'none'`, hard timeout/memory kill switch, virtual MEMFS, zero host FS access). Safe for untrusted community Course Packs. Emits structured `code.runResult` (`stdout`, `stderr`, `exitCode`, `diagnostics`, `testResults`, `artifacts`) into Alvar Predict-Teach-Check and Socratic grading loops.
  - **Tier 2 — Opt-In Local Native PTY Shell (Power Users):** Explicit click-to-enable `xterm.js` + `node-pty` terminal managed by the Core Engine in a per-course isolated scratch dir (`private/workspaces/<course_id>/`) for native `python3`/PyTorch, `gcc`/`clang`/`gdb`, `cargo`, or Docker labs (e.g., CS336). Imported courses can NEVER auto-run commands; AI tutor sees terminal output read-only by default and requires explicit user click to run any suggested command.
- **Zero-Copy RPC over `MessageChannelMain`:** `viz.load` (Transferable `ArrayBuffer`), `viz.toggleLabels` (Presentation Defense strips all labels!), `viz.highlightPart` (AI Tutor points live), `viz.explode`, `viz.setSlicePlane`, `viz.setAnimationPhase`, `viz.setStep`, `viz.focusCamera`, `viz.snapshot`, `code.run` ↔ `viz.ready`, `viz.partHover`, `viz.partClick`, `viz.stateChanged`, `code.runResult`.

### Stack Decision Note — Blood Language Evaluation (2026-12-24)
- Evaluated `anomalyco/blood` (`v0.0.22` pre-alpha, full report in `<internal-research>/2026-12-24-blood-language-for-socrates.md`).
- **Decision:** Keep the locked **TS/Node Local Core Engine + Thin Electron Shell**. Blood's unaudited TLS/crypto (*"Do not use in production"*), pre-alpha ownership gaps, lack of `VACUUM INTO` in `bsqlite`, absence of 3D/glTF/CAD/WebRTC/rich-text ecosystems, experimental Windows support, and tiny contributor pool make it unsuitable as Socrates's app stack.
- **Future optional side-door (M3+):** Because our Core Engine & Visualizer Host already support isolated WASM modules and sidecars, Blood's compact Wasm output (25–27% smaller than Rust) can be reconsidered strictly for isolated pure-compute plugins once Blood reaches stability & security audits.

---

## 9. AI Film Director Scene Graph (`packages/media-director` — M2)

Declarative `storyboard.json` inside Shareable Course Core blending `layered-svg-walkthrough`, `png-25d-parallax` (`gemini-nano-banana-3` 3–6 layer RGBA decomposition), `manim-math`, `threejs-flythrough`, `vox-map`, and optional cost-confirmed `cinematic-hook` (Wan 3.0 / Kling / local ComfyUI). Renders locally via Remotion + TTS into cached `.mp4` ($0 to replay/share) + interactive beat pause + mandatory 3-question anti-illusion verification gate.

---

## 10. Apple-Like Responsive UI & Zero-Key Onboarding (`apps/desktop`)

- **Deterministic Zero-Key Onboarding Wizard:** Works with 0 API keys; drop or pick a pre-built Course Pack (e.g., Adri's open-source **MIR Course Pack**) + optional 1-key paste (`?` guide) or *"Start Offline Now"*.
- **Screen 1 Dashboard:** Multi-tab strip + FSRS due badge + Quota/Offline pill + clean Course Cards with **`Continue Learning`** and **`Review / Strengthen`**.
- **Responsive Lesson Workspace:** `< 1400px` (13–14" laptops) defaults to clean single-column ~720px Apple-editorial measure with slide-out `TREE` and popover Riddled margin threads; `>= 1400px` shows full 3-column (`claude.dev` sticky `TREE` + center canvas + right Riddled rail).
- **Opt-In Local MCP Server:** Disabled by default; routes ALL reads/writes through Core Engine's single-writer queue (`graph.search`, `graph.get_concept`, `graph.upsert_mastery`, `review.get_due`, `course.list`).

---

## 11. Build Roadmap (M1 → M2 → M3)

- **Pre-Code Gate (1 Evening):** Empirical model bake-off (DeepSeek V4.1 Flash / V4 Pro / Gemini 4 Neon / Claude Opus 5.5) on 1 MIR Cardiology chapter + 1 Stanford CS336 lecture.
- **M1 (Playable Alpha — Adri + MIR Cousin):** Bootstrap PR (`0001_init.sql` live-verified, `packages/contracts`, Electron Main ↔ Core Engine UDS/`MessageChannelMain`, `safeStorage`/Argon2id vault) → Grounding Gate + FSRS + Course Packages + `worker_thread` `VACUUM INTO` backups → Modular Provider Router + Lazy Local Parakeet/Whisper STT → Pedagogical Engines + Staged Anki/MIR/PDF Importers → Apple-Simple Responsive UI + Static Onboarding + 2D/SVG Nonce-CSP Visualizer Host + Opt-in MCP → Starter **MIR Course Pack** & **Demographics/CS336 Pack**.
- **M2 (The Wow Layer):** Gemini Live Duplex 1 (10-min silence auto-off, 15s spend heartbeats, Post-Call Extractor) + Continuity Camera / Phone-over-Paper Bridge + Unlabelled Presentation Defense + **Killable `WebContentsView` Native 3D/CAD/Anatomy Visualizers (`Three.js` + `occt-import-js`, cutaway slicing, cardiac/physics animations) + Headless Blender (`bpy`) `.glb` Asset Pipeline** + **Two-Tier Interactive Code Lab (Tier 1 Pyodide + Clang-WASM sandboxed compiler/runner; Tier 2 opt-in `xterm.js` + `node-pty` native shell)** + AI Film Director (Nano Banana 3 + Remotion/Manim + style presets) + Cross-edition PDF calibration + mTLS/Tailscale LAN Engine.
- **M3 (Public MIT Launch):** Signed/notarized installers, Plugin SDK docs, Git-based Community Course Sharing Registry, integration of Adri's 4-pillar **UDR** & *Learning How to Learn* findings.
