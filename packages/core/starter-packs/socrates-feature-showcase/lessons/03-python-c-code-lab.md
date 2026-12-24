---
lesson_uuid: 33333333-3333-4333-8333-333333333403
title: 3. Two-Tier Code Lab — Python, C Compiler & Native Shell
order: 3
concept_ids: [concept-showcase-code-lab]
reading_minutes: 6
---

# 3. Two-Tier Code Lab — Python, C Compiler & Native Shell

This lesson tests Socrates's new **Two-Tier Interactive Code Lab** — combining a zero-install sandboxed runner/compiler (safe for untrusted community courses) with an optional local native shell for power-user toolchains.

## Tier 1 — Python PID Controller Lab (Predict-Before-Run + Unit Tests)

A proportional-integral-derivative controller updates its output by summing the proportional error term, the accumulated integral term scaled by the timestep, and the derivative rate of change of error [^src:src-showcase-ref:§3 Code Semantics].

![Python PID Controller Code Lab](visuals/python-pid-lab.lab.json)

### Things to Test in the Python Lab
1. Type `32 10` in **Predict Output Before Running** and click **Run & Grade** → verify **Prediction Matched ✓** and both visible + hidden test cases pass.
2. Intentionally break the code (e.g. change `kp` or introduce a syntax error) → verify the **Socratic Error Coach** nudges you with a debugging question instead of spoiling the answer.

## Tier 1 & Tier 2 — C Telemetry Lab + Opt-In Local Native Shell

In C, integer division truncates toward zero while sizeof returns the byte width of a type or array at compile time, preventing silent buffer overflows when iterating across fixed-size telemetry buffers [^src:src-showcase-ref:§3 Code Semantics].

![C Telemetry Code Lab](visuals/c-pointers-lab.lab.json)

### Things to Test in the C Lab & Native Shell
1. Run the C program directly in the **Tier 1 Sandbox** (`sum=100 avg=25`), then remove a semicolon to verify C compiler diagnostics + Socratic coaching.
2. Click the **`Native Shell (Opt-In)`** tab inside the Code Lab → enable the local course shell → run a confirmed command like `python3 --version` or `uname -a` inside the isolated per-course scratch workspace (`private/workspaces/<courseId>/`).
