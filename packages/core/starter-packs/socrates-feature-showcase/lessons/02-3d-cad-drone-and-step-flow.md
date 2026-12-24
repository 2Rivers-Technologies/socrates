---
lesson_uuid: 33333333-3333-4333-8333-333333333402
title: 2. 3D CAD Drone Assembly & Interactive Step Diagrams
order: 2
concept_ids: [concept-showcase-cad-3d]
reading_minutes: 5
---

# 2. 3D CAD Drone Assembly & Interactive Step Diagrams

Socrates isn't just for medical anatomy — the same **"Tony Stark Hologram"** 3D visualizer contract handles mechanical/aerospace CAD assemblies alongside step-by-step control-theory diagrams.

## 3D CAD Airframe Assembly (Explode & Cutaway)

In a fixed-wing or multirotor UAV airframe, placing the center of gravity slightly forward of the neutral point ensures positive static pitch stability so nose-up perturbations produce a restoring nose-down aerodynamic moment [^src:src-showcase-ref:§2 CAD & Flight Control].

![Interactive 3D CAD UAV Assembly](visuals/drone-cad-3d.3d.json)

### Things to Test on the 3D CAD Model
- Slide **Explode** from `0%` → `100%` to separate the **6S LiPo Battery (Forward CG)** and **IMU + Flight Controller** out of the carbon airframe core.
- Click individual parts to inspect their engineering role in the header pill.
- Turn on **Cutaway Slice** to inspect internal bay placement without exploding.

## Step-by-Step Closed-Loop PID Flow Diagram

A discrete PID flight-control loop computes attitude error from IMU gyroscope and accelerometer telemetry, combining proportional stiffness, integral steady-state bias removal, and derivative damping at a fixed control frequency [^src:src-showcase-ref:§2 CAD & Flight Control].

![Closed-Loop UAV PID Controller Steps](visuals/flight-control-steps.json)

### Things to Test Here
- Use **Prev / Next Step** on the flow diagram to walk through all 5 stages and watch each governing equation update.
- Click **`Film Storyboard`** → switch preset to **3Blue1Brown** to preview Manim-style math beats and test the opt-in **Cinematic Hook** cost preview toggle.
