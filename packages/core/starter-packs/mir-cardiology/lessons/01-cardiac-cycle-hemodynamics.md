---
lesson_uuid: 11111111-1111-4111-8111-111111111201
title: Cardiac Cycle, Wiggers Diagram & Pressure-Volume Loops
order: 1
concept_ids: [concept-mir-cardiac-cycle, concept-mir-frank-starling]
reading_minutes: 7
---

# Cardiac Cycle, Wiggers Diagram & Pressure-Volume Loops

Understanding ventricular mechanics requires tracking **pressure**, **volume**, and **valve state** simultaneously across systole and diastole.

![Cardiac Chambers & Valves](visuals/cardiac-chambers.svg){align=center}

![Interactive 3D Heart Anatomy](visuals/cardiac-heart-3d.3d.json)

> **Wave 2 Lab Tip:** Open **Telemetry** (left drawer of the 3D Heart) to watch live **ECG Lead II + LV Pressure & Volume (Wiggers)** synchronized to the cardiac beat, or click **Point Quiz** to identify valves directly on the label-stripped heart. In **Review / Strengthen**, MIR Cardiology opens in **MCQ-First + Optional Reasoning Box** mode.

## 1. Isovolumetric Phases & Heart Sounds

:::visual{align=right sticky=true title="Wiggers Phase Checkpoints"}
- **S1:** Mitral & tricuspid AV closure at onset of systole.
- **Isovolumetric Contraction:** LV pressure rises steeply while volume stays fixed at EDV (~120 mL).
- **S2:** Aortic & pulmonic semilunar closure at end-systole (~50 mL ESV).
:::

At the onset of ventricular systole, left ventricular pressure exceeds left atrial pressure, snapping the mitral and tricuspid atrioventricular valves shut and producing the **S1** heart sound [^1]. Immediately thereafter, during **isovolumetric contraction**, ventricular pressure rises steeply while both the mitral and aortic valves remain closed, keeping ventricular volume constant at the end-diastolic volume (EDV) [^2].

Once left ventricular pressure surpasses aortic diastolic pressure, the aortic valve opens and rapid ejection begins. When ventricular pressure falls below aortic pressure at end-systole, closure of the aortic and pulmonic semilunar valves produces the **S2** heart sound [^1].

## 2. Frank-Starling Mechanism & Pressure-Volume Loops

Increased ventricular end-diastolic volume (preload) stretches myocardial sarcomeres, increasing stroke volume up to the physiological plateau via the **Frank-Starling mechanism** [^3].

- **Aortic stenosis** increases afterload and peak systolic pressure while narrowing stroke volume.
- **Acute mitral regurgitation** eliminates true isovolumetric contraction because blood escapes into the low-pressure left atrium as soon as systole begins.

## 3. Congenital Septal Defect Cascade (Interactive Causal Slider)

Drag the defect diameter slider from `0 mm` to `15 mm` to trace how an anatomical shunt elevates pulmonary vascular resistance and eventually reverses flow (Eisenmenger syndrome):

![VSD Hemodynamic Severity Causal Slider](visuals/vsd-causal-slider.schema.json)

---
[^1]: `src-mir-cardio-ref` · §1 Cardiac Cycle (S1/S2 valve closure).
[^2]: `src-mir-cardio-ref` · §1 Cardiac Cycle (Isovolumetric contraction).
[^3]: `src-mir-cardio-ref` · §1 Frank-Starling (EDV & stroke volume).
