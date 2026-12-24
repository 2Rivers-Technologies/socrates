# Socrates — Product Vision, Goals & Roadmap

**Date:** 2026-12-17 · **Founder:** Adria Cot (TwoRivers Technologies) · **Licence:** MIT

---

## 1. The Thesis & Mission

AI is vastly underused for genuine human learning. Most AI study tools either generate passive summaries that create illusions of competence or act as generic chatboxes with no memory of what you actually understand.

**Core belief:** Humans must adapt to learn dramatically faster — or they will be left behind by AI. **Socrates** is an **open-source (MIT), commercial-grade, AI-first desktop learning super-app** built to maximize real understanding and long-term retention per hour of human effort across *any* domain: math, computer science, engineering, medicine, economics, philosophy, and languages.

**Open-source philosophy:** MIT-licensed so anyone can fork, build plugins, submit PRs, or even build something 10x better on top to help people learn faster.

---

## 2. Target Users & Rollout Strategy

| Phase | Users | Test Domains |
|---|---|---|
| **Alpha (M1)** | **Adri** (polymath/developer) + **Adri's cousin** (non-technical Spanish medical student studying 8–10h/day for Spain's ultra-competitive **MIR** medical residency exam) | Adri: Stanford CS336 (LLM from scratch), Demographics PDF (Fernández-Villaverde), Basic Economics, Peter Singer (*Famine, Affluence, and Morality*), Drones/Engineering, Ukrainian. Cousin: Pre-built **MIR Medical Course Pack** (massive syllabus, clinical vignettes, brutal pharmacology/anatomy retention, exam countdown). |
| **Beta (M2)** | Friends & family | Expanding course packs, live voice language practice, interactive 3D/media lessons. |
| **Public Open-Source (M3)** | Everyone | Community-shared MIT Course Packages, custom visualizer & provider plugins, cross-OS signed installers. |

*Key Alpha commitment:* Adri will pre-build and open-source the initial **MIR Course Pack** for his cousin so she opens Socrates straight into studying — never forcing a stressed medical student to author courses from scratch on Day 1.

---

## 3. Product Design Tenets

1. **Desktop-First 100%:** The deepest learning happens seated at a desk with a real computer. Mobile/iPad companions are explicitly out of scope for v1 (though our decoupled Local Core Engine makes adding one later effortless).
2. **Apple-Like Surface Simplicity:** *"Genius has the fewest moving parts."* The tool must never distract from learning. On Screen 1, users see clean courses with **`Continue Learning`** and **`Review / Strengthen`**. Complex knobs live under progressive disclosure (`Advanced`).
3. **Pure Learning Efficiency (No Procrastination/Pomodoro Bloat):** Socrates solves *learning*, not procrastination. Zero forced 25-minute Pomodoro interruptions — support deep unbroken 4–6h flow blocks alongside evidence-based active recall, chunking, interleaving, FSRS spaced repetition, and eliminating illusions of competence.
4. **Modular, Modular, Modular:** Every AI provider, local open model, speech-to-text engine, visualizer, course importer, and media renderer plugs into clean typed contracts.
5. **Local-First & Hard Privacy Boundary:** Zero central user-data servers. Shareable Course Cores never contain private notes, recordings, copyrighted user PDFs, or the Knowledge Graph. Users back up private state safely to their own Drive/iCloud/Dropbox.
6. **Graceful Quota Exhaustion (Never Lock Out a Student):** Proudly AI-first, yet if a student hits a weekly subscription token cap or loses Wi-Fi, Socrates degrades cleanly down to **Zero-AI Offline Study Mode** (local FSRS over pre-baked exam banks/Anki, compiled lessons/videos/3D visualizers with manual label-toggle self-test, Riddled notes, and locally queued voice recordings).

---

## 4. The Five Integrated Pedagogical Modes

All five read from and write back to ONE **Unified Two-Layer Lifelong Knowledge Graph** (0–5 Concepts/Prerequisites + Atomic Propositions, Reasoning Chains & High-Confidence Misconceptions) protected by a **Mandatory Source-Grounding Gate**:

1. **Core Deep-Understanding Loop (Alvar-Inspired Predict-Teach-Check + Voice-First Thinking Fields):**
   - Probe to find the exact edge of understanding → build minimal prerequisite DAG pruned against what you already know → teach one reasoning step at a time.
   - **Voice-First Thinking Fields** (fast `$0` local STT so you speak raw, messy reasoning out loud) + **Confidence Slider** (`0–100%`). Wrong + high confidence (`>= 75%`) triggers an immediate misconception repair loop.
   - Graded MCQs verified by a blind solver-verifier pass + an explicit *"I don't know"* option.
