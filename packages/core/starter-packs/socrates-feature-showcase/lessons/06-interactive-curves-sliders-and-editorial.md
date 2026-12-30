---
lesson_uuid: 33333333-3333-4333-8333-333333333406
title: 6. Interactive Curve Editor, Causal Sliders & Editorial Layout
order: 6
concept_ids: [concept-showcase-interactive-visuals]
reading_minutes: 6
---

# 6. Interactive Curve Editor, Causal Sliders & Editorial Layout

This lesson showcases Socrates's **Wave 2 visual & editorial upgrades** — all running 100% deterministically offline with zero external network calls.

## Vertical Editorial Layout ("Long PowerPoint")

Use `{align=right sticky=true}` to pin a reference visual beside your explanatory paragraphs as you scroll, or `{align=center}` for full-width editorial figures.

:::visual{align=right sticky=true title="Editorial Sticky Dock — Quadratic Vertex Shift"}
As $k$ increases from $1 \to 3$ in $y = x^2 + kx + 3$, the vertex $x_v = -\frac{k}{2a}$ shifts leftward from $-0.5$ to $-1.5$ while the y-intercept stays anchored at $(0, 3)$.
:::

Quadratic functions express curvature ($a$), linear slope at the origin ($k$), and vertical offset ($c$) cleanly in closed form:

$$y = a x^2 + k x + c \qquad \text{with vertex at } x_v = -\frac{k}{2a}$$

Notice how this explanatory prose flows cleanly alongside the sticky right-hand summary panel above — just like a scrollable long-form presentation deck [^src:src-showcase-ref:§6 Interactive Curves & Editorial Visuals].

![Socrates Closed Learning Loop — Centered Editorial Figure](visuals/socrates-loop-diagram.svg){align=center}

## Interactive Function Curve Drawer & Live Editor

In the live sandbox below:
- Drag **`k`** from `1` to `3` to watch the parabola shift in real time while a **dashed ghost overlay** preserves your previous state.
- Grab any of the **3 control points** directly on the curve to solve $(a, k, c)$ interactively.
- Toggle **Freehand Draw** to sketch a predicted curve and click **Check Curve Match** to grade your curve deterministically via RMSE.

![Interactive Parabola Curve Editor](visuals/parabola-curve-lab.schema.json)

## Causal Layered-SVG Slider (Congenital Heart Malformation)

The exact same unified `interactive-schema` engine drives multi-stage physiological and engineering state sequences. Slide **VSD defect diameter** from `0 mm` (normal) to `15 mm` (large unrestrictive defect with Eisenmenger shunt reversal) to trace how a structural defect propagates into pulmonary vascular resistance and downstream organ hypoxemia [^src:src-showcase-ref:§6 Interactive Curves & Editorial Visuals].

![Congenital Heart VSD Causal Slider](visuals/vsd-heart-shunt.schema.json)

### Also Try in This Lesson
- Click **`Create Visual Learning Materials`** in the lesson header (renamed from Film Storyboard) to switch between Explainer Clips, Deterministic Diagram Overlays, and Interactive Slider Schemas.
- Ask for a diagram in the right **Riddled Margin** rail (e.g. *"Draw a diagram of the vertex shift"*) to see the **mandatory Confirmation Card** (`Confirm & Generate` / `Cancel`) that saves strictly to non-destructive `lesson_visual_overlays` without ever modifying this lesson's text.
