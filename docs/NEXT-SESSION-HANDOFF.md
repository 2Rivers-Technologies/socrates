# Next Session Handoff — Socrates (UDR Audit + M3.5 Wave 1 Shipped · Wave 2 Full Spec Locked)

**Date:** 2026-12-30 · **Branch:** `main` · **Current HEAD (Wave 1):** `850b46b` (plus this handoff commit)  
**Verification Snapshot:** `verify:schema` PASS · `typecheck` (7/7 workspaces) PASS · `npm test` **19/19 suites, 164/164 tests PASS** (+56 new tests) · `npm run build` PASS.

---

## 1. Guiding Engineering Rule (Locked by Adri, 2026-12-30)

> **Build deterministically (no AI) wherever it works equally well without AI**, so offline mode stays first-class. In-app LLMs are not as smart as a full external harness — save smart agentic control for **opt-in MCP / external harnesses** (like JARVIS) or explicit AI-assisted authoring tasks where AI clearly wins.

> **Do not postpone approved features to "V2/V3" unnecessarily** — spawn parallel agents and build Wave 2 cleanly and properly from the start.

---

## 2. What Shipped Today — M3.5 Wave 1 (`850b46b`)

Delivered via 5 parallel disjoint workers (`~8,066` lines added, 0 conflicts, 164/164 tests green):

1. **`#1` Phase-1 Worked → Faded Examples:** `packages/pedagogy/src/alvar.ts` (`WORKED_EXAMPLE`, `FADED_EXAMPLE`, `resolveInitialAlvarState`, `completeFadedStep`) + `StudySessionView.tsx` worked→faded flow before `PREDICT` for novices (`mastery_level < 2`).
2. **`#2` 2-Button Socratic Novice Gate:** `packages/pedagogy/src/socratic.ts` (`evaluateSocraticNoviceGate`) + `StudySessionView.tsx` calm alert banner with **"Continue Either Way"** (for experienced users) and **"Learn the Basics / Back"**.
3. **`#3` User-Selectable Daily Review Target + Soft Retention Warnings:** `packages/core/migrations/0002_pedagogy_udr.sql`, `packages/core/src/fsrs/scheduler.ts`, `ReviewStrengthenView.tsx` — user picks `20 / 50 / 100 / Custom` (zero hard blocking) with soft memory-retention / retroactive-interference warnings past `>50` and `>100` reviews/day (**zero burnout wording**).
4. **`#4` Successive Relearning (3 Spaced Sessions):** `0002_pedagogy_udr.sql` + `scheduler.ts` + `ReviewStrengthenView.tsx` 3-dot consolidation progress (requires 3 spaced `>=12h` correct retrievals before marking consolidated).
5. **`#6` Live `confidence_bias` Calibration Tally & Delayed Cue-Only JOLs:** `scheduler.ts` (`getCalibrationSummary`, `recordDelayedJol`) + `ReviewStrengthenView.tsx` live predicted-vs-actual calibration pill + delayed JOL slider on factual cards.
6. **`#7` Riddled Margin Predict-First Gate:** `MarginRail.tsx` 5-word prediction input (default ON) + 1-click **"Quick Lookup (skip)"** bypass.
7. **`#9` AI Film Director UDR Fixes Parked:** Logged in `docs/BACKLOG-ISSUES.md` awaiting Adri's live test of Film Director.
8. **`#10b` Inline 2D Diagrams + Native Offline LaTeX MathML + Tables + Multi-Alphabet Writing Surfaces:**
   - `apps/desktop/src/renderer/src/lib/latex-math.tsx` (zero-dependency offline LaTeX → native Chromium MathML)
   - `apps/desktop/src/renderer/src/lib/markdown.tsx` (inline `$...$`, block `$$...$$`, Markdown tables, `dir="auto"`)
   - `apps/desktop/src/renderer/src/lib/writing-surface.tsx` (`MathUnicodeToolbar` + `RichStudyTextarea` for math, Greek, Ukrainian Cyrillic, Spanish accents, RTL/LTR) wired into `RiddledNotesView.tsx`
   - `VisualizerFrame.tsx` renders `layered-svg` & `step-diagram` cleanly inline on the lesson page (subtle outline, zoom `-`/`+`/reset, fullscreen) while keeping `three-cad` 3D renders in their studio sub-screen.
