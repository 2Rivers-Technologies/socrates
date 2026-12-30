# Product & Pedagogy Backlog Issues

Tracked follow-ups that are intentionally parked until their trigger condition is met.

---

## Issue #1 — [PARKED] AI Film Director UDR Alignment — Awaiting Live Test

**Status:** Parked — revisit after Adri runs the AI Film Director live.

**Context:** The UDR review flagged several pedagogical and pacing risks in the AI Film
Director storyboard pipeline. These are deferred until a live test confirms the actual
classroom failure modes, so fixes target observed behavior rather than speculation.

**Findings to revisit:**

- **Beat duration cap:** Cap each beat at **8–10s** with an action-advance every beat so
  passive viewing never stalls.
- **Defaults off:** Disable `cinematic-hook` and `png-25d-parallax` as defaults; they add
  decorative motion without reliably advancing understanding.
- **Mandatory checkpoint every beat:** Require a checkpoint (prediction/recall gate) after
  every beat, not only at the end of the video.
- **Replace boilerplate gate distractors:** Generate plausible, misconception-aware
  distractors using `solver-verifier` instead of generic boilerplate options.

**Revisit trigger:** Adri completes a live Film Director run and confirms which findings
reproduce in practice.