2. **Agent-Generated Rich Lessons (`claude.dev` Reader Layout + Interactive Media):**
   - Sticky left `TREE` outline with mastery ticks (`✓`/`○`), 28-cell `▓░` progress bar, reading time, and inline hoverable source citations.
   - Responsive: clean single-column editorial reading on 13–14" laptops (`<1400px`) with slide-out outline & popover margins; full 3-column on wide monitors.
   - Multi-tab + split-pane workspace so learners can keep multiple lessons, exercises, and visualizers open side-by-side.
3. **Strict Socratic Exams & Unlabelled Presentation Defense (Jane Street-Inspired):**
   - In-course mastery gates (e.g., Lessons 1–3 teach → Lesson 4 brutal Socratic exam: one sharp question per turn, no hints, explain only after 2–3 misses, devil's advocate attacks on right answers, 2 independent checks to level up).
   - **Presentation / Feynman Defense Mode:** Strip all labels from an anatomical diagram, 3D heart/helicopter, or video — the learner presents/explains out loud while the Live Multimodal Tutor watches and hammers them with strict Socratic Q&A at the end.
4. **Active-Writing Margin Workspace (Riddled-Inspired):**
   - Works BOTH as **standalone blank-page writing** AND as an **inline support layer on every lesson**.
   - Highlight any acronym, concept, or foreign-language word in context → right-click *"Explain in Context"* / *"Ask AI"* / *"Visualize Step-by-Step"* → spawns a persistent anchored branching margin thread without ever mutating your prose.
   - Optional `Think With You` ambient mode (with `Slow` pace + character/cooldown/token guards) and clickable step-by-step margin diagrams.
5. **Live Multimodal Voice/Vision Tutor & Paper Input (M2):**
   - Full-duplex real-time audio-to-audio + vision (**Gemini Live Duplex 1**, 70 languages — huge for language learning, oral debates, and clinical walkthroughs).
   - **Phone-over-Paper Overhead Camera:** Continuity Camera / Virtual Webcam (primary) + QR phone snapshot/stream bridge so handwritten math, proofs, and sketches on physical paper feed straight into the tutor.
   - Live session cents meter + **hard auto-disconnect after 10 minutes of silence** + mandatory Post-Session Graph Extractor (requiring verbatim unprompted-recall quotes + 1-click learner confirmation).

### Signature Retention & Media Features
- **Evidence-Based Cognitive Heuristics (*Learning How to Learn*):** Beyond FSRS and active recall, Socrates enforces **Sleep-Gated Mastery** (levels 4–5 require next-day post-sleep recall, never same-day cramming), **Einstellung Escape / Park-and-Return** (switch methods or park stuck problems after 2 misses instead of grinding dead-end hints), **Cover-Up Recall & Setup-Only Drills** (hide MCQ options until you recall unaided; grade equation setup without tedious arithmetic), **Knowledge-Collapse Protection** (gentle prerequisite re-anchoring on temporary restructuring dips), and **Metaphor Breakdown Checks** (every analogy states where it breaks down).
- **One-Click "Review / Strengthen":** Prominent button on every course card (Main Dashboard) and inside every course — launches an endless adaptive review session over everything covered so far (adaptive MCQ/Thinking Field, strict Socratic, or Live Voice) powered by pure `ts-fsrs` + read-time Exam-Date Countdown priority + Anki `.apkg` / MIR clinical MCQ banks.
- **"Tony Stark Hologram" Universal 3D/CAD/Anatomy Visualizers & Blender Pipeline:** Sandboxed plugin contract (`rotate`, `hover`, `explode`, `slicePlane`, `toggleLabels`, `highlightPart`, `setAnimationPhase`, `snapshot`) supporting Layered SVGs (`gemini-nano-banana-3`), clickable step diagrams, **native 3D `.glb`/`.gltf` anatomy & science models** (e.g., an interactive beating 3D heart with cutaway slicing, named chambers/valves/coronaries, and label-stripping for Presentation Defense), **`.step`/`.iges`/`.stl` CAD assemblies** (`Three.js` + `occt-import-js`), 3D molecules, interactive math plots, and Vox maps. Supported by a dual-path 3D asset pipeline: **verified open anatomical/CAD libraries first** (strict medical/engineering accuracy under the Source-Grounding Gate) plus **headless Blender (`bpy`) AI scripting** to generate procedural assemblies, cutaway slices, animations, and labeled `.glb` exports directly into Shareable Course Cores (100% offline replayable).
- **Interactive Code Lab (In-App Compiler + Sandboxed Runner + Opt-In Shell):** Native coding workspace to teach Python, C/C++, SQL, and JS/TS right inside lessons and exercises via a **two-tier execution architecture**:
  1. **Tier 1 — Zero-Install Sandboxed WASM Runner/Compiler (Default, Cross-Platform, Safe for Community Courses):** Runs **Pyodide** (CPython + NumPy/SymPy/Matplotlib) and **Clang/LLVM-WASM** (C/C++ compiler targeting `wasm32`) inside isolated Electron Web Workers / killable `WebContentsView`s with hard CPU/timeout kill switches and zero host filesystem access. Integrates directly with Alvar Predict-Teach-Check & Socratic grading (predict output before running, hidden unit tests, compiler-error Socratic coaching).
  2. **Tier 2 — Opt-In Native PTY Shell (`xterm.js` + `node-pty`, Power Users):** Explicit user-approved local shell scoped to an isolated per-course scratch directory (`private/workspaces/<course_id>/`) for full host toolchains (`python3`/PyTorch, `gcc`/`clang`/`gdb`, `cargo`, Docker) when courses outgrow WASM (e.g., Stanford CS336). Never auto-executed from imported courses.
- **In-App AI Film Director (M2):** Blends accurate code-driven layers (Remotion, Manim, Three.js, Nano Banana 3 Native Layered SVGs & 3–6 layer PNG decomposition) with optional cost-confirmed generative video hooks (Wan 3.0 / Kling / local ComfyUI), plus selectable visual style presets (*Vox Editorial*, *3Blue1Brown*, *Medical Atlas*) and a mandatory post-video verification gate.

---

## 5. AI Settings & Cost Economics UX

- **Student-First Simplicity:** Zero Google Cloud Console required for non-technical students. Paste **1 OpenCode Go ($10/mo flat, ~30 top models)** or **OpenRouter** key — tested defaults pre-select automatically. *(Never proxy consumer Google AI Pro / Antigravity OAuth — ToS ban risk.)*
- **Power-User Flexibility:** 7 swappable per-role slots (**Teacher**, **Fast Inline**, **Course Builder / Film Director**, **Image Gen**, **Video Clips**, **Live Voice**, **STT** defaulting to local `$0` `parakeet-tdt-0.6b-v3` with dropdown for multilingual `whisper.cpp` / cloud STT). Supports Anthropic, Google Developer-credited keys (using Google AI Pro's included `$10/mo` credit for ~300–580 Nano Banana 3 diagrams/mo at `$0` extra), OpenCode Go, OpenRouter, and any OpenAI-compatible local endpoint (Ollama, llama.cpp, vLLM, ComfyUI).
- **Visual Clarity:** **🟢 Green / 🟠 Amber / 🔴 Red** subscription-burn lines beside every model + side legend + plain-English `?` tooltips + collapsed **`Advanced`** drawer with **editable system prompts** per role (with *Reset to Default*).
- **Opt-In External Agent Bridge:** Disabled-by-default local **MCP server** so external assistants (like JARVIS) can read/write the learner's Knowledge Graph without coupling private tools into the MIT codebase.

---

## 6. Three-Milestone Roadmap

- **Pre-Code Gate (1 Evening):** Empirical model bake-off (DeepSeek V4.1 Flash / V4 Pro vs. Gemini 4 Neon vs. Claude Opus 5.5) on 1 MIR Cardiology chapter + 1 CS336 lecture.
- **Milestone 1 — Playable Alpha (Adri + MIR Cousin):** Hardened Electron + Core Engine UDS/`MessageChannelMain`, verified SQLite + FSRS + Source-Grounding Gate + `worker_thread` `VACUUM INTO` backups, modular Provider Router + lazy local Parakeet/Whisper STT, Alvar + Strict Socratic + Endless Review/Strengthen + Riddled Margins + Anki/MIR/PDF importers, Apple-simple responsive multi-tab UI + static onboarding, 2D/SVG Nonce-CSP Visualizer Host, opt-in MCP, starter MIR & CS336/Demographics packs.
- **Milestone 2 — The Wow Layer:** Gemini Live Duplex 1 (10-min silence auto-off, Post-Call Extractor), Continuity Camera / Phone-over-Paper Bridge, Unlabelled Presentation Defense, **killable `WebContentsView` Native 3D/CAD/Anatomy Visualizers + Headless Blender (`bpy`) `.glb` Asset Pipeline** (interactive 3D heart w/ cross-section slicing + CAD `.step`/`.glb`), **Two-Tier Interactive Code Lab** (Tier 1 Pyodide + Clang-WASM sandboxed compiler/runner; Tier 2 opt-in native PTY shell), AI Film Director (Nano Banana 3 + Remotion/Manim + style presets), cross-edition PDF calibration, mTLS/Tailscale LAN Engine.
- **Milestone 3 — Public Open-Source Launch:** Signed/notarized cross-OS installers, Plugin SDK docs & templates, Git-based Community Course Sharing Registry, integration of 4-pillar Human Learning Ultra Deep Research & *Learning How to Learn* findings.