9. **`#11` Deterministic Neuro-Symbolic Turn Grader:** `packages/core/src/grading/neuro-symbolic-grader.ts` wired into `packages/core/src/rpc/router.ts` (`#submitStudyTurn`) — safe recursive-descent algebraic/numeric/LaTeX/unit equivalence verifier + Code Lab test hook + Unicode polarity-inversion rubric checker (binding ground truth before LLM coaching).
10. **`#13` Origin/Book/Confidence-Gated Blind MCQ Solver:** `packages/pedagogy/src/solver-verifier.ts` bypasses blind solver for `official_key`, `textbook_source`, and `upstreamConfidence >= 0.85`.

---

## 3. Complete Locked Decisions Ledger (All 20 UDR Items + 10 New Features)

### A. Remaining UDR Decisions Locked for Wave 2

| ID | Decision | Exact Spec |
|---|---|---|
| **`#5`** | **YES to 1 & 3, NO to 2** | Build **Weekly Milestone Contracts** (user-set weekly target + clean progress bar) and **Specific Post-Session Verbal Praise** (citing real repaired misconceptions/progress). **Skip** If-Then Plan box. |
| **`#8`** | **KEEP First-Class** | Keep **Full-Duplex Voice** (`LiveDuplexManager`) as a first-class immersive mode — do NOT demote to push-to-talk only. |
| **`#9`** | **PARKED** | Film Director beat-length / filler / distractor fixes stay in `docs/BACKLOG-ISSUES.md` until Adri tests Film Director live. |
| **`#12`** | **BUILD (Cross-Model Same-Smartness+)** | Add **cross-model sycophancy audit** on sampled grading/feedback turns using a different model family of **equal or higher capability** on the user's configured key (OpenCode Go / OpenRouter) when available; fall back to a separate adversarial session if only 1 model is configured. |
| **`#14`** | **BUILD** | Add **Elaborated Retrieval** (`"Why / Apply"` transfer prompts) automatically after a card passes `reps >= 2`. |
| **`#15`** | **BUILD (Programmatic Adaptation)** | **NOT** a separate mode and **NEVER** withhold lessons! Programmatically adapt exam/review questions based on elapsed time since last lesson/exam/practice (`1 wk / 1 mo / 6 mo` → automatically pull unseen exam-style transfer items with zero hints/AI and track delayed unassisted accuracy). |
| **`#16`** | **BUILD & TEST** | **Completed Courses** button in top-right of Dashboard → per completed course show **`Theory`** (reference wiki) + **`Maintenance Exam`**. Wire **KG Implicit Reinforcement** (`requires` edges auto-credit stability of prerequisites actively exercised in newer courses so redundant drills are skipped). Show quiet **`Completed · N fading`** pill/notification *only* when unreinforced concepts drop below ~80% retrievability. |
| **`#17`** | **BUILD REAL DKT NOW** | Build proper per-vertical **Deep Knowledge Tracing (DKT)** from the start (no half-baked placeholder): sequence-level latent mastery model tracking cross-concept probability per course vertical over `review_logs` + prerequisite graph, predicting weak/fading untested concepts alongside FSRS-6. |
| **`#18`** | **BUILD NOW** | Build **LLM Text-to-Model (TTM) Course Authoring Studio**: ingest PDFs/notes/course files → AI drafts structured course pack (propositions, DAG, worked examples, cited MCQs with verified spans) → human visual review/edit/approve (`50–70%` faster). |
| **`#19`** | **REMOVE SLEEP GATE** | Remove the artificial 12-hour sleep-gate hold (`heuristics.ts` / `scheduler.ts`). Let learners learn a topic completely in one go without gating promotion on sleep; rely on FSRS + delayed testing + 3-session consolidation over time instead. |
| **`#20a`** | **BUILD (Deterministic Phase Variable)** | Make `tutor_reasoning` phase-aware via a **deterministic phase variable** (`novice_worked` vs `guided_practice` vs `strict_socratic`) computed from `mastery_level` / mode in code (zero AI needed to switch phase) so offline mode and in-app AI both behave cleanly. |
| **`#20b`** | **BUILD (AI/MCP + Copyable Prompt CSV)** | Do NOT overengineer a fragile CSV parser. Support syllabus/schedule import via: (1) opt-in **MCP** / in-app AI, AND (2) a simple standardized CSV template paired with a **1-click copyable prompt** the user can paste into their browser AI to convert any syllabus/schedule into the exact CSV format. |

---

### B. Adri's 10 New Product Features Locked for Wave 2

