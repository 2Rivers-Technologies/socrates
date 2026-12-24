# Socrates Plugin SDK & Contributor Guide (MIT)

Socrates is designed to be extended cleanly without compromising its locked security, grounding, or privacy invariants. This guide covers the three extension surfaces:

1. **Visualizer Plugins** (`packages/visualizers-sdk`, starter in `templates/visualizer-plugin/`)
2. **Custom AI Provider Adapters** (`packages/providers`, starter in `templates/provider-plugin/`)
3. **Shareable Course Core Packages & Privacy Lint** (`packages/core` + `registry.lintCourseDir`)

---

## 1. Visualizer Plugins

### Built-In Plugins
| Plugin ID | Runtime Host | Purpose |
| --- | --- | --- |
| `layered-svg` | Sandboxed `<iframe>` (`srcdoc`) | Multi-layer anatomical/technical SVGs with toggleable labels & part highlighting |
| `step-diagram` | Sandboxed `<iframe>` (`srcdoc`) | Interactive node/edge progression diagrams (`viz.setStep`) |
| `three-cad` | Killable `WebContentsView` (or iframe fallback) | 3D/CAD/anatomy viewer with orbit, explode, cutaway slice planes, and animation phase scrubbing |
| `code-lab` | Killable `WebContentsView` / Web Worker | Zero-install sandboxed Python, C/C++, JS, and SQL execution with timeout kill switch |

### Carbon #3 Nonce-CSP Rules (Mandatory)
Every visualizer plugin **must** build its HTML via `buildSandboxedSrcdoc` (from `@socrates/visualizers-sdk`) using a fresh per-mount 128-bit cryptographic nonce (`generateCspNonce()`):

```text
default-src 'none';
script-src 'nonce-<128-bit-rand>' 'wasm-unsafe-eval';
style-src 'unsafe-inline';
img-src data: blob:;
connect-src 'none';
```

- **Never** use `script-src 'self'` on `sandbox="allow-scripts"` null-origin iframes (blocked by Chromium CSP3).
- **Never** include inline event handlers (`onclick="..."`), external CDN scripts, or network requests (`connect-src 'none'`).
- Heavy 3D/WASM plugins (`three-cad`, `code-lab`) running in Electron Main's `VisualizerViewManager` use `WebContentsView` with `{ contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true }`, and **always** call `port1.close()`, `port2.close()`, `removeChildView`, and `view.webContents.close()` on unmount (Carbon #10).

### Zero-Copy `MessageChannelMain` RPC Contract
All host ↔ plugin communication flows over a dedicated `MessagePort` (allowing zero-copy `Transferable` `ArrayBuffer` payloads).

**Host → Plugin (`VisualizerHostToPlugin`):**
- `viz.load`: `{ mimeType, bytes: ArrayBuffer, metadata, theme: 'light' | 'dark' }`
- `viz.toggleLabels`: `{ visible: boolean, partIds?: string[] }` *(Presentation Defense strips all labels)*
- `viz.highlightPart`: `{ partId: string, color?: string, pulse?: boolean }`
- `viz.explode`: `{ factor: number }` *(0.0 – 1.0)*
- `viz.setSlicePlane`: `{ axis: 'x' | 'y' | 'z', position: number, enabled: boolean }`
- `viz.setAnimationPhase`: `{ phase: number, playing: boolean }`
- `viz.setStep`: `{ stepIndex: number }`
- `viz.focusCamera`: `{ targetPartId?: string, preset?: string }`
- `viz.snapshot`: `{ width: number, height: number }`
- `code.run`: `{ language: 'python' | 'c' | 'cpp' | 'sql' | 'javascript', code: string, stdin?: string, predictedOutput?: string, timeoutMs?: number }`

**Plugin → Host (`VisualizerPluginToHost`):**
- `viz.ready`: `{ capabilities: VisualizerCapability[], parts: { id: string; label: string }[] }`
- `viz.partHover`: `{ partId: string | null, label?: string }`
- `viz.partClick`: `{ partId: string, label: string }`
- `viz.stateChanged`: `{ stepIndex?, explodeFactor?, labelsVisible?, slicePosition?, animationPhase? }`
- `code.runResult`: `{ ok, exitCode, stdout, stderr, durationMs, timedOut?, predictionMatched? }`

