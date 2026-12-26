import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { MaterialTextureSet } from '../textures.js';
import {
  type BuiltScene,
  type ManagedPart,
  type ScenePartMeta,
  normalizePartKey,
} from '../types.js';

/** Builds a smooth helical coil spring geometry along Y from y=0 to y=height. */
function buildHelicalSpring(
  radius: number,
  wireRadius: number,
  height: number,
  turns = 6,
): THREE.BufferGeometry {
  const pts: THREE.Vector3[] = [];
  const steps = turns * 16;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const ang = t * turns * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.cos(ang) * radius, t * height, Math.sin(ang) * radius));
  }
  const curve = new THREE.CatmullRomCurve3(pts);
  return new THREE.TubeGeometry(curve, steps, wireRadius, 8, false);
}

/** Builds a sculpted crankshaft counterweight web. */
function buildCounterweightGeo(radius: number, thickness: number): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.absarc(0, 0, radius, Math.PI * 0.62, Math.PI * 1.38, false);
  shape.lineTo(-radius * 0.42, -radius * 0.35);
  shape.absarc(0, 0, radius * 0.48, -Math.PI * 0.25, Math.PI * 0.25, false);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    bevelEnabled: true,
    bevelThickness: 0.012,
    bevelSize: 0.012,
    bevelSegments: 2,
  });
  geo.translate(0, 0, -thickness / 2);
  geo.rotateY(Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

/** Builds an authentic egg-shaped DOHC cam lobe extruded along X. */
function buildCamLobeGeo(baseR: number, noseLift: number, width: number): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  const segs = 32;
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    // Smooth lobe lift pointing along -Y (downward toward valve stem)
    const lobe = Math.pow(Math.max(0, -Math.sin(a)), 3) * noseLift;
    const r = baseR + lobe;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: width,
    bevelEnabled: true,
    bevelThickness: 0.005,
    bevelSize: 0.004,
    bevelSegments: 2,
  });
  geo.translate(0, 0, -width / 2);
  geo.rotateY(Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a studio-grade animated 4-Stroke Turbocharged DOHC Inline-4 Engine (~60k triangles)
 * with exact analytical slider-crank kinematics (1-3-4-2 firing order), 2:1 DOHC cam/valve/spring
 * timing, live electric-blue spark ignition + orange-gold power-stroke combustion bloom,
 * bead-blasted cast aluminum block, honed steel cylinder liners, 4-into-1 stainless turbo headers,
 * and ribbed deep-sump oil pan.
 */
export function buildFourStrokeEngineScene(
  textures: MaterialTextureSet,
  clippingPlanes: THREE.Plane[],
  metaParts?: ScenePartMeta[],
): BuiltScene {
  const root = new THREE.Group();
  const managedParts: ManagedPart[] = [];

  const metaMap = new Map<string, ScenePartMeta>();
  if (metaParts) {
    for (const p of metaParts) metaMap.set(normalizePartKey(p.id), p);
  }

  const lookupMeta = (
    canonicalId: string,
    aliases: string[],
    fallbackLabel: string,
    fallbackColor: string,
    fallbackDesc: string,
  ): { id: string; label: string; color: string; description: string } => {
    for (const key of [canonicalId, ...aliases]) {
      const hit = metaMap.get(normalizePartKey(key));
      if (hit) {
        return {
          id: hit.id,
          label: hit.label || fallbackLabel,
          color: hit.color || fallbackColor,
          description: hit.description || fallbackDesc,
        };
      }
    }
    return { id: canonicalId, label: fallbackLabel, color: fallbackColor, description: fallbackDesc };
  };

  // Engine geometric constants (1-3-4-2 firing order!)
  const cylXs = [-0.90, -0.30, 0.30, 0.90];
  // 4-stroke crank phase offsets in radians across 720 deg (4*PI):
  // Cyl 1: 0 deg, Cyl 3: 180 deg, Cyl 4: 360 deg, Cyl 2: 540 deg
  const firingOffsets = [0, Math.PI * 3, Math.PI, Math.PI * 2];
  const crankY = -0.56;
  const crankR = 0.21;
  const rodLen = 0.62;
  const boreR = 0.235;
  const deckY = 0.44;
  const camY = 0.90;

  // PBR Metallic & Cast Engine Materials (each part's meshes are cloned per-part on registration!)
  const castAlumMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0xcbd3de),
    map: textures.castAlumMap,
    normalMap: textures.castAlumNormal,
    normalScale: new THREE.Vector2(0.36, 0.36),
    roughnessMap: textures.castAlumRoughness,
    roughness: 0.46,
    metalness: 0.76,
    clearcoat: 0.12,
    side: THREE.DoubleSide,
    clippingPlanes,
    clipShadows: true,
  });

  const honedSteelMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0xdbe3ee),
    normalMap: textures.honedSteelNormal,
    normalScale: new THREE.Vector2(0.32, 0.32),
    roughness: 0.24,
    metalness: 0.92,
    clearcoat: 0.24,
    side: THREE.DoubleSide,
    clippingPlanes,
    clipShadows: true,
  });

  const forgedSteelMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0x9ca7b8),
    normalMap: textures.brushedMetalNormal,
    normalScale: new THREE.Vector2(0.24, 0.24),
    roughness: 0.26,
    metalness: 0.92,
    clearcoat: 0.22,
    side: THREE.DoubleSide,
    clippingPlanes,
    clipShadows: true,
  });

  const billetAlumMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0xdce3ec),
    normalMap: textures.brushedMetalNormal,
    normalScale: new THREE.Vector2(0.18, 0.18),
    roughness: 0.22,
    metalness: 0.90,
    clearcoat: 0.28,
    side: THREE.DoubleSide,
    clippingPlanes,
    clipShadows: true,
  });

  const redWrinkleMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0xc81e2c),
    normalMap: textures.castAlumNormal,
    normalScale: new THREE.Vector2(0.45, 0.45),
    roughness: 0.44,
    metalness: 0.2,
    clearcoat: 0.42,
    clearcoatRoughness: 0.30,
    side: THREE.DoubleSide,
    clippingPlanes,
    clipShadows: true,
  });

  const exhaustStainlessMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0xc8b49c),
    normalMap: textures.brushedMetalNormal,
    normalScale: new THREE.Vector2(0.20, 0.20),
    roughness: 0.26,
    metalness: 0.90,
    clearcoat: 0.36,
    sheen: 0.42,
    sheenColor: new THREE.Color(0x6366f1),
    side: THREE.DoubleSide,
    clippingPlanes,
    clipShadows: true,
  });

  const turboIronMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0x524b4a),
    normalMap: textures.castAlumNormal,
    normalScale: new THREE.Vector2(1.1, 1.1),
    roughness: 0.58,
    metalness: 0.72,
    side: THREE.DoubleSide,
    clippingPlanes,
    clipShadows: true,
  });

  const darkAnodizedMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0x272d38),
    normalMap: textures.castAlumNormal,
    normalScale: new THREE.Vector2(0.65, 0.65),
    roughness: 0.38,
    metalness: 0.68,
    clearcoat: 0.25,
    side: THREE.DoubleSide,
    clippingPlanes,
    clipShadows: true,
  });

  const goldAnodizedMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0xdca336),
    normalMap: textures.brushedMetalNormal,
    normalScale: new THREE.Vector2(0.5, 0.5),
    roughness: 0.22,
    metalness: 0.92,
    clearcoat: 0.32,
    side: THREE.DoubleSide,
    clippingPlanes,
    clipShadows: true,
  });

  const beltRubberMat = new THREE.MeshStandardMaterial({
    color: 0x1b1e24,
    roughness: 0.82,
    metalness: 0.04,
    side: THREE.DoubleSide,
    clippingPlanes,
  });

  const ceramicWhiteMat = new THREE.MeshPhysicalMaterial({
    color: 0xf1f5f9,
    roughness: 0.16,
    metalness: 0.02,
    clearcoat: 0.9,
    clippingPlanes,
  });

  const registerPart = (
    info: { id: string; label: string; color: string; description: string },
    group: THREE.Group,
    explodeVector: THREE.Vector3,
    anchorLocal: THREE.Vector3,
    interior: boolean,
    pulseGroup: ManagedPart['pulseGroup'],
    animate?: ManagedPart['animate'],
  ): void => {
    const meshes: THREE.Mesh[] = [];
    const originalMaterials = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
    group.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.userData.partId = info.id;
        // Clone per-mesh material immediately so hover/highlight NEVER bleeds across parts!
        if (Array.isArray(mesh.material)) {
          mesh.material = mesh.material.map((m) => m.clone());
        } else if (mesh.material) {
          mesh.material = mesh.material.clone();
        }
        meshes.push(mesh);
        originalMaterials.set(mesh, mesh.material);
      }
    });
    root.add(group);
    managedParts.push({
      id: info.id,
      label: info.label,
      color: info.color,
      description: info.description,
      interior,
      pulseGroup,
      group,
      basePosition: group.position.clone(),
      explodeVector,
      anchorLocal,
      meshes,
      wireOverlays: [],
      originalMaterials,
      animate,
    });
  };

  // =========================================================================
  // 1. CAST ALUMINUM CYLINDER BLOCK & HONED STEEL LINERS
  // =========================================================================
  {
    const info = lookupMeta(
      'engine-block',
      ['cylinder_block', 'block'],
      'Cast Aluminum Engine Block',
      '#94a3b8',
      'Bead-blasted A356 cast aluminum inline-4 monoblock with precision-honed cross-hatch steel cylinder liners, structural webbing ribs, and coolant jackets.',
    );
    const grp = new THREE.Group();

    // Honed steel cylinder liners (open hollow tubes so Cutaway & X-Ray reveal pistons firing inside!)
    for (const cx of cylXs) {
      const liner = new THREE.Mesh(
        new THREE.CylinderGeometry(boreR, boreR, 0.86, 36, 1, true),
        honedSteelMat,
      );
      liner.position.set(cx, 0.01, 0);
      grp.add(liner);

      // Outer cast jacket sleeve around each cylinder
      const jacket = new THREE.Mesh(
        new THREE.CylinderGeometry(boreR + 0.068, boreR + 0.068, 0.84, 36, 1, true),
        castAlumMat,
      );
      jacket.position.set(cx, 0.01, 0);
      grp.add(jacket);
    }

    // Rear & side cast crankcase walls (leaving a subtle architectural semi-open front viewing skirt)
    const backWall = new THREE.Mesh(new RoundedBoxGeometry(2.58, 0.88, 0.14, 3, 0.02), castAlumMat);
    backWall.position.set(0, -0.04, -0.34);
    const frontUpperSkirt = new THREE.Mesh(new RoundedBoxGeometry(2.58, 0.22, 0.12, 3, 0.02), castAlumMat);
    frontUpperSkirt.position.set(0, 0.34, 0.34);
    const frontLowerSkirt = new THREE.Mesh(new RoundedBoxGeometry(2.58, 0.22, 0.12, 3, 0.02), castAlumMat);
    frontLowerSkirt.position.set(0, -0.44, 0.34);
    grp.add(backWall, frontUpperSkirt, frontLowerSkirt);

    // End bulkheads + external structural cooling ribs
    for (const endX of [-1.29, 1.29]) {
      const bulkhead = new THREE.Mesh(new RoundedBoxGeometry(0.10, 0.96, 0.78, 3, 0.02), castAlumMat);
      bulkhead.position.set(endX, -0.06, 0);
      grp.add(bulkhead);
    }
    // Crankcase main bearing webs between cylinders
    for (const wx of [-1.20, -0.60, 0, 0.60, 1.20]) {
      const web = new THREE.Mesh(new RoundedBoxGeometry(0.06, 0.38, 0.66, 2, 0.01), castAlumMat);
      web.position.set(wx, -0.54, 0);
      grp.add(web);
    }

    // Machined billet top deck flange
    const deckRimFront = new THREE.Mesh(new RoundedBoxGeometry(2.64, 0.055, 0.12, 2, 0.01), billetAlumMat);
    deckRimFront.position.set(0, deckY, 0.35);
    const deckRimBack = new THREE.Mesh(new RoundedBoxGeometry(2.64, 0.055, 0.12, 2, 0.01), billetAlumMat);
    deckRimBack.position.set(0, deckY, -0.35);
    grp.add(deckRimFront, deckRimBack);

    registerPart(
      info,
      grp,
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(-1.26, 0.08, 0.32),
      false,
      'static',
    );
  }

  // =========================================================================
  // 2. FORGED COUNTERWEIGHTED CRANKSHAFT & FLYWHEEL (Continuous 60fps rotation!)
  // =========================================================================
  {
    const info = lookupMeta(
      'crankshaft',
      ['crank', 'flywheel'],
      'Forged Crankshaft & Flywheel',
      '#64748b',
      '180° flat-plane forged steel crankshaft (1-3-4-2 firing order) with sculpted balance counterweights and rear toothed starter flywheel.',
    );
    const grp = new THREE.Group();
    grp.position.set(0, crankY, 0);

    const spinHub = new THREE.Group();
    grp.add(spinHub);

    // Main central bearing journals along X
    const mainShaft = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.085, 2.86, 24), forgedSteelMat);
    mainShaft.rotation.z = Math.PI / 2;
    spinHub.add(mainShaft);

    const cwGeo = buildCounterweightGeo(0.24, 0.048);

    // 4 Crank throws + counterweights matching exact 1-3-4-2 phase offsets
    cylXs.forEach((cx, i) => {
      const ang = firingOffsets[i];
      const py = Math.cos(ang) * crankR;
      const pz = Math.sin(ang) * crankR;

      // Offset crankpin journal
      const pin = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.068, 0.24, 20), billetAlumMat);
      pin.rotation.z = Math.PI / 2;
      pin.position.set(cx, py, pz);
      spinHub.add(pin);

      // Pair of counterweights flanking each throw
      for (const side of [-0.15, 0.15]) {
        const cw = new THREE.Mesh(cwGeo, forgedSteelMat);
        cw.position.set(cx + side, 0, 0);
        cw.rotation.x = -ang + Math.PI / 2;
        spinHub.add(cw);
      }
    });

    // Heavy Rear Flywheel + Machined Starter Ring Gear (+X end)
    const flywheel = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.46, 0.09, 44), forgedSteelMat);
    flywheel.rotation.z = Math.PI / 2;
    flywheel.position.set(1.48, 0, 0);
    spinHub.add(flywheel);

    const flywheelFace = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.098, 36), billetAlumMat);
    flywheelFace.rotation.z = Math.PI / 2;
    flywheelFace.position.set(1.48, 0, 0);
    spinHub.add(flywheelFace);

    // 28 starter ring gear teeth around flywheel perimeter
    for (let t = 0; t < 28; t++) {
      const a = (t / 28) * Math.PI * 2;
      const tooth = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.035, 0.024), darkAnodizedMat);
      tooth.position.set(1.48, Math.cos(a) * 0.475, Math.sin(a) * 0.475);
      tooth.rotation.x = -a;
      spinHub.add(tooth);
    }

    registerPart(
      info,
      grp,
      new THREE.Vector3(0, -0.82, 0),
      new THREE.Vector3(1.48, 0.14, 0.32),
      true,
      'rotor',
      (phase) => {
        // 720 degrees = 2 full revolutions per 4-stroke cycle!
        spinHub.rotation.x = phase * Math.PI * 4;
      },
    );
  }

  // =========================================================================
  // 3. 4× FORGED PISTONS, COMPRESSION RINGS & H-BEAM CONNECTING RODS
  // =========================================================================
  {
    const info = lookupMeta(
      'pistons-rods',
      ['pistons', 'connecting_rods'],
      'Forged Pistons & H-Beam Conrods',
      '#e2e8f0',
      'Four forged aluminum pistons with triple compression/oil rings linked to the crankshaft via H-beam rods obeying exact slider-crank kinematics in 1-3-4-2 order.',
    );
    const grp = new THREE.Group();

    const pistonAssemblies: Array<{ piston: THREE.Group; rod: THREE.Group; cx: number; offset: number }> = [];

    cylXs.forEach((cx, i) => {
      // Piston crown + skirt + 3 machined rings + wrist pin
      const pGrp = new THREE.Group();
      const crown = new THREE.Mesh(new THREE.CylinderGeometry(boreR - 0.012, boreR - 0.012, 0.24, 32), billetAlumMat);
      pGrp.add(crown);

      // Three dark/chrome compression & oil control rings
      for (const ry of [0.085, 0.052, 0.018]) {
        const ring = new THREE.Mesh(
          new THREE.TorusGeometry(boreR - 0.008, 0.009, 10, 32),
          ry === 0.085 ? goldAnodizedMat : darkAnodizedMat,
        );
        ring.rotation.x = Math.PI / 2;
        ring.position.y = ry;
        pGrp.add(ring);
      }

      const wristPin = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 0.34, 16), forgedSteelMat);
      wristPin.rotation.z = Math.PI / 2;
      wristPin.position.y = -0.05;
      pGrp.add(wristPin);

      // H-Beam Connecting Rod (origin at big-end crankpin center, extends +Y up to small end!)
      const rGrp = new THREE.Group();
      const bigEnd = new THREE.Mesh(new THREE.CylinderGeometry(0.105, 0.105, 0.12, 22), forgedSteelMat);
      bigEnd.rotation.z = Math.PI / 2;
      const beam = new THREE.Mesh(new RoundedBoxGeometry(0.068, rodLen - 0.12, 0.052, 2, 0.01), forgedSteelMat);
      beam.position.y = rodLen * 0.5;
      const smallEnd = new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.058, 0.10, 18), forgedSteelMat);
      smallEnd.rotation.z = Math.PI / 2;
      smallEnd.position.y = rodLen;
      rGrp.add(bigEnd, beam, smallEnd);

      grp.add(pGrp, rGrp);
      pistonAssemblies.push({ piston: pGrp, rod: rGrp, cx, offset: firingOffsets[i] });
    });

    const updateKinematics = (phase: number): void => {
      const theta = phase * Math.PI * 4;
      for (const item of pistonAssemblies) {
        const a = theta + item.offset;
        const pinZ = crankR * Math.sin(a);
        const pinY = crankY + crankR * Math.cos(a);
        const wristY = pinY + Math.sqrt(Math.max(0.01, rodLen * rodLen - pinZ * pinZ));
        item.piston.position.set(item.cx, wristY + 0.05, 0);
        item.rod.position.set(item.cx, pinY, pinZ);
        // Aim rod cleanly from big-end (pinY, pinZ) straight to wrist pin (wristY, 0)
        item.rod.rotation.x = Math.atan2(-pinZ, wristY - pinY);
      }
    };
    updateKinematics(0);

    registerPart(
      info,
      grp,
      new THREE.Vector3(0, 0.25, 0.72),
      new THREE.Vector3(-0.30, 0.12, 0.22),
      true,
      'rotor',
      (phase) => updateKinematics(phase),
    );
  }

  // =========================================================================
  // 4. LIVE 4-STROKE COMBUSTION CHAMBERS & SPARK IGNITION ARCS (HDR Bloom!)
  // =========================================================================
  {
    const info = lookupMeta(
      'combustion-chambers',
      ['combustion', 'spark_plugs'],
      '4-Stroke Combustion & Spark Ignition',
      '#f97316',
      'Live thermodynamic cycle across all 4 cylinders: Intake (blue air-fuel mist) → Compression (amber) → Electric-blue spark + incandescent Power Stroke → Exhaust.',
    );
    const grp = new THREE.Group();

    interface ChamberRef {
      plasma: THREE.Mesh;
      plasmaMat: THREE.MeshStandardMaterial;
      spark: THREE.Mesh;
      sparkMat: THREE.MeshStandardMaterial;
      cx: number;
      offset: number;
    }
    const chambers: ChamberRef[] = [];

    cylXs.forEach((cx, i) => {
      // Ceramic + steel spark plug seated in top of combustion dome
      const plugShell = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.14, 14), billetAlumMat);
      plugShell.position.set(cx, 0.56, 0);
      const insulator = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.024, 0.22, 14), ceramicWhiteMat);
      insulator.position.set(cx, 0.72, 0);
      grp.add(plugShell, insulator);

      // Electric-blue HDR ignition spark orb right at the electrode tip
      const sparkMat = new THREE.MeshStandardMaterial({
        color: 0xbae6fd,
        emissive: 0x38bdf8,
        emissiveIntensity: 0,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const spark = new THREE.Mesh(new THREE.SphereGeometry(0.055, 16, 16), sparkMat);
      spark.position.set(cx, 0.45, 0);
      grp.add(spark);

      // Dynamic volumetric combustion / intake charge column tracking piston top
      const plasmaMat = new THREE.MeshStandardMaterial({
        color: 0xff6b00,
        emissive: 0xff5500,
        emissiveIntensity: 0.4,
        transparent: true,
        opacity: 0.35,
        depthWrite: false,
        side: THREE.DoubleSide,
        clippingPlanes,
      });
      const plasma = new THREE.Mesh(new THREE.CylinderGeometry(boreR - 0.025, boreR - 0.025, 1.0, 24), plasmaMat);
      grp.add(plasma);

      chambers.push({ plasma, plasmaMat, spark, sparkMat, cx, offset: firingOffsets[i] });
    });

    const updateCombustion = (phase: number): void => {
      const theta = phase * Math.PI * 4;
      for (const ch of chambers) {
        const a = theta + ch.offset;
        const pinZ = crankR * Math.sin(a);
        const pinY = crankY + crankR * Math.cos(a);
        const wristY = pinY + Math.sqrt(Math.max(0.01, rodLen * rodLen - pinZ * pinZ));
        const pistonTopY = wristY + 0.17;
        const height = Math.max(0.04, deckY + 0.02 - pistonTopY);

        ch.plasma.scale.set(1, height, 1);
        ch.plasma.position.set(ch.cx, pistonTopY + height * 0.5, 0);

        const deg = ((((a * 180) / Math.PI) % 720) + 720) % 720;
        if (deg < 180) {
          // Intake stroke: cool blue fuel-air charge
          const t = Math.sin((deg / 180) * Math.PI);
          ch.plasmaMat.color.setHex(0x38bdf8);
          ch.plasmaMat.emissive.setHex(0x0ea5e9);
          ch.plasmaMat.emissiveIntensity = 0.5 + 0.7 * t;
          ch.plasmaMat.opacity = 0.18 + 0.24 * t;
          ch.sparkMat.opacity = 0;
          ch.sparkMat.emissiveIntensity = 0;
        } else if (deg < 355) {
          // Compression stroke: densifying warm gold-amber charge
          const t = (deg - 180) / 175;
          ch.plasmaMat.color.setHex(0xf59e0b);
          ch.plasmaMat.emissive.setHex(0xd97706);
          ch.plasmaMat.emissiveIntensity = 0.4 + 1.1 * t * t;
          ch.plasmaMat.opacity = 0.22 + 0.32 * t;
          ch.sparkMat.opacity = 0;
          ch.sparkMat.emissiveIntensity = 0;
        } else if (deg < 540) {
          // Ignition spark + incandescent Power Stroke!
          const sparkHit = deg < 388 ? Math.sin(((deg - 355) / 33) * Math.PI) : 0;
          ch.sparkMat.opacity = sparkHit;
          ch.sparkMat.emissiveIntensity = sparkHit * 6.5;

          const pT = Math.max(0, 1 - (deg - 360) / 180);
          ch.plasmaMat.color.setHex(0xffb703);
          ch.plasmaMat.emissive.setHex(0xff5400);
          ch.plasmaMat.emissiveIntensity = 0.8 + 3.4 * Math.pow(pT, 1.3);
          ch.plasmaMat.opacity = 0.22 + 0.52 * pT;
        } else {
          // Exhaust stroke: glowing crimson-ember gas swept upward
          const eT = 1 - (deg - 540) / 180;
          ch.plasmaMat.color.setHex(0xef4444);
          ch.plasmaMat.emissive.setHex(0x991b1b);
          ch.plasmaMat.emissiveIntensity = 0.45 * eT;
          ch.plasmaMat.opacity = 0.24 * eT;
          ch.sparkMat.opacity = 0;
          ch.sparkMat.emissiveIntensity = 0;
        }
      }
    };
    updateCombustion(0);

    registerPart(
      info,
      grp,
      new THREE.Vector3(0, 0.78, 0.22),
      new THREE.Vector3(0.30, 0.44, 0.12),
      true,
      'rotor',
      (phase) => updateCombustion(phase),
    );
  }

  // =========================================================================
  // 5. DUAL OVERHEAD CAMSHAFTS (DOHC), LOBES, 8× POPPET VALVES & COIL SPRINGS
  // =========================================================================
  {
    const info = lookupMeta(
      'valvetrain-dohc',
      ['camshafts', 'valves'],
      'DOHC Camshafts, Valves & Springs',
      '#fbbf24',
      'Dual overhead camshafts rotating at exactly half crankshaft speed (2:1 ratio), actuating intake and exhaust poppet valves against helical coil springs.',
    );
    const grp = new THREE.Group();

    const intakeCam = new THREE.Group();
    intakeCam.position.set(0, camY, -0.20);
    const exhaustCam = new THREE.Group();
    exhaustCam.position.set(0, camY, 0.20);

    const camShaftGeo = new THREE.CylinderGeometry(0.036, 0.036, 2.74, 20);
    camShaftGeo.rotateZ(Math.PI / 2);
    intakeCam.add(new THREE.Mesh(camShaftGeo, forgedSteelMat));
    exhaustCam.add(new THREE.Mesh(camShaftGeo, forgedSteelMat));

    const lobeGeo = buildCamLobeGeo(0.056, 0.058, 0.062);
    const springGeo = buildHelicalSpring(0.044, 0.0085, 0.17, 5);

    interface ValvePair {
      inValve: THREE.Group;
      inSpring: THREE.Mesh;
      exValve: THREE.Group;
      exSpring: THREE.Mesh;
      offset: number;
    }
    const valvePairs: ValvePair[] = [];

    const makePoppetValve = (mat: THREE.Material): THREE.Group => {
      const vg = new THREE.Group();
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.34, 12), mat);
      stem.position.y = -0.17;
      const head = new THREE.Mesh(new THREE.ConeGeometry(0.088, 0.045, 20), mat);
      head.position.y = -0.34;
      vg.add(stem, head);
      return vg;
    };

    cylXs.forEach((cx, i) => {
      const off = firingOffsets[i];
      // Intake lobe phased for intake stroke (0..180 deg crank = 0..90 deg cam)
      const inLobe = new THREE.Mesh(lobeGeo, billetAlumMat);
      inLobe.position.set(cx, 0, 0);
      inLobe.rotation.x = -off * 0.5 - Math.PI * 0.25;
      intakeCam.add(inLobe);

      // Exhaust lobe phased for exhaust stroke (540..720 deg crank = 270..360 deg cam)
      const exLobe = new THREE.Mesh(lobeGeo, billetAlumMat);
      exLobe.position.set(cx, 0, 0);
      exLobe.rotation.x = -off * 0.5 - Math.PI * 1.75;
      exhaustCam.add(exLobe);

      const inValve = makePoppetValve(billetAlumMat);
      inValve.position.set(cx, camY - 0.08, -0.16);
      inValve.rotation.x = 0.22;

      const inSpring = new THREE.Mesh(springGeo, goldAnodizedMat);
      inSpring.position.set(cx, camY - 0.27, -0.14);
      inSpring.rotation.x = 0.22;

      const exValve = makePoppetValve(exhaustStainlessMat);
      exValve.position.set(cx, camY - 0.08, 0.16);
      exValve.rotation.x = -0.22;

      const exSpring = new THREE.Mesh(springGeo, goldAnodizedMat);
      exSpring.position.set(cx, camY - 0.27, 0.14);
      exSpring.rotation.x = -0.22;

      grp.add(inValve, inSpring, exValve, exSpring);
      valvePairs.push({ inValve, inSpring, exValve, exSpring, offset: off });
    });

    grp.add(intakeCam, exhaustCam);

    const updateValvetrain = (phase: number): void => {
      const theta = phase * Math.PI * 4;
      intakeCam.rotation.x = theta * 0.5;
      exhaustCam.rotation.x = theta * 0.5;

      for (const vp of valvePairs) {
        const deg = ((((theta + vp.offset) * 180) / Math.PI) % 720 + 720) % 720;
        const inLift = deg < 180 ? Math.sin((deg / 180) * Math.PI) * 0.085 : 0;
        const exLift = deg >= 540 ? Math.sin(((deg - 540) / 180) * Math.PI) * 0.085 : 0;

        vp.inValve.position.y = camY - 0.08 - inLift;
        vp.inSpring.scale.y = Math.max(0.55, 1 - inLift * 3.8);
        vp.exValve.position.y = camY - 0.08 - exLift;
        vp.exSpring.scale.y = Math.max(0.55, 1 - exLift * 3.8);
      }
    };
    updateValvetrain(0);

    registerPart(
      info,
      grp,
      new THREE.Vector3(0, 0.96, 0),
      new THREE.Vector3(0.30, camY, 0.20),
      true,
      'rotor',
      (phase) => updateValvetrain(phase),
    );
  }

  // =========================================================================
  // 6. BILLET CYLINDER HEAD & RED WRINKLE-COAT DOHC VALVE COVER
  // =========================================================================
  {
    const info = lookupMeta(
      'cylinder-head',
      ['valve_cover', 'dohc_head'],
      'DOHC Cylinder Head & Valve Cover',
      '#dc2626',
      'CNC-machined aluminum 16-valve crossflow cylinder head crowned by a red wrinkle-coat DOHC cam cover with cooling fins and billet oil cap.',
    );
    const grp = new THREE.Group();

    // Lower aluminum head casting (with recessed side flanges)
    const headBase = new THREE.Mesh(new RoundedBoxGeometry(2.60, 0.28, 0.80, 3, 0.025), castAlumMat);
    headBase.position.set(0, 0.62, 0);
    grp.add(headBase);

    // Iconic red wrinkle-coat twin-cam valve cover
    const leftCamCover = new THREE.Mesh(new RoundedBoxGeometry(2.54, 0.22, 0.29, 4, 0.045), redWrinkleMat);
    leftCamCover.position.set(0, 1.03, -0.22);
    const rightCamCover = new THREE.Mesh(new RoundedBoxGeometry(2.54, 0.22, 0.29, 4, 0.045), redWrinkleMat);
    rightCamCover.position.set(0, 1.03, 0.22);
    const centerValley = new THREE.Mesh(new RoundedBoxGeometry(2.44, 0.12, 0.22, 3, 0.02), darkAnodizedMat);
    centerValley.position.set(0, 0.99, 0);
    grp.add(leftCamCover, rightCamCover, centerValley);

    // Machined brushed-aluminum cooling ribs along the cam covers
    for (const cz of [-0.28, -0.16, 0.16, 0.28]) {
      const rib = new THREE.Mesh(new RoundedBoxGeometry(2.34, 0.018, 0.024, 2, 0.004), billetAlumMat);
      rib.position.set(0, 1.145, cz);
      grp.add(rib);
    }

    // Billet CNC oil filler cap
    const oilCap = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.095, 0.055, 24), billetAlumMat);
    oilCap.position.set(-0.92, 1.16, 0.22);
    grp.add(oilCap);

    // 4× Coil-on-Plug ignition packs in the center valley
    for (const cx of cylXs) {
      const cop = new THREE.Mesh(new RoundedBoxGeometry(0.14, 0.075, 0.13, 2, 0.015), darkAnodizedMat);
      cop.position.set(cx, 1.07, 0);
      grp.add(cop);
    }

    registerPart(
      info,
      grp,
      new THREE.Vector3(0, 1.25, 0),
      new THREE.Vector3(-0.30, 1.14, 0.22),
      false,
      'static',
    );
  }

  // =========================================================================
  // 7. 4-INTO-1 TUBULAR STAINLESS EXHAUST HEADERS & TURBOCHARGER
  // =========================================================================
  {
    const info = lookupMeta(
      'exhaust-headers',
      ['turbocharger', 'exhaust_manifold'],
      '4-into-1 Exhaust Headers & Turbo',
      '#d97706',
      'Equal-length mandrel-bent stainless steel exhaust headers merging into a compact turbocharger turbine and aluminum compressor housing.',
    );
    const grp = new THREE.Group();

    // Exhaust flange on +Z face of cylinder head
    const flange = new THREE.Mesh(new RoundedBoxGeometry(2.26, 0.18, 0.05, 2, 0.01), billetAlumMat);
    flange.position.set(0, 0.62, 0.42);
    grp.add(flange);

    const collectorPos = new THREE.Vector3(0.08, 0.22, 0.96);
    for (const cx of cylXs) {
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(cx, 0.62, 0.42),
        new THREE.Vector3(cx * 0.96, 0.62, 0.72),
        new THREE.Vector3(cx * 0.52 + 0.04, 0.44, 0.92),
        collectorPos.clone().add(new THREE.Vector3((cx - 0.08) * 0.08, 0.02, -0.04)),
      ]);
      grp.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 32, 0.068, 16, false), exhaustStainlessMat));
    }

    // Turbocharger Assembly (cast-iron hot turbine volute + polished cold compressor snail + spinning billet wheel!)
    const turboGroup = new THREE.Group();
    turboGroup.position.set(0.08, 0.16, 1.08);

    const hotVolute = new THREE.Mesh(new THREE.TorusGeometry(0.18, 0.095, 20, 36), turboIronMat);
    hotVolute.rotation.y = Math.PI / 2;
    hotVolute.position.x = 0.12;

    const chraCore = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.22, 20), darkAnodizedMat);
    chraCore.rotation.z = Math.PI / 2;

    const coldVolute = new THREE.Mesh(new THREE.TorusGeometry(0.20, 0.105, 20, 36), billetAlumMat);
    coldVolute.rotation.y = Math.PI / 2;
    coldVolute.position.x = -0.14;

    const inletBell = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.14, 0.12, 24, 1, true), billetAlumMat);
    inletBell.rotation.z = Math.PI / 2;
    inletBell.position.x = -0.24;

    // Exposed spinning billet compressor wheel inside the intake throat!
    const wheelHub = new THREE.Group();
    wheelHub.position.x = -0.22;
    const nut = new THREE.Mesh(new THREE.ConeGeometry(0.036, 0.08, 14), goldAnodizedMat);
    nut.rotation.z = Math.PI / 2;
    wheelHub.add(nut);
    for (let b = 0; b < 8; b++) {
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.095, 0.012), billetAlumMat);
      const a = (b / 8) * Math.PI * 2;
      fin.position.set(0, Math.cos(a) * 0.055, Math.sin(a) * 0.055);
      fin.rotation.x = a + 0.35;
      wheelHub.add(fin);
    }

    turboGroup.add(hotVolute, chraCore, coldVolute, inletBell, wheelHub);
    grp.add(turboGroup);

    registerPart(
      info,
      grp,
      new THREE.Vector3(0, 0.10, 1.05),
      new THREE.Vector3(0.08, 0.22, 1.22),
      false,
      'rotor',
      (_phase, dt) => {
        wheelHub.rotation.x += dt * 24;
      },
    );
  }

  // =========================================================================
  // 8. CAST INTAKE MANIFOLD PLENUM & THROTTLE BODY (-Z side)
  // =========================================================================
  {
    const info = lookupMeta(
      'intake-manifold',
      ['intake', 'plenum'],
      'Intake Plenum & Throttle Body',
      '#38bdf8',
      'Tuned-length cast intake manifold plenum distributing pressurized air-fuel charge equally across all four intake runners via a CNC throttle body.',
    );
    const grp = new THREE.Group();

    const plenum = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 2.28, 28), darkAnodizedMat);
    plenum.rotation.z = Math.PI / 2;
    plenum.position.set(0, 0.56, -0.84);
    grp.add(plenum);

    for (const cx of cylXs) {
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(cx, 0.62, -0.40),
        new THREE.Vector3(cx, 0.68, -0.64),
        new THREE.Vector3(cx, 0.58, -0.82),
      ]);
      grp.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 22, 0.072, 16, false), darkAnodizedMat));
    }

    // CNC billet throttle body at -X end of plenum
    const tb = new THREE.Mesh(new THREE.CylinderGeometry(0.125, 0.135, 0.24, 24), billetAlumMat);
    tb.rotation.z = Math.PI / 2;
    tb.position.set(-1.26, 0.56, -0.84);
    const butterfly = new THREE.Mesh(new THREE.CylinderGeometry(0.105, 0.105, 0.012, 20), goldAnodizedMat);
    butterfly.position.set(-1.35, 0.56, -0.84);
    butterfly.rotation.z = 0.45;
    grp.add(tb, butterfly);

    registerPart(
      info,
      grp,
      new THREE.Vector3(0, 0.22, -0.95),
      new THREE.Vector3(-0.35, 0.60, -0.88),
      false,
      'static',
    );
  }

  // =========================================================================
  // 9. TOOTHED TIMING BELT & ANODIZED DOHC CAM GEARS (-X front face)
  // =========================================================================
  {
    const info = lookupMeta(
      'timing-drive',
      ['timing_belt', 'cam_gears'],
      'DOHC Timing Belt & Billet Gears',
      '#eab308',
      'Synchronizes crankshaft and dual overhead camshaft rotation at an exact 2:1 gear ratio using CNC-drilled anodized cam sprockets and a reinforced toothed belt.',
    );
    const grp = new THREE.Group();
    const frontX = -1.42;

    const makeGear = (radius: number, mat: THREE.Material): THREE.Group => {
      const g = new THREE.Group();
      const rim = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, 0.068, 32), mat);
      rim.rotation.z = Math.PI / 2;
      const hub = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.42, radius * 0.42, 0.082, 18), billetAlumMat);
      hub.rotation.z = Math.PI / 2;
      g.add(rim, hub);
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        const bolt = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.088, 6), darkAnodizedMat);
        bolt.rotation.z = Math.PI / 2;
        bolt.position.set(0, Math.cos(a) * radius * 0.68, Math.sin(a) * radius * 0.68);
        g.add(bolt);
      }
      return g;
    };

    const inGear = makeGear(0.17, goldAnodizedMat);
    inGear.position.set(frontX, camY, -0.20);
    const exGear = makeGear(0.17, goldAnodizedMat);
    exGear.position.set(frontX, camY, 0.20);
    const crankGear = makeGear(0.135, redWrinkleMat);
    crankGear.position.set(frontX, crankY, 0);
    grp.add(inGear, exGear, crankGear);

    // Continuous timing belt loop wrapping all three sprockets
    const beltCurve = new THREE.CatmullRomCurve3(
      [
        new THREE.Vector3(frontX, camY + 0.175, -0.20),
        new THREE.Vector3(frontX, camY + 0.175, 0.20),
        new THREE.Vector3(frontX, camY - 0.04, 0.37),
        new THREE.Vector3(frontX, 0.14, 0.24),
        new THREE.Vector3(frontX, crankY - 0.02, 0.14),
        new THREE.Vector3(frontX, crankY - 0.145, 0),
        new THREE.Vector3(frontX, crankY - 0.02, -0.14),
        new THREE.Vector3(frontX, 0.14, -0.24),
        new THREE.Vector3(frontX, camY - 0.04, -0.37),
      ],
      true,
    );
    grp.add(new THREE.Mesh(new THREE.TubeGeometry(beltCurve, 80, 0.024, 10, true), beltRubberMat));

    registerPart(
      info,
      grp,
      new THREE.Vector3(-0.85, 0.10, 0),
      new THREE.Vector3(frontX, camY, 0.20),
      false,
      'rotor',
      (phase) => {
        const theta = phase * Math.PI * 4;
        crankGear.rotation.x = theta;
        inGear.rotation.x = theta * 0.5;
        exGear.rotation.x = theta * 0.5;
      },
    );
  }

  // =========================================================================
  // 10. RIBBED CAST ALUMINUM DEEP-SUMP OIL PAN
  // =========================================================================
  {
    const info = lookupMeta(
      'oil-pan',
      ['sump', 'oil_sump'],
      'Finned Cast Aluminum Oil Sump',
      '#475569',
      'Deep-sump finned aluminum oil pan dissipating heat from pressurized lubricant returned from the main bearings and valvetrain.',
    );
    const grp = new THREE.Group();

    const flange = new THREE.Mesh(new RoundedBoxGeometry(2.62, 0.06, 0.80, 2, 0.012), darkAnodizedMat);
    flange.position.set(0, -0.78, 0);
    const sump = new THREE.Mesh(new RoundedBoxGeometry(2.42, 0.26, 0.68, 4, 0.045), darkAnodizedMat);
    sump.position.set(0, -0.94, 0);
    grp.add(flange, sump);

    // Bottom cooling fins
    for (let f = -3; f <= 3; f++) {
      const fin = new THREE.Mesh(new THREE.BoxGeometry(2.26, 0.025, 0.022), castAlumMat);
      fin.position.set(0, -1.075, f * 0.088);
      grp.add(fin);
    }

    // Brass magnetic oil drain plug
    const drainPlug = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 0.05, 6), goldAnodizedMat);
    drainPlug.rotation.z = Math.PI / 2;
    drainPlug.position.set(1.23, -0.98, 0);
    grp.add(drainPlug);

    registerPart(
      info,
      grp,
      new THREE.Vector3(0, -1.10, 0),
      new THREE.Vector3(0.45, -0.96, 0.34),
      false,
      'static',
    );
  }

  return {
    root,
    parts: managedParts,
    defaultCameraPos: new THREE.Vector3(-3.15, 1.52, 4.18),
    defaultTarget: new THREE.Vector3(0.0, 0.08, 0.08),
    animationKind: 'engine_cycle',
    sliceRadius: 1.68,
    floorY: -1.32,
  };
}