1. **Interactive Function Curve Drawer & Editor:** Plot, draw, and live-edit curves from math functions (e.g. $y = ax^2 + bx + c$), drag parameters/control points, show ghost overlays of prior state, and support curve-matching exercises.
2. **Modular Left-Side Synced 3D Telemetry Panel:** Collapsible panel on the **left** of the 3D viewer (settings stay on the right), driven by the same `animationPhase` (`0 → 1`) clock via a modular `TelemetryChannel[]` contract in `.3d.json`. Ship built-in synced presets immediately:
   - **3D Heart:** Synced **ECG + Left Ventricular Pressure/Volume (Wiggers)** curve locked to cardiac beat phase.
   - **3D Drone (Wind Gust):** Synced **Wing G-Force / Lift / Pitch-Torque** curve locked to gust phase.
3. **3D "Point to the Part" Interactive Questions:** New question type `3d_point_identify` leveraging `three-cad` raycasting + label-stripping — prompt asks learner to click a specific anatomical structure or CAD component directly on the 3D model → deterministic grading → FSRS-6.
4. **Exam-Matched Question Types (MIR MCQ-First + Optional Reasoning Box):** Course-level default question format (`mcq_primary` vs `mixed`). For **MIR**, primary question is always the official-style MCQ test with an **optional** reasoning box underneath (never forcing essays); full mix (written, code, curve, 3D-click, MCQ) for other domains.
5. **Course as a User Folder (`Course Files` Tab):** Per-course `private/course-files/<course_id>/` directory (stays strictly inside `private/` — Carbon privacy boundary preserved on export) to host/display arbitrary user uploads (PDFs, images, slides, notes, `.glb`/`.step`) + 1-click **"Index into Course Sources"** feeding grounding & TTM Course Authoring.
6. **Vertical Editorial Lesson Layout ("Long PowerPoint"):** Markdown layout directives `{align=center}` and `{align=right sticky=true}` so images, videos, and interactive schemas sit centered in the flow OR sticky-docked right beside the paragraphs explaining them.
7. **Interactive Slider Schemas (`interactive-schema` Plugin):** Unified slider-driven visual plugin supporting both:
   - Math function parameter sliders (e.g. $x^2 + kx + 3$ as $k: 1 \to 3$, watching the parabola shift live)
   - Multi-frame / layered-SVG causal state sequences (e.g. congenital heart malformation severity → blood shunting → downstream organ effects).
8. **"Create Visual Learning Materials" + Confirmation-Gated Ask-AI Visual Insertion (Zero Text Mutation):**
   - Rename **"Film Storyboard"** → **"Create Visual Learning Materials"** (diagrams, interactive slider schemas, short explainer clips).
   - Integrate into **Ask AI / Explain in Context**: asking for an image/visual returns a **mandatory Confirmation Card** (`Confirm & Generate` / `Cancel` + cost preview) so AI never creates visuals unprompted.
   - Confirmed visuals save to a separate **`lesson_visual_overlays`** SQLite table anchored to the paragraph — **canonical lesson Markdown text is NEVER mutated by AI**.
9. **Standalone "Learning Patterns" Analyzer Tab:** Dedicated top-level tab analyzing `review_logs`, FSRS stability, error types, confidence bias, modality ROI, and time-of-day retention → exports `learner-profile-summary.json` consumed by future Course Authoring runs.
10. **Cognitive-Profile Personalization + Psychiatric IQ Report Import:**
    - Import psychiatric IQ evaluations (WAIS/WISC/subtest batteries) strictly into `private/cognitive_profile.json` (never exported).
    - **Science guard:** Do NOT personalize on debunked VARK ("visual vs auditory") labels. Map real psychometric dimensions — **Working Memory (WMI)** (chunk size & novel-element cap), **Processing Speed (PSI)** (hint delay / pacing), **Verbal (VCI) vs. Fluid/Perceptual (FRI/PRI)** (concrete-visual-first vs verbal-first entry ramp), and asymmetries — as **Day-1 Bayesian priors** progressively overridden by real observed behavioral patterns from `review_logs`.

---

## 4. Ready-to-Dispatch Wave 2 Parallel Swarm Blueprint

Next session can launch **8 disjoint parallel `jarvis-delegate` workers** (`--labels dev --cwd /tmp/socrates-test/socrates --no-apply`) immediately:

| Worker | Scope | Disjoint File Ownership |
|---|---|---|
| **W2-A (Core DB & Mastery)** | `#19` remove 12h sleep gate · `#14` elaborated retrieval (`reps >= 2`) · `#15` programmatic delayed-exam adaptation · `#16` KG implicit prerequisite credit + fading query · `#5` milestone contracts + verbal praise data · `#8-overlay` `lesson_visual_overlays` table | `packages/core/migrations/0003_wave2.sql`, `packages/pedagogy/src/heuristics.ts`, `packages/core/src/fsrs/scheduler.ts`, `packages/core/src/graph/kg-reinforcement.ts` |
| **W2-B (Real DKT Engine)** | `#17` Per-vertical Deep Knowledge Tracing (local neural/recurrent DKT in pure TS / ONNX-ready with online SGD training on `review_logs` + prerequisite graph embeddings + cross-skill prediction API) | `packages/core/src/dkt/` (NEW), `packages/core/tests/dkt.test.ts` |
| **W2-C (AI Authoring, Sycophancy & Prompts)** | `#12` cross-model equal/higher-tier sycophancy audit · `#18` LLM TTM Course Authoring compiler · `#20a` deterministic phase variable in prompts · `#20b` syllabus CSV + copyable web-AI prompt | `packages/providers/src/defaults.ts`, `packages/providers/src/sycophancy-audit.ts`, `packages/core/src/authoring/ttm-builder.ts`, `packages/core/src/importers/syllabus-importer.ts` |
| **W2-D (Course Files, Learning Patterns & IQ Profile)** | New `#5` Course Files service (`private/course-files/<id>/`) · New `#9` Learning Patterns analytics engine · New `#10` Psychiatric IQ Report parser & Bayesian cognitive-profile merger | `packages/core/src/files/course-files.ts`, `packages/core/src/analytics/learning-patterns.ts`, `packages/core/src/analytics/cognitive-profile.ts` |
| **W2-E (3D Left Telemetry + 3D Point-to-Part)** | New `#2` modular left-side synced telemetry drawer (`TelemetryChannel[]`, Heart ECG/Wiggers, Drone Wing G-Force) · New `#3` `3d_point_identify` interactive quiz engine | `packages/visualizers-sdk/src/plugins/three-telemetry.ts`, `packages/visualizers-sdk/src/runtime/`, `apps/desktop/src/renderer/src/components/VisualizerFrame.tsx`, starter `.3d.json` packs |
| **W2-F (Function Curve Editor + Interactive Slider Schemas)** | New `#1` Interactive Function Curve Drawer/Editor + New `#7` unified `interactive-schema` slider plugin (math curves + layered SVG causal states like heart malformation) | `packages/visualizers-sdk/src/plugins/interactive-schema.ts`, `apps/desktop/src/renderer/src/components/InteractiveSchemaPanel.tsx` |
| **W2-G (Lesson Layout + Confirm-Gated Visual Creation + MIR MCQ-First)** | New `#6` `{align=center}` & `{align=right sticky=true}` PowerPoint-style lesson layout · New `#8` rename Film Storyboard → *"Create Visual Learning Materials"* + Ask-AI Confirmation Card + non-destructive overlay rendering · New `#4` course-default MIR MCQ-first + optional reasoning box | `apps/desktop/src/renderer/src/lib/markdown.tsx`, `LessonWorkspace.tsx`, `MarginRail.tsx`, `FilmDirectorModal.tsx`, `ReviewStrengthenView.tsx` |
| **W2-H (Dashboard Completed Tab, Milestones, Patterns, Course Files & TTM UI)** | `#5` Weekly Milestone Contract + Verbal Praise UI · `#16` top-right `Completed · N fading` tab (`Theory` + `Maintenance Exam`) · New `#5` Course Files tab · New `#9/#10` Learning Patterns + IQ Import tab · `#18/#20b` TTM Authoring & Syllabus Prompt modal | `DashboardShell.tsx`, `CompletedCoursesView.tsx`, `LearningPatternsView.tsx`, `CourseFilesTab.tsx`, `CourseAuthoringModal.tsx` |

*(Plus final glue pass wiring RPC handlers in `packages/contracts` + `packages/core/src/rpc/router.ts`, updating `RichStudyTextarea` across `StudySessionView` & `ReviewStrengthenView`, and running `verify:schema && typecheck && npm test && build`.)*

---

## 5. Reference Links
- **4-Page UDR vs. Socrates Audit PDF:** `<internal-workspace>/projects/systems-tools/learning-app/socrates-vs-udr-audit-2026-12-30.pdf` (also in Mac `Downloads/<audit-report.pdf>`)
- **UDR Run:** `<research-runs>/runs/2026-12-17-human-learning-science-history-ai/` (`synthesis.md`, `graph.db` — 716 claims, 569 archived sources)
- **Parked Film Director Issue:** `~/socrates/docs/BACKLOG-ISSUES.md`