See `templates/visualizer-plugin/` for a runnable MIT starter template.

---

## 2. Custom AI Provider Adapters

Every LLM backend implements the `LlmAdapter` interface from `@socrates/providers`:

```ts
export interface LlmAdapter {
  readonly providerId: string;
  complete(request: LlmRequest, apiKey?: string): Promise<LlmResponse>;
}
```

### Error Classification (Drives Automatic Fallback)
Throw the typed error classes from `@socrates/providers` so the router responds accurately:
- `QuotaExhaustedError` (HTTP `429` / `402` / billing exhaustion) — triggers immediate fallback to the next tier without blaming the learner's key.
- `ProviderNetworkError` (timeouts, DNS, HTTP `5xx`) — triggers retry/fallback to local or offline tier.
- `ProviderAuthError` (HTTP `401` / `403`) — surfaces an actionable key check in Settings → AI.
- `ProviderBadRequestError` (HTTP `400`) — stops futile retries on malformed requests.

### Traffic-Light Burn Tiers & 4-Tier Fallback
Models in the catalog are annotated with plain-English burn tiers so learners see cost clarity before clicking:
- **🟢 Green (Low Burn / Included / Local):** Local Ollama/vLLM, lightweight fast models, or flat-rate monthly quotas.
- **🟠 Amber (Moderate Burn):** Frontier reasoning models used for Socratic exams and course compilation.
- **🔴 Red (High Burn / Metered):** High-cost video generation or live duplex audio/video (always requires live cents meter + budget gate).

The router enforces a **4-Tier Automatic Fallback** chain:
1. **Tier 1 — Primary Cloud Provider** (session-pinned + 2× Zod schema-repair retries)
2. **Tier 2 — Secondary Cheap Cloud API** (compact structured handoff summary on switch)
3. **Tier 3 — Opt-In Local Model** (Ollama / llama.cpp / vLLM)
4. **Tier 4 — Zero-AI Offline Study Mode** (local FSRS over verified `question_bank`, compiled lessons/visualizers, Riddled notes, and queued local STT)

All parallel dispatches check the in-memory budget reservation gate (`spent_mtd + reserved_in_flight <= monthly_cap_usd`) before firing. See `templates/provider-plugin/` for a clean MIT starter adapter.

---

## 3. Shareable Course Core Packaging & Privacy Lint

A **Shareable Course Core** is a plain, Git-friendly directory (exportable as `.course.zip`) containing zero personal learner data:

```text
my-course-v1/
├── course.json              # course_uuid, slug, schema_version, content_version (semver), lesson_uuid map, license
├── graph.json               # Concept UUIDs, slugs, prerequisites, target mastery levels
├── sources/
│   ├── index.json           # Verified source registry (SHA-256 fast-cache, heading anchors, normalized excerpts)
│   └── refs/                # Optional open-licensed (CC-BY / MIT / public domain) references ONLY
├── lessons/
│   └── 01-intro.md          # YAML frontmatter MUST include immutable `lesson_uuid` + inline citations
├── questions/
│   ├── bank.jsonl           # Pre-baked verified MCQs (powers Zero-AI Offline Study Mode)
│   └── socratic-rubrics.json
└── visuals/                 # Layered SVGs, step-diagrams/*.json, open/procedural .glb/.step 3D assets
```

### Hard Privacy Rules (`registry.lintCourseDir`)
Before publishing or zipping a course directory, run the Core Engine RPC `registry.lintCourseDir({ courseDir })`. It **hard-fails** if any of the following are detected anywhere inside the course directory:
- Personal SQLite state: `knowledge.db`, `*-wal`, `*-shm`, `.tmp-backup.sqlite`
- Personal learner artifacts: `margins/`, `recordings/`, `notes/`, `private/`
- Secret material: `secrets.vault.enc`, `secrets.keychain.enc`, `.env`, API key patterns (`sk-...`, `AIza...`, `GOCSPX-...`)
- Copyrighted user textbooks/PDFs placed outside open-licensed `sources/refs/`
- Missing required manifests (`course.json`, `graph.json`, `sources/index.json`) or lessons missing an immutable `lesson_uuid` in frontmatter.

Keep all personal state strictly inside `<LocalAppData>/private/` and never commit private data to community course repositories.
