# AGENTS.md — Engineering Handbook for Socrates

Welcome to **Socrates** (`2Rivers-Technologies/socrates`) — an open-source (MIT), local-first, desktop-first AI learning super-app by TwoRivers Technologies.

**Before writing any code, read in order:**
1. `docs/VISION-AND-PRODUCT.md` — Adri's complete thesis, goals, test subjects, UX philosophy, and M1–M3 roadmap.
2. `docs/ARCHITECTURE.md` — The locked v3 Carbon-hardened Technical Architecture & Module Specification.
3. `docs/CARBON-SIGNOFF-CHECKLIST.md` — The 12 non-negotiable engineering traps caught in pre-build review (every PR must keep all 12 green).
4. `docs/NEXT-SESSION-HANDOFF.md` — Exact starting point and current build milestone.

---

## Locked Architectural Invariants (Never Violate)

1. **Pure Learning Efficiency:** Procrastination/Pomodoro features are explicitly out of scope. Focus 100% on active recall, deep understanding, source-grounded mastery, and frictionless review.
2. **Apple-Like Simplicity on Screen 1:** Zero cockpit clutter. Static zero-key onboarding wizard first; Screen 1 shows active courses with `Continue Learning` and `Review / Strengthen`. Hide 7 provider slots, editable system prompts, graph explorer, and MCP controls under `Advanced`.
3. **Decoupled Core Engine (Single SQLite Writer):** Electron owns zero business logic and never opens `knowledge.db` directly. Core Engine runs as a local daemon over a short `0600` Unix Domain Socket (`<tmpdir>/la-<uid>/c.sock`, `<80` bytes) or Windows Named Pipe (current-user DACL), terminated in **Electron Main** (never sandboxed preload). Use `MessageChannelMain` for zero-copy `Transferable` `ArrayBuffer`s and streams.
4. **Hard Privacy Boundary & Safe Backups:** Never write personal state (`knowledge.db`, `margins`, `recordings`, copyrighted PDFs, API keys) into `courses/`. Never store hot SQLite `-wal`/`-shm` inside Google Drive/iCloud/Dropbox — run `VACUUM INTO` inside a Node `worker_thread` to local `.tmp-backup.sqlite`, then async copy + atomic rename.
5. **Unbypassable Source-Grounding Gate:** Every FSRS-scheduled proposition or question must be either `'verified_source'` (backed by `proposition_sources` / `sources` with programmatic contiguous-span `match_score >= 0.85` after Unicode `NFKC` + linebreak de-hyphenation) OR explicitly `'human_confirmed'` (e.g., user-approved Anki import). Never bypass the SQLite `INSERT`/`UPDATE`/retraction/deprecation triggers.
6. **Sandboxed Visualizers:** 2D/SVG plugins use `<iframe sandbox="allow-scripts" srcdoc="...">` with a per-mount 128-bit CSP nonce (`script-src 'nonce-<rand>' 'wasm-unsafe-eval'; connect-src 'none'`). Heavy 3D/WASM (`Three.js` / `occt-import-js`) run in killable Electron `WebContentsView`s — ALWAYS call `port.close()` + `view.webContents.close()` on unmount.
7. **Key Security on Linux/macOS/Windows:** Check `safeStorage.getSelectedStorageBackend()` and **hard-reject `basic_text`** (Chromium `"peanuts"` fallback on Wayland/Hyprland); fall back to Argon2id + AES-256-GCM passphrase vault (`private/secrets.vault.enc`). Pass secrets from Main → Core Engine in-memory over the `0600` pipe only (never `process.env` or CLI args, never Renderer).
8. **Maximally Modular AI + Graceful Degradation:** All 7 AI role slots accept OpenCode Go, OpenRouter, Gemini, Anthropic, OpenAI-compatible/Ollama/vLLM endpoints, and local STT (`parakeet-tdt-0.6b-v3` default, lazy-downloaded w/ progress bar; dropdown for `whisper.cpp` / cloud STT). Never proxy consumer Google AI Pro / Antigravity OAuth (ToS ban risk!). Enforce 4-tier fallback down to **Zero-AI Offline Study Mode**.
9. **Live Voice Safety:** Any live duplex voice tutor (`gemini-live-duplex-1`) MUST show a live cents meter, flush spend every 15s, enforce in-memory `spent_mtd + reserved_in_flight <= monthly_cap_usd`, and **hard auto-disconnect after 10 minutes of silence**.
10. **Strict MIT Hygiene:** Never copy unlicenced code from third-party repos (`learnharness`, `claude.dev`, etc.). Patterns only, clean-room implementation. Never commit private personal/business data into this repository.

---

## Verification Before Any Commit

- Run schema verification after any migration edit: `bash packages/core/tests/verify-schema.sh`
- Run workspace typecheck/tests once packages are wired: `npm test`
- Keep `docs/NEXT-SESSION-HANDOFF.md` and `docs/CARBON-SIGNOFF-CHECKLIST.md` updated as milestones land.
