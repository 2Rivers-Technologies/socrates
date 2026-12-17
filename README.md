# Socrates

**An open-source (MIT), local-first, AI-first desktop learning super-app built so humans can learn fast enough to keep up with AI.**

> *"Simplicity is the ultimate sophistication."* Apple-like clarity on the surface; a relentlessly modular, source-grounded learning engine underneath.

## Why Socrates Exists

AI is massively underused for genuine human learning. Passive summaries and copy-paste chatbots create an *illusion of competence* and make people dumber; static flashcards test surface wording without understanding.

**Socrates** combines the strongest ideas in cognitive science and AI-assisted learning into one cohesive, local-first desktop app that works across **any domain** — computer science, math, engineering, medicine (including high-stakes boards like Spain's **MIR**), economics, philosophy, and languages:

- **Unified Lifelong Knowledge Graph + FSRS Spaced Repetition:** Tracks concepts (`0–5` mastery + cross-course prerequisites), atomic propositions, reasoning chains, and high-confidence misconceptions — backed by an unbypassable **Source-Grounding Gate** so uncited claims can never silently poison spaced review.
- **One-Click "Review / Strengthen":** Pause mid-course anytime and run an endless adaptive review over everything covered so far (adaptive exam, strict Socratic drill, or live voice debrief).
- **Five Integrated Pedagogical Modes:**
  1. **Predict-Teach-Check + Voice-First Thinking Fields** (local `$0` Parakeet/Whisper STT + Confidence Slider — catching high-confidence misconceptions immediately).
  2. **Agent-Generated Rich Lessons** (sticky `TREE` outline reader + interactive visualizers + inline verbatim source citations).
  3. **Strict Socratic Exams & Unlabelled Presentation Defense** (one sharp question at a time, devil's advocate challenges, presenting over unlabelled diagrams/3D models).
  4. **Active-Writing Margin Workspace** (blank-page notes AND inline highlight-to-ask persistent margin threads on every lesson without touching your text).
  5. **Live Multimodal Voice/Vision Tutor** (full-duplex voice + paper camera with live cents meter, **10-minute silence auto-disconnect**, and post-call Knowledge Graph sync).
- **Universal "Tony Stark" Visualizers & AI Film Director (M2):** Sandboxed plugin system for Layered SVGs (with 1-click label stripping), clickable step-by-step diagrams, 3D/CAD `.step`/`.glb` assemblies (360° rotate, hover, explode), and hybrid code + generative explainer videos.
- **Hard Privacy Boundary & Zero Central User-Data Servers:** Shareable Course Cores export cleanly without ever leaking your private notes, recordings, or Knowledge Graph. Atomic `VACUUM INTO` backups save safely to your own Drive/iCloud/Dropbox.
- **Maximally Modular AI & Zero-Token Offline Mode:** 7 swappable per-role provider slots (OpenCode Go, OpenRouter, Gemini, Anthropic, Ollama/llama.cpp/vLLM, local STT) with 🟢/🟠/🔴 burn indicators and a 4-tier fallback chain so hitting a weekly quota cap NEVER locks you out of studying.

## Monorepo Layout

```text
socrates/
├── docs/
│   ├── VISION-AND-PRODUCT.md       # Full product vision, goals, modes, UX & roadmap
│   ├── ARCHITECTURE.md             # Locked v3 Carbon-hardened technical specification
│   ├── CARBON-SIGNOFF-CHECKLIST.md # 12 architectural invariants verified before coding
│   └── NEXT-SESSION-HANDOFF.md     # Exact starting guide for M1 implementation
├── packages/
│   ├── contracts/                  # Shared TS types & RPC / schema contracts
│   ├── core/                       # Local Core Engine (UDS/Named Pipe daemon, SQLite+FTS5, FSRS, Grounding Gate, MCP)
│   ├── providers/                  # Pluggable AI & local STT adapters + 4-tier fallback router
│   ├── pedagogy/                   # Deterministic pedagogical state machines
│   ├── visualizers-sdk/            # Nonce-CSP iframe + killable WebContentsView host & plugins
│   └── media-director/             # M2 AI Film Director storyboard & asset pipeline
└── apps/
    └── desktop/                    # Thin Electron shell (React 19 + Tailwind + Radix + TipTap)
```

## Status

**Scaffolded & Architecture Locked (2026-12-17).**
The SQLite schema (`packages/core/migrations/0001_init.sql`) is live-verified against `sqlite3`. Next up: **Milestone 1 (Playable Alpha)**.

## Quick Verification

```bash
bash packages/core/tests/verify-schema.sh
```

## Licence

MIT — Copyright (c) 2026 TwoRivers Technologies.
