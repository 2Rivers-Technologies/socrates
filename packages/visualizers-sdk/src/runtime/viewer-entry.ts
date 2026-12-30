import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { createProceduralTextureSet, createStudioEnvironment } from './textures.js';
import { buildAnatomicalHeartScene } from './models/anatomical-heart.js';
import { buildUavCadScene } from './models/uav-cad.js';
import { buildFourStrokeEngineScene } from './models/four-stroke-engine.js';
import type {
  BackdropTheme,
  BuiltScene,
  ManagedPart,
  RenderMode,
  ScenePayload,
  SliceAxis,
} from './types.js';

(function bootSocrates3DStudio(): void {
  'use strict';

  const rootEl = document.getElementById('viz-root') as HTMLElement;
  const stageEl = document.getElementById('viz-stage') as HTMLElement;
  const pinsLayerEl = document.getElementById('viz-pins') as HTMLElement;
  const leaderSvgEl = document.getElementById('viz-leaders') as unknown as SVGSVGElement;
  const titleEl = document.getElementById('viz-title') as HTMLElement;
  const subtitleEl = document.getElementById('viz-subtitle') as HTMLElement;
  const statusEl = document.getElementById('viz-status') as HTMLElement;
  const inspectorEl = document.getElementById('viz-inspector') as HTMLElement;
  const inspectorTitleEl = document.getElementById('viz-inspector-title') as HTMLElement;
  const inspectorDescEl = document.getElementById('viz-inspector-desc') as HTMLElement;
  const inspectorDotEl = document.getElementById('viz-inspector-dot') as HTMLElement;
  const inspectorCloseBtn = document.getElementById('viz-inspector-close') as HTMLButtonElement;
  const inspectorIsolateBtn = document.getElementById('viz-inspector-isolate') as HTMLButtonElement;
  const inspectorFocusBtn = document.getElementById('viz-inspector-focus') as HTMLButtonElement;

  let channel: MessagePort | null = null;
  function send(message: Record<string, unknown>): void {
    if (channel) {
      channel.postMessage(message);
    } else if (window.parent && window.parent !== window) {
      window.parent.postMessage(message, '*');
    }
  }

  // Hardware-accelerated WebGL2 PBR Renderer
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      stencil: true,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: true,
    });
  } catch (err) {
    statusEl.textContent = `WebGL unavailable: ${err instanceof Error ? err.message : String(err)}`;
    return;
  }

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2.5));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.localClippingEnabled = true;

  const canvas = renderer.domElement;
  canvas.id = 'viz-canvas';
  canvas.setAttribute('aria-label', 'Interactive 3D Studio Viewer');
  stageEl.appendChild(canvas);

  // Scene, Camera & Multi-Softbox Studio IBL Environment
  const scene = new THREE.Scene();
  const studioEnv = createStudioEnvironment(renderer);
  scene.environment = studioEnv;
  scene.environmentIntensity = 0.92;

  const camera = new THREE.PerspectiveCamera(38, 16 / 10, 0.05, 80);
  camera.position.set(0.35, 0.34, 4.78);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.065;
  controls.rotateSpeed = 0.72;
  controls.zoomSpeed = 0.85;
  controls.panSpeed = 0.75;
  controls.minDistance = 1.1;
  controls.maxDistance = 12.0;

  // Selective HDR Bloom Post-Processing (4x MSAA HalfFloat render target — razor sharp!)
  let composer: EffectComposer | null = null;
  let bloomPass: UnrealBloomPass | null = null;
  try {
    const rt = new THREE.WebGLRenderTarget(640, 480, {
      type: THREE.HalfFloatType,
      samples: 4,
    });
    composer = new EffectComposer(renderer, rt);
    const renderPass = new RenderPass(scene, camera);
    renderPass.clearAlpha = 0;
    // Selective HDR-only bloom: threshold 1.38 ensures matte/metallic PBR reflections stay crisp
    // while genuine emissive sources (spark ignition, combustion, avionics LEDs) softly halo.
    bloomPass = new UnrealBloomPass(new THREE.Vector2(640, 480), 0.16, 0.36, 1.38);
    const outputPass = new OutputPass();
    composer.addPass(renderPass);
    composer.addPass(bloomPass);
    composer.addPass(outputPass);
  } catch {
    composer = null;
  }

  // Three-Point Studio Lighting + Warm Subsurface Tissue Backlight + Contact Shadows
  const hemiLight = new THREE.HemisphereLight(0xdce9ff, 0x262133, 0.65);
  scene.add(hemiLight);

  const keyLight = new THREE.DirectionalLight(0xfff7ee, 2.35);
  keyLight.position.set(4.5, 6.4, 5.2);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(2048, 2048);
  keyLight.shadow.camera.near = 0.5;
  keyLight.shadow.camera.far = 20;
  keyLight.shadow.camera.left = -3.6;
  keyLight.shadow.camera.right = 3.6;
  keyLight.shadow.camera.top = 3.6;
  keyLight.shadow.camera.bottom = -3.6;
  keyLight.shadow.bias = -0.0004;
  keyLight.shadow.normalBias = 0.015;
  scene.add(keyLight);

  const rimLight = new THREE.DirectionalLight(0x74beff, 1.42);
  rimLight.position.set(-5.4, 2.6, -4.6);
  scene.add(rimLight);

  const warmFill = new THREE.DirectionalLight(0xffb59a, 0.72);
  warmFill.position.set(4.0, -2.0, -3.6);
  scene.add(warmFill);

  // Subtle warm subsurface backlight for organic living tissue (Heart)
  const subsurfaceLight = new THREE.PointLight(0xff4252, 0, 5.2, 1.6);
  subsurfaceLight.position.set(0.15, -0.15, -1.65);
  scene.add(subsurfaceLight);

  // Procedural offline PBR textures + Sobel normal maps
  const textures = createProceduralTextureSet();

  // Studio Pedestal Floor (subtle engineering reference ring + soft contact shadow)
  const floorGroup = new THREE.Group();
  floorGroup.position.y = -1.48;
  const shadowFloor = new THREE.Mesh(
    new THREE.CircleGeometry(4.4, 64),
    new THREE.ShadowMaterial({ opacity: 0.30 }),
  );
  shadowFloor.rotation.x = -Math.PI / 2;
  shadowFloor.receiveShadow = true;

  const pedestalMat = new THREE.MeshBasicMaterial({
    map: textures.studioFloorMap,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
  });
  const pedestalGrid = new THREE.Mesh(new THREE.PlaneGeometry(5.6, 5.6), pedestalMat);
  pedestalGrid.rotation.x = -Math.PI / 2;
  pedestalGrid.position.y = -0.003;
  floorGroup.add(shadowFloor, pedestalGrid);
  scene.add(floorGroup);

  // Subtle hairline glowing cutaway reticle ring (visible when Cutaway is enabled)
  const slicePlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 100);
  const activeClipPlanes: THREE.Plane[] = [slicePlane];

  const sliceGuideGroup = new THREE.Group();
  const sliceRing = new THREE.Mesh(
    new THREE.RingGeometry(1.36, 1.376, 96),
    new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.44,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
  );
  const sliceDisc = new THREE.Mesh(
    new THREE.CircleGeometry(1.36, 72),
    new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.024,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
  );
  sliceGuideGroup.add(sliceRing, sliceDisc);
  sliceGuideGroup.visible = false;
  scene.add(sliceGuideGroup);

  // Viewer State
  let currentBuilt: BuiltScene | null = null;
  let pickableMeshes: THREE.Mesh[] = [];
  let labelsVisible = true;
  let explodeFactor = 0;
  let targetExplodeFactor = 0;
  let sliceState: { axis: SliceAxis; position: number; enabled: boolean } = {
    axis: 'z',
    position: 0,
    enabled: false,
  };
  let animPhase = 0;
  let animPlaying = true;
  let renderMode: RenderMode = 'studio';
  let backdropTheme: BackdropTheme =
    rootEl.dataset.theme === 'light' ? 'light' : 'dark';
  let selectedPartId: string | null = null;
  let hoveredPartId: string | null = null;
  let isolatedPartId: string | null = null;
  let highlightedPartId: string | null = null;
  let highlightColor = '#38bdf8';
  let highlightPulse = false;
  /** Multi-part quiz highlights (clicked red + target amber on misses, both green on hits). */
  const quizHighlights = new Map<string, { color: string; pulse: boolean }>();
  let lastPhaseBroadcastMs = 0;
  const PHASE_BROADCAST_INTERVAL_MS = 50;

  // Track which materials are naturally self-emissive (LEDs, combustion plasma, spark orbs)
  // so hover highlighting never overwrites their natural emissive glow!
  const selfEmissiveMats = new WeakSet<THREE.Material>();

  let cameraTween: {
    startPos: THREE.Vector3;
    endPos: THREE.Vector3;
    startTarget: THREE.Vector3;
    endTarget: THREE.Vector3;
    t: number;
  } | null = null;

  const xrayOuterMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0x67b8ff),
    emissive: new THREE.Color(0x0c345c),
    emissiveIntensity: 0.45,
    roughness: 0.14,
    metalness: 0.08,
    transparent: true,
    opacity: 0.18,
    depthWrite: false,
    side: THREE.DoubleSide,
    clippingPlanes: activeClipPlanes,
  });

  const ghostDimmedMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0x8a95a8),
    roughness: 0.35,
    metalness: 0.05,
    transparent: true,
    opacity: 0.10,
    depthWrite: false,
    side: THREE.DoubleSide,
    clippingPlanes: activeClipPlanes,
  });

  const wireLineMat = new THREE.LineBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.36,
  });

  const pinElements = new Map<string, HTMLButtonElement>();
  const leaderLines = new Map<string, SVGLineElement>();
  const leaderDots = new Map<string, SVGCircleElement>();

  function applyBackdrop(theme: BackdropTheme): void {
    backdropTheme = theme;
    rootEl.dataset.theme = theme;
    if (theme === 'light') {
      hemiLight.intensity = 0.96;
      shadowFloor.material.opacity = 0.18;
      pedestalMat.opacity = 0.38;
      scene.environmentIntensity = 1.05;
      if (bloomPass) bloomPass.strength = 0.08;
    } else {
      hemiLight.intensity = 0.65;
      shadowFloor.material.opacity = 0.32;
      pedestalMat.opacity = 0.72;
      scene.environmentIntensity = 0.92;
      if (bloomPass) bloomPass.strength = 0.16;
    }
  }

  function updateSlicePlane(): void {
    if (!sliceState.enabled) {
      slicePlane.constant = 100;
      sliceGuideGroup.visible = false;
      return;
    }
    const radius = currentBuilt?.sliceRadius ?? 1.45;
    const worldPos = sliceState.position * radius;
    if (sliceState.axis === 'x') {
      slicePlane.normal.set(-1, 0, 0);
      sliceGuideGroup.rotation.set(0, Math.PI / 2, 0);
      sliceGuideGroup.position.set(worldPos, 0, 0);
    } else if (sliceState.axis === 'y') {
      slicePlane.normal.set(0, -1, 0);
      sliceGuideGroup.rotation.set(Math.PI / 2, 0, 0);
      sliceGuideGroup.position.set(0, worldPos, 0);
    } else {
      slicePlane.normal.set(0, 0, -1);
      sliceGuideGroup.rotation.set(0, 0, 0);
      sliceGuideGroup.position.set(0, 0, worldPos);
    }
    slicePlane.constant = worldPos;
    const guideScale = Math.max(0.85, radius / 1.35);
    sliceGuideGroup.scale.setScalar(guideScale);
    sliceGuideGroup.visible = true;
  }

  function rebuildPickableMeshes(): void {
    pickableMeshes = [];
    if (!currentBuilt) return;
    for (const part of currentBuilt.parts) {
      if (isolatedPartId !== null && isolatedPartId !== part.id) continue;
      for (const mesh of part.meshes) {
        if (mesh.visible) {
          mesh.userData.partId = part.id;
          mesh.userData.isInterior = part.interior;
          pickableMeshes.push(mesh);
        }
      }
    }
  }

  /**
   * Guarantees every mesh in every ManagedPart owns a unique material instance
   * (fixes cross-part hover contamination when parts share base materials).
   */
  function ensureUniquePartMaterials(built: BuiltScene): void {
    const seen = new Set<THREE.Material>();
    for (const part of built.parts) {
      for (const mesh of part.meshes) {
        const orig = part.originalMaterials.get(mesh) ?? mesh.material;
        const cloneIfShared = (m: THREE.Material): THREE.Material => {
          const isNaturallyEmissive =
            'emissiveIntensity' in m &&
            typeof (m as THREE.MeshStandardMaterial).emissiveIntensity === 'number' &&
            (m as THREE.MeshStandardMaterial).emissiveIntensity > 0.1;
          const isTransparentPlasma = m.transparent && !m.depthWrite;
          if (isNaturallyEmissive || isTransparentPlasma) {
            selfEmissiveMats.add(m);
            seen.add(m);
            return m;
          }
          if (seen.has(m)) {
            const copy = m.clone();
            seen.add(copy);
            return copy;
          }
          seen.add(m);
          return m;
        };
        if (Array.isArray(orig)) {
          const next = orig.map(cloneIfShared);
          mesh.material = next;
          part.originalMaterials.set(mesh, next);
        } else if (orig) {
          const next = cloneIfShared(orig);
          mesh.material = next;
          part.originalMaterials.set(mesh, next);
        }
      }
    }
  }

  function updateMaterialsForMode(): void {
    if (!currentBuilt) return;
    for (const part of currentBuilt.parts) {
      const isIsolatedOther = isolatedPartId !== null && isolatedPartId !== part.id;
      const useXrayShell = renderMode === 'xray' && !part.interior && isolatedPartId !== part.id;

      for (const mesh of part.meshes) {
        const orig = part.originalMaterials.get(mesh);
        if (!orig) continue;
        if (isIsolatedOther) {
          mesh.material = ghostDimmedMat;
          mesh.castShadow = false;
        } else if (useXrayShell) {
          mesh.material = xrayOuterMat;
          mesh.castShadow = false;
        } else {
          mesh.material = orig;
          mesh.castShadow = true;
        }
      }

      if (renderMode === 'wireframe') {
        if (part.wireOverlays.length === 0) {
          for (const mesh of part.meshes) {
            const edges = new THREE.EdgesGeometry(mesh.geometry, 26);
            const segs = new THREE.LineSegments(edges, wireLineMat);
            mesh.add(segs);
            part.wireOverlays.push(segs);
          }
        }
        for (const w of part.wireOverlays) w.visible = !isIsolatedOther;
      } else {
        for (const w of part.wireOverlays) w.visible = false;
      }
    }
    rebuildPickableMeshes();
  }

  function refreshInspectorCard(): void {
    if (!currentBuilt || !selectedPartId) {
      inspectorEl.classList.add('hidden');
      return;
    }
    const part = currentBuilt.parts.find((p) => p.id === selectedPartId);
    if (!part) {
      inspectorEl.classList.add('hidden');
      return;
    }
    inspectorTitleEl.textContent = part.label;
    inspectorDescEl.textContent =
      part.description || 'Click Focus to frame this component or Isolate to view it unobstructed.';
    inspectorDotEl.style.backgroundColor = part.color;
    inspectorIsolateBtn.textContent =
      isolatedPartId === part.id ? 'Show All' : 'Isolate';
    inspectorEl.classList.remove('hidden');
  }

  function clearPins(): void {
    pinsLayerEl.innerHTML = '';
    while (leaderSvgEl.firstChild) leaderSvgEl.removeChild(leaderSvgEl.firstChild);
    pinElements.clear();
    leaderLines.clear();
    leaderDots.clear();
  }

  function buildPins(): void {
    clearPins();
    if (!currentBuilt) return;
    const ns = 'http://www.w3.org/2000/svg';
    for (const part of currentBuilt.parts) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'viz-pin';
      btn.dataset.partId = part.id;
      const dot = document.createElement('span');
      dot.className = 'viz-pin-dot';
      dot.style.backgroundColor = part.color;
      const txt = document.createElement('span');
      txt.textContent = part.label;
      btn.appendChild(dot);
      btn.appendChild(txt);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        selectPart(part.id, true);
      });
      btn.addEventListener('mouseenter', () => {
        setHoveredPart(part.id);
      });
      btn.addEventListener('mouseleave', () => {
        if (hoveredPartId === part.id) setHoveredPart(null);
      });
      pinsLayerEl.appendChild(btn);
      pinElements.set(part.id, btn);

      const line = document.createElementNS(ns, 'line');
      line.setAttribute('class', 'viz-leader-line');
      leaderSvgEl.appendChild(line);
      leaderLines.set(part.id, line);

      const circle = document.createElementNS(ns, 'circle');
      circle.setAttribute('r', '3.2');
      circle.setAttribute('class', 'viz-leader-dot');
      circle.setAttribute('fill', part.color);
      leaderSvgEl.appendChild(circle);
      leaderDots.set(part.id, circle);
    }
  }

  function flyCameraTo(endPos: THREE.Vector3, endTarget: THREE.Vector3): void {
    cameraTween = {
      startPos: camera.position.clone(),
      endPos: endPos.clone(),
      startTarget: controls.target.clone(),
      endTarget: endTarget.clone(),
      t: 0,
    };
  }

  function focusPart(partId: string): void {
    if (!currentBuilt) return;
    const part = currentBuilt.parts.find((p) => p.id === partId);
    if (!part) return;
    const box = new THREE.Box3().setFromObject(part.group);
    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    box.getCenter(center);
    box.getSize(size);
    const radius = Math.max(0.35, size.length() * 0.55);
    const dir = camera.position.clone().sub(controls.target).normalize();
    if (dir.lengthSq() < 0.01) dir.set(0.3, 0.25, 1).normalize();
    const dist = Math.max(1.55, Math.min(4.4, radius * 2.8));
    flyCameraTo(center.clone().addScaledVector(dir, dist), center);
  }

  function broadcastAnimPhase(nowMs: number, force = false): void {
    if (!force && nowMs - lastPhaseBroadcastMs < PHASE_BROADCAST_INTERVAL_MS) return;
    lastPhaseBroadcastMs = nowMs;
    send({
      type: 'viz.stateChanged',
      animationPhase: animPhase,
      animPhase,
    });
  }

  function selectPart(partId: string | null, shouldFocus = false): void {
    selectedPartId = partId;
    highlightedPartId = partId;
    refreshInspectorCard();
    if (partId && currentBuilt) {
      const part = currentBuilt.parts.find((p) => p.id === partId);
      if (part) {
        // Always emit viz.partClick regardless of labelsVisible so label-stripped
        // 3d_point_identify quizzes (raycast directly on the canvas) work offline.
        send({
          type: 'viz.partClick',
          partId: part.id,
          label: part.label,
          description: part.description,
        });
        if (shouldFocus) focusPart(partId);
      }
    }
  }

  function setHoveredPart(partId: string | null): void {
    if (hoveredPartId === partId) return;
    hoveredPartId = partId;
    const part = currentBuilt?.parts.find((p) => p.id === partId);
    send({
      type: 'viz.partHover',
      partId,
      label: part?.label,
    });
  }

  inspectorCloseBtn.addEventListener('click', () => {
    selectedPartId = null;
    highlightedPartId = null;
    refreshInspectorCard();
  });
  inspectorIsolateBtn.addEventListener('click', () => {
    if (!selectedPartId) return;
    isolatedPartId = isolatedPartId === selectedPartId ? null : selectedPartId;
    updateMaterialsForMode();
    refreshInspectorCard();
    send({ type: 'viz.stateChanged', isolatedPartId });
  });
  inspectorFocusBtn.addEventListener('click', () => {
    if (selectedPartId) focusPart(selectedPartId);
  });

  function clearCurrentScene(): void {
    if (!currentBuilt) return;
    scene.remove(currentBuilt.root);
    currentBuilt.root.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        (obj as THREE.Mesh).geometry?.dispose();
      }
    });
    currentBuilt = null;
    pickableMeshes = [];
    selectedPartId = null;
    hoveredPartId = null;
    isolatedPartId = null;
    highlightedPartId = null;
    quizHighlights.clear();
    refreshInspectorCard();
    clearPins();
  }

  function buildCustomJsonScene(payload: ScenePayload): BuiltScene {
    const root = new THREE.Group();
    const parts: ManagedPart[] = [];
    for (const def of payload.parts || []) {
      const grp = new THREE.Group();
      const [cx, cy, cz] = def.center || [0, 0, 0];
      const [sx, sy, sz] = def.size || [0.5, 0.5, 0.5];
      let geo: THREE.BufferGeometry;
      switch (def.shape) {
        case 'box':
          geo = new THREE.BoxGeometry(sx, sy, sz, 4, 4, 4);
          break;
        case 'cylinder':
        case 'tube':
          geo = new THREE.CylinderGeometry(sx * 0.5, sx * 0.5, sy, 32, 8);
          break;
        case 'cone':
          geo = new THREE.ConeGeometry(sx * 0.5, sy, 32, 8);
          break;
        case 'valve_ring':
          geo = new THREE.TorusGeometry(sx * 0.42, Math.max(0.03, sy * 0.4), 20, 48);
          geo.rotateX(Math.PI / 2);
          break;
        case 'torus_arc':
          geo = new THREE.TorusGeometry(sx * 0.65, Math.max(0.05, sz * 0.42), 24, 48, Math.PI * 1.15);
          break;
        case 'ellipsoid':
        default:
          geo = new THREE.SphereGeometry(0.5, 48, 36);
          geo.scale(sx, sy, sz);
          break;
      }
      const mat = new THREE.MeshPhysicalMaterial({
        color: new THREE.Color(def.color || '#60a5fa'),
        roughness: 0.3,
        metalness: 0.12,
        clearcoat: 0.55,
        clearcoatRoughness: 0.2,
        side: THREE.DoubleSide,
        clippingPlanes: activeClipPlanes,
        clipShadows: true,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.partId = def.id;
      if (def.rotation) mesh.rotation.set(def.rotation[0], def.rotation[1], def.rotation[2]);
      grp.position.set(cx, cy, cz);
      grp.add(mesh);
      root.add(grp);
      const originalMaterials = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
      originalMaterials.set(mesh, mat);
      const ex = def.explodeVector || [cx * 1.1, cy * 1.1, cz * 1.1];
      parts.push({
        id: def.id,
        label: def.label || def.id,
        color: def.color || '#60a5fa',
        description: def.description || '',
        interior: Boolean(def.interior),
        pulseGroup: def.pulseGroup || 'static',
        group: grp,
        basePosition: grp.position.clone(),
        explodeVector: new THREE.Vector3(ex[0], ex[1], ex[2]),
        anchorLocal: new THREE.Vector3(0, 0, 0),
        meshes: [mesh],
        wireOverlays: [],
        originalMaterials,
      });
    }
    return {
      root,
      parts,
      defaultCameraPos: new THREE.Vector3(0.4, 0.45, 4.2),
      defaultTarget: new THREE.Vector3(0, 0, 0),
      animationKind: payload.animationKind || 'none',
      sliceRadius: 1.4,
    };
  }

  function finalizeImportedScene(
    container: THREE.Group,
    title: string,
    subtitle: string,
  ): void {
    clearCurrentScene();
    const box = new THREE.Box3().setFromObject(container);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);
    const maxDim = Math.max(size.x, size.y, size.z, 0.001);
    const scale = 2.4 / maxDim;
    container.scale.setScalar(scale);
    container.position.sub(center.multiplyScalar(scale));

    const parts: ManagedPart[] = [];
    let idx = 0;
    container.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        idx += 1;
        const partId = mesh.name ? mesh.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-') : `mesh-${idx}`;
        const label = mesh.name || `Mesh Component ${idx}`;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.userData.partId = partId;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        let hex = '#60a5fa';
        for (const m of mats) {
          m.clippingPlanes = activeClipPlanes;
          m.clipShadows = true;
          if ('side' in m) m.side = THREE.DoubleSide;
          if ('color' in m && (m as THREE.MeshStandardMaterial).color) {
            hex = `#${(m as THREE.MeshStandardMaterial).color.getHexString()}`;
          }
        }
        const mBox = new THREE.Box3().setFromObject(mesh);
        const mCenter = new THREE.Vector3();
        mBox.getCenter(mCenter);
        const wrapper = new THREE.Group();
        const originalMaterials = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
        originalMaterials.set(mesh, mesh.material);
        parts.push({
          id: partId,
          label,
          color: hex,
          description: `Imported 3D mesh component (${mesh.geometry.attributes.position?.count ?? 0} vertices).`,
          interior: false,
          pulseGroup: 'static',
          group: wrapper,
          basePosition: mesh.position.clone(),
          explodeVector: mCenter.clone().normalize().multiplyScalar(0.65),
          anchorLocal: mCenter.clone(),
          meshes: [mesh],
          wireOverlays: [],
          originalMaterials,
        });
      }
    });

    const built: BuiltScene = {
      root: container,
      parts,
      defaultCameraPos: new THREE.Vector3(1.8, 1.1, 3.6),
      defaultTarget: new THREE.Vector3(0, 0, 0),
      animationKind: 'none',
      sliceRadius: 1.5,
    };
    mountBuiltScene(built, title, subtitle);
  }

  function mountBuiltScene(built: BuiltScene, title: string, subtitle: string): void {
    clearCurrentScene();
    ensureUniquePartMaterials(built);
    currentBuilt = built;
    scene.add(built.root);
    titleEl.textContent = title;
    subtitleEl.textContent = subtitle;

    floorGroup.position.y = built.floorY ?? -1.48;
    if (built.subsurfaceTint) {
      subsurfaceLight.color.setHex(built.subsurfaceTint);
      subsurfaceLight.intensity = 1.9;
    } else {
      subsurfaceLight.intensity = 0;
    }

    camera.position.copy(built.defaultCameraPos);
    controls.target.copy(built.defaultTarget);
    controls.update();
    cameraTween = null;

    buildPins();
    updateSlicePlane();
    updateMaterialsForMode();

    send({
      type: 'viz.ready',
      capabilities: ['3d', 'parts', 'labels', 'explode', 'slice', 'animation'],
      parts: built.parts.map((p) => ({
        id: p.id,
        label: p.label,
        color: p.color,
        description: p.description,
        interior: p.interior,
      })),
    });
    send({
      type: 'viz.stateChanged',
      explodeFactor,
      labelsVisible,
      slicePosition: sliceState.position,
      animationPhase: animPhase,
      animPhase,
      renderMode,
      backdrop: backdropTheme,
    });
  }

  function loadJsonScene(parsed: ScenePayload): void {
    const title = parsed.title || 'Anatomical Human Heart';
    const subtitle = parsed.subtitle || 'Drag to orbit · Scroll to zoom · Click any structure to inspect';
    if (parsed.preset === 'anatomical_heart') {
      const built = buildAnatomicalHeartScene(textures, activeClipPlanes, parsed.parts);
      if (parsed.animationKind) built.animationKind = parsed.animationKind;
      mountBuiltScene(built, title, subtitle);
      return;
    }
    if (parsed.preset === 'cad_drone_assembly') {
      const built = buildUavCadScene(textures, activeClipPlanes, parsed.parts);
      if (parsed.animationKind) built.animationKind = parsed.animationKind;
      mountBuiltScene(built, title, subtitle);
      return;
    }
    if (parsed.preset === 'four_stroke_engine') {
      const built = buildFourStrokeEngineScene(textures, activeClipPlanes, parsed.parts);
      if (parsed.animationKind) built.animationKind = parsed.animationKind;
      mountBuiltScene(built, title, subtitle);
      return;
    }
    mountBuiltScene(buildCustomJsonScene(parsed), title, subtitle);
  }

  function handleLoad(message: any): void {
    const meta = message.metadata && typeof message.metadata === 'object' ? message.metadata : {};
    const fallbackTitle = (typeof meta.title === 'string' && meta.title) || '3D Model';

    if (message.bytes instanceof ArrayBuffer) {
      const u8 = new Uint8Array(message.bytes);
      if (u8.byteLength >= 12 && u8[0] === 0x67 && u8[1] === 0x6c && u8[2] === 0x54 && u8[3] === 0x46) {
        const loader = new GLTFLoader();
        loader.parse(
          message.bytes,
          '',
          (gltf) => {
            const container = new THREE.Group();
            container.add(gltf.scene);
            finalizeImportedScene(
              container,
              fallbackTitle,
              `GLB Binary Asset · ${(u8.byteLength / 1024).toFixed(0)} KB`,
            );
          },
          () => {
            const preset =
              meta.preset === 'cad_drone_assembly'
                ? 'cad_drone_assembly'
                : meta.preset === 'four_stroke_engine'
                  ? 'four_stroke_engine'
                  : 'anatomical_heart';
            loadJsonScene({ title: fallbackTitle, preset });
          },
        );
        return;
      }

      const text = new TextDecoder('utf-8').decode(u8).trim();
      if (text.startsWith('{')) {
        try {
          const parsed = JSON.parse(text) as ScenePayload;
          loadJsonScene(parsed);
          return;
        } catch {
          // fall through to STL check
        }
      }

      try {
        const stlLoader = new STLLoader();
        const geometry = stlLoader.parse(message.bytes);
        geometry.computeVertexNormals();
        const mat = new THREE.MeshPhysicalMaterial({
          color: new THREE.Color(0x93b4d8),
          roughness: 0.28,
          metalness: 0.35,
          clearcoat: 0.45,
          side: THREE.DoubleSide,
          clippingPlanes: activeClipPlanes,
          clipShadows: true,
        });
        const mesh = new THREE.Mesh(geometry, mat);
        mesh.name = fallbackTitle;
        const container = new THREE.Group();
        container.add(mesh);
        finalizeImportedScene(
          container,
          fallbackTitle,
          `STL CAD Mesh · ${(geometry.attributes.position.count / 3).toLocaleString()} triangles`,
        );
        return;
      } catch {
        loadJsonScene({ title: fallbackTitle, preset: 'anatomical_heart' });
        return;
      }
    } else if (typeof message.bytes === 'string') {
      const parsed = JSON.parse(message.bytes) as ScenePayload;
      loadJsonScene(parsed);
      return;
    } else if (
      meta.preset === 'cad_drone_assembly' ||
      meta.preset === 'anatomical_heart' ||
      meta.preset === 'four_stroke_engine'
    ) {
      loadJsonScene({ title: fallbackTitle, preset: meta.preset });
    }
  }

  function handleCameraPreset(preset?: string, targetPartId?: string): void {
    if (!currentBuilt) return;
    if (targetPartId) {
      focusPart(targetPartId);
      return;
    }
    const tgt = currentBuilt.defaultTarget.clone();
    const dist = currentBuilt.defaultCameraPos.distanceTo(tgt);
    switch (preset) {
      case 'front':
        flyCameraTo(new THREE.Vector3(0, 0.1, dist).add(tgt), tgt);
        break;
      case 'back':
        flyCameraTo(new THREE.Vector3(0, 0.1, -dist).add(tgt), tgt);
        break;
      case 'left':
        flyCameraTo(new THREE.Vector3(-dist, 0.12, 0).add(tgt), tgt);
        break;
      case 'right':
      case 'side':
        flyCameraTo(new THREE.Vector3(dist, 0.12, 0).add(tgt), tgt);
        break;
      case 'top':
        flyCameraTo(new THREE.Vector3(0, dist * 1.02, 0.25).add(tgt), tgt);
        break;
      case 'iso':
      case 'default':
      default:
        flyCameraTo(currentBuilt.defaultCameraPos.clone(), tgt);
        break;
    }
  }

  function handleMessage(message: any): void {
    if (!message || typeof message.type !== 'string') return;
    switch (message.type) {
      case 'viz.load':
        handleLoad(message);
        break;
      case 'viz.toggleLabels':
        labelsVisible = message.visible !== false;
        send({ type: 'viz.stateChanged', labelsVisible });
        break;
      case 'viz.highlightPart':
        highlightedPartId = typeof message.partId === 'string' ? message.partId : null;
        highlightColor = typeof message.color === 'string' ? message.color : '#38bdf8';
        highlightPulse = Boolean(message.pulse);
        if (highlightedPartId) {
          selectedPartId = highlightedPartId;
          refreshInspectorCard();
        }
        break;
      case 'viz.explode':
        targetExplodeFactor = Math.max(0, Math.min(1, Number(message.factor) || 0));
        send({ type: 'viz.stateChanged', explodeFactor: targetExplodeFactor });
        break;
      case 'viz.setSlicePlane':
        sliceState = {
          axis: message.axis === 'x' || message.axis === 'y' || message.axis === 'z' ? message.axis : 'z',
          position: typeof message.position === 'number' ? message.position : 0,
          enabled: Boolean(message.enabled),
        };
        updateSlicePlane();
        send({ type: 'viz.stateChanged', slicePosition: sliceState.position });
        break;
      case 'viz.setAnimationPhase':
        animPhase = typeof message.phase === 'number' ? message.phase : animPhase;
        animPlaying = typeof message.playing === 'boolean' ? message.playing : animPlaying;
        broadcastAnimPhase(performance.now(), true);
        break;
      case 'viz.quizHighlightParts':
        quizHighlights.clear();
        if (Array.isArray(message.parts)) {
          for (const entry of message.parts) {
            if (entry && typeof entry.partId === 'string' && entry.partId) {
              quizHighlights.set(entry.partId, {
                color: typeof entry.color === 'string' ? entry.color : '#38bdf8',
                pulse: Boolean(entry.pulse),
              });
            }
          }
        }
        break;
      case 'viz.focusCamera':
        handleCameraPreset(
          typeof message.preset === 'string' ? message.preset : undefined,
          typeof message.targetPartId === 'string' ? message.targetPartId : undefined,
        );
        break;
      case 'viz.setRenderMode':
        if (message.mode === 'studio' || message.mode === 'xray' || message.mode === 'wireframe') {
          renderMode = message.mode;
          updateMaterialsForMode();
          send({ type: 'viz.stateChanged', renderMode });
        }
        break;
      case 'viz.setBackdrop':
        if (message.theme === 'dark' || message.theme === 'light') {
          applyBackdrop(message.theme);
          send({ type: 'viz.stateChanged', backdrop: backdropTheme });
        }
        break;
      case 'viz.isolatePart':
        isolatedPartId = typeof message.partId === 'string' ? message.partId : null;
        updateMaterialsForMode();
        refreshInspectorCard();
        send({ type: 'viz.stateChanged', isolatedPartId });
        break;
      case 'viz.snapshot': {
        if (composer) composer.render();
        else renderer.render(scene, camera);
        const dataUrl = canvas.toDataURL('image/png');
        send({ type: 'viz.stateChanged', snapshotDataUrl: dataUrl });
        break;
      }
      default:
        break;
    }
  }

  window.addEventListener('message', (event: MessageEvent) => {
    const data: any = event.data;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'viz.init') {
      const port = event.ports && event.ports[0];
      if (port) {
        channel = port;
        port.onmessage = (e: MessageEvent) => {
          if (e.data && typeof e.data === 'object') handleMessage(e.data);
        };
        if (typeof port.start === 'function') port.start();
      }
      return;
    }
    if (!channel) handleMessage(data);
  });

  // Surgical, zero-bleed 3D Raycasting against solid pickableMeshes ONLY
  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2();
  let pointerDownPos = { x: 0, y: 0 };

  function pickPart(clientX: number, clientY: number): string | null {
    if (!currentBuilt || pickableMeshes.length === 0) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointerNdc, camera);
    // `recursive = false` so wireframe child LineSegments are NEVER tested!
    const hits = raycaster.intersectObjects(pickableMeshes, false);

    let firstFallback: string | null = null;
    for (const hit of hits) {
      if (sliceState.enabled && slicePlane.distanceToPoint(hit.point) < -0.005) continue;
      const partId = hit.object.userData?.partId as string | undefined;
      if (!partId) continue;

      // In X-Ray mode, prefer picking solid interior parts through the translucent glass shell!
      if (renderMode === 'xray') {
        if (hit.object.userData?.isInterior) return partId;
        if (!firstFallback) firstFallback = partId;
        continue;
      }
      return partId;
    }
    return firstFallback;
  }

  canvas.addEventListener('pointerdown', (e) => {
    pointerDownPos = { x: e.clientX, y: e.clientY };
    cameraTween = null;
  });

  canvas.addEventListener('pointermove', (e) => {
    if (e.buttons > 0) return;
    const hitId = pickPart(e.clientX, e.clientY);
    canvas.style.cursor = hitId ? 'pointer' : 'grab';
    setHoveredPart(hitId);
  });

  canvas.addEventListener('pointerleave', () => {
    setHoveredPart(null);
  });

  canvas.addEventListener('click', (e) => {
    const moved = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
    if (moved > 5) return;
    const hitId = pickPart(e.clientX, e.clientY);
    selectPart(hitId, false);
  });

  canvas.addEventListener('dblclick', (e) => {
    const hitId = pickPart(e.clientX, e.clientY);
    if (hitId) {
      selectPart(hitId, true);
    } else if (currentBuilt) {
      handleCameraPreset('iso');
    }
  });

  // Resize observer syncs renderer + MSAA EffectComposer cleanly on inline <-> expanded toggle
  function syncSize(): void {
    const w = Math.max(240, stageEl.clientWidth || window.innerWidth || 640);
    const h = Math.max(200, stageEl.clientHeight || window.innerHeight || 480);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
    if (composer) {
      composer.setPixelRatio(renderer.getPixelRatio());
      composer.setSize(w, h);
    }
    if (bloomPass) {
      bloomPass.resolution.set(w, h);
    }
    leaderSvgEl.setAttribute('viewBox', `0 0 ${w} ${h}`);
  }
  syncSize();
  const resizeObs = new ResizeObserver(() => syncSize());
  resizeObs.observe(stageEl);
  window.addEventListener('resize', syncSize);

  const tmpWorld = new THREE.Vector3();
  const tmpProj = new THREE.Vector3();

  function updateCalloutPins(): void {
    if (!currentBuilt || !labelsVisible) {
      pinsLayerEl.style.display = 'none';
      leaderSvgEl.style.display = 'none';
      return;
    }
    pinsLayerEl.style.display = 'block';
    leaderSvgEl.style.display = 'block';

    const w = stageEl.clientWidth || 640;
    const h = stageEl.clientHeight || 480;
    const compact = w < 620;

    interface PinLayout {
      part: ManagedPart;
      ax: number;
      ay: number;
      px: number;
      py: number;
      side: 'left' | 'right';
      depth: number;
      visible: boolean;
    }

    const items: PinLayout[] = [];
    for (const part of currentBuilt.parts) {
      const showInterior =
        !part.interior ||
        sliceState.enabled ||
        explodeFactor > 0.12 ||
        renderMode === 'xray' ||
        selectedPartId === part.id ||
        hoveredPartId === part.id ||
        isolatedPartId === part.id;

      const btn = pinElements.get(part.id);
      const line = leaderLines.get(part.id);
      const dot = leaderDots.get(part.id);
      if (!btn || !line || !dot) continue;

      if (!showInterior || (isolatedPartId && isolatedPartId !== part.id)) {
        btn.style.opacity = '0';
        btn.style.pointerEvents = 'none';
        line.style.opacity = '0';
        dot.style.opacity = '0';
        continue;
      }

      tmpWorld.copy(part.anchorLocal);
      part.group.localToWorld(tmpWorld);
      tmpProj.copy(tmpWorld).project(camera);

      const inFrustum = tmpProj.z >= -1 && tmpProj.z <= 1;
      const ax = (tmpProj.x * 0.5 + 0.5) * w;
      const ay = (-tmpProj.y * 0.5 + 0.5) * h;
      const side: 'left' | 'right' = ax < w * 0.5 ? 'left' : 'right';
      const offsetX = compact ? 22 : 48;
      const px = side === 'left' ? Math.max(12, ax - offsetX) : Math.min(w - 12, ax + offsetX);
      const py = Math.max(66, Math.min(h - 46, ay));

      items.push({ part, ax, ay, px, py, side, depth: tmpProj.z, visible: inFrustum });
    }

    for (const side of ['left', 'right'] as const) {
      const col = items.filter((it) => it.visible && it.side === side).sort((a, b) => a.py - b.py);
      const minGap = compact ? 25 : 28;
      for (let i = 1; i < col.length; i++) {
        if (col[i].py - col[i - 1].py < minGap) {
          col[i].py = col[i - 1].py + minGap;
        }
      }
      const maxY = h - 46;
      for (let i = col.length - 1; i >= 0; i--) {
        if (col[i].py > maxY) col[i].py = maxY;
        if (i > 0 && col[i].py - col[i - 1].py < minGap) {
          col[i - 1].py = Math.max(66, col[i].py - minGap);
        }
      }
    }

    for (const it of items) {
      const btn = pinElements.get(it.part.id)!;
      const line = leaderLines.get(it.part.id)!;
      const dot = leaderDots.get(it.part.id)!;

      if (!it.visible) {
        btn.style.opacity = '0';
        btn.style.pointerEvents = 'none';
        line.style.opacity = '0';
        dot.style.opacity = '0';
        continue;
      }

      const isActive =
        selectedPartId === it.part.id ||
        hoveredPartId === it.part.id ||
        highlightedPartId === it.part.id;

      btn.classList.toggle('is-active', isActive);
      btn.style.pointerEvents = 'auto';
      btn.style.opacity = isActive ? '1' : '0.92';
      btn.style.transform =
        it.side === 'left'
          ? `translate3d(${it.px}px, ${it.py}px, 0) translate(-100%, -50%)`
          : `translate3d(${it.px}px, ${it.py}px, 0) translate(0%, -50%)`;

      line.setAttribute('x1', it.ax.toFixed(1));
      line.setAttribute('y1', it.ay.toFixed(1));
      line.setAttribute('x2', it.px.toFixed(1));
      line.setAttribute('y2', it.py.toFixed(1));
      line.style.opacity = isActive ? '0.95' : '0.45';
      line.setAttribute('stroke', isActive ? '#38bdf8' : it.part.color);

      dot.setAttribute('cx', it.ax.toFixed(1));
      dot.setAttribute('cy', it.ay.toFixed(1));
      dot.style.opacity = isActive ? '1' : '0.88';
    }
  }

  let lastTime = performance.now();
  let elapsed = 0;

  function tick(now: number): void {
    const dt = Math.min(0.05, (now - lastTime) / 1000);
    lastTime = now;
    elapsed += dt;

    if (animPlaying && currentBuilt && currentBuilt.animationKind !== 'none') {
      const speed = currentBuilt.animationKind === 'engine_cycle' ? 0.42 : 0.92;
      animPhase = (animPhase + dt * speed) % 1;
      // Throttle-emit ~20 Hz so the host left-side telemetry cursor stays locked to the 3D loop.
      broadcastAnimPhase(now);
    }

    explodeFactor += (targetExplodeFactor - explodeFactor) * Math.min(1, dt * 10);

    if (cameraTween) {
      cameraTween.t = Math.min(1, cameraTween.t + dt * 2.8);
      const ease = 1 - Math.pow(1 - cameraTween.t, 3);
      camera.position.lerpVectors(cameraTween.startPos, cameraTween.endPos, ease);
      controls.target.lerpVectors(cameraTween.startTarget, cameraTween.endTarget, ease);
      if (cameraTween.t >= 1) cameraTween = null;
    }
    controls.update();

    if (currentBuilt) {
      const isCardiac = currentBuilt.animationKind === 'cardiac_cycle';
      const isEngine = currentBuilt.animationKind === 'engine_cycle';
      const atrialKick =
        isCardiac && animPhase < 0.16 ? Math.sin((animPhase / 0.16) * Math.PI) : 0;
      const ventSystole =
        isCardiac && animPhase >= 0.16 && animPhase <= 0.48
          ? Math.sin(((animPhase - 0.16) / 0.32) * Math.PI)
          : 0;
      const aorticWave =
        isCardiac && animPhase >= 0.22 && animPhase <= 0.58
          ? Math.sin(((animPhase - 0.22) / 0.36) * Math.PI)
          : 0;

      for (const part of currentBuilt.parts) {
        part.group.position.set(
          part.basePosition.x + part.explodeVector.x * explodeFactor,
          part.basePosition.y + part.explodeVector.y * explodeFactor,
          part.basePosition.z + part.explodeVector.z * explodeFactor,
        );

        if (isCardiac) {
          if (part.pulseGroup === 'ventricles') {
            const s = 1 - 0.068 * ventSystole;
            part.group.scale.set(s, 1 - 0.042 * ventSystole, s);
            part.group.rotation.y = 0.045 * ventSystole;
          } else if (part.pulseGroup === 'atria') {
            const s = 1 - 0.065 * atrialKick;
            part.group.scale.setScalar(s);
          } else if (part.pulseGroup === 'vessels') {
            const s = 1 + 0.028 * aorticWave;
            part.group.scale.setScalar(s);
          }
        }

        if (part.animate) {
          if (isCardiac || isEngine) {
            // Always keep valve & piston/crank kinematics synced even when scrubbing paused!
            part.animate(animPhase, animPlaying ? dt : 0, elapsed);
          } else if (animPlaying) {
            part.animate(animPhase, dt, elapsed);
          }
        }

        // Clean per-part hover/selection/quiz glow (strictly isolated to each part's cloned materials!)
        const quizHl = quizHighlights.get(part.id);
        const isHl = highlightedPartId === part.id || selectedPartId === part.id;
        const isHover = hoveredPartId === part.id;
        for (const mesh of part.meshes) {
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const rawMat of mats) {
            const mat = rawMat as THREE.MeshPhysicalMaterial;
            if (
              !mat ||
              mat === xrayOuterMat ||
              mat === ghostDimmedMat ||
              selfEmissiveMats.has(mat) ||
              !('emissive' in mat)
            ) {
              continue;
            }
            if (quizHl) {
              mat.emissive.set(quizHl.color);
              mat.emissiveIntensity = quizHl.pulse
                ? 0.34 + 0.16 * Math.sin(elapsed * 5.2)
                : 0.44;
            } else if (isHl) {
              mat.emissive.set(highlightColor);
              mat.emissiveIntensity = highlightPulse
                ? 0.28 + 0.16 * Math.sin(elapsed * 5.2)
                : 0.30;
            } else if (isHover) {
              mat.emissive.set(0x38bdf8);
              mat.emissiveIntensity = 0.26;
            } else {
              mat.emissive.set(0x000000);
              mat.emissiveIntensity = 0;
            }
          }
        }
      }

      const sliceTxt = sliceState.enabled
        ? ` · Cutaway ${sliceState.axis.toUpperCase()} ${sliceState.position >= 0 ? '+' : ''}${sliceState.position.toFixed(2)}`
        : '';
      const expTxt = explodeFactor > 0.02 ? ` · Explode ${Math.round(explodeFactor * 100)}%` : '';
      const modeTxt = renderMode !== 'studio' ? ` · ${renderMode.toUpperCase()}` : '';
      const defTxt = labelsVisible ? '' : ' · Labels Hidden';
      let phaseTxt = '';
      if (isCardiac && animPlaying) {
        phaseTxt =
          animPhase < 0.16
            ? ' · Atrial Systole'
            : animPhase <= 0.48
              ? ' · Ventricular Systole (S1→S2)'
              : ' · Diastole';
      } else if (isEngine) {
        const deg = Math.round(animPhase * 720) % 720;
        const stroke =
          deg < 180
            ? 'Intake'
            : deg < 360
              ? 'Compression'
              : deg < 540
                ? 'Power'
                : 'Exhaust';
        phaseTxt = ` · Cyl 1: ${stroke} (${deg}°)`;
      }
      const hovPart = hoveredPartId
        ? currentBuilt.parts.find((p) => p.id === hoveredPartId)
        : null;
      const hovTxt = hovPart ? ` · Hover: ${hovPart.label}` : '';
      statusEl.textContent = `${currentBuilt.parts.length} structures${phaseTxt}${sliceTxt}${expTxt}${modeTxt}${defTxt}${hovTxt}`;
    }

    if (composer) composer.render();
    else renderer.render(scene, camera);
    updateCalloutPins();
    requestAnimationFrame(tick);
  }

  applyBackdrop(backdropTheme);
  loadJsonScene({
    title: 'Anatomical Human Heart',
    subtitle: 'Drag to orbit · Scroll to zoom · Click any structure to inspect',
    preset: 'anatomical_heart',
    animationKind: 'cardiac_cycle',
  });
  requestAnimationFrame(tick);
})();
