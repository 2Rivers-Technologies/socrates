import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { MaterialTextureSet } from '../textures.js';
import {
  type BuiltScene,
  type ManagedPart,
  type ScenePartMeta,
  normalizePartKey,
} from '../types.js';

/** Generates a true NACA-2412 cambered airfoil 2D shape (+x = leading edge, -x = trailing edge). */
function createAirfoilShape(chord: number, thickness: number): THREE.Shape {
  const shape = new THREE.Shape();
  const steps = 28;
  const m = 0.025;
  const p = 0.4;

  const upper: Array<[number, number]> = [];
  const lower: Array<[number, number]> = [];

  for (let i = 0; i <= steps; i++) {
    const beta = (i / steps) * Math.PI;
    const xc = 0.5 * (1 - Math.cos(beta));
    const yt =
      5 *
      thickness *
      (0.2969 * Math.sqrt(xc) -
        0.126 * xc -
        0.3516 * xc * xc +
        0.2843 * xc * xc * xc -
        0.1015 * xc * xc * xc * xc);
    const yc =
      xc < p
        ? (m / (p * p)) * (2 * p * xc - xc * xc)
        : (m / ((1 - p) * (1 - p))) * (1 - 2 * p + 2 * p * xc - xc * xc);
    const dyc =
      xc < p
        ? ((2 * m) / (p * p)) * (p - xc)
        : ((2 * m) / ((1 - p) * (1 - p))) * (p - xc);
    const theta = Math.atan(dyc);
    const xPos = (0.35 - xc) * chord;
    upper.push([xPos + yt * Math.sin(theta) * chord, (yc + yt * Math.cos(theta)) * chord]);
    lower.push([xPos - yt * Math.sin(theta) * chord, (yc - yt * Math.cos(theta)) * chord]);
  }

  shape.moveTo(upper[0][0], upper[0][1]);
  for (let i = 1; i < upper.length; i++) shape.lineTo(upper[i][0], upper[i][1]);
  for (let i = lower.length - 1; i >= 0; i--) shape.lineTo(lower[i][0], lower[i][1]);
  shape.closePath();
  return shape;
}

/** Builds a swept, tapered NACA-2412 airfoil wing with blended aerodynamic winglet. */
function buildSweptAirfoilWing(
  side: 'left' | 'right',
  span: number,
  rootChord: number,
  tipChord: number,
  sweep: number,
  dihedral: number,
): THREE.BufferGeometry {
  const sign = side === 'left' ? -1 : 1;
  const airfoil = createAirfoilShape(1.0, 0.135);
  const pts2D = airfoil.getPoints(48);
  const stations = 28;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const ringLen = pts2D.length;

  for (let s = 0; s <= stations; s++) {
    const t = s / stations;
    let x: number;
    let y: number;
    let zOff: number;
    let chord: number;
    let roll = 0;

    if (t <= 0.85) {
      const wt = t / 0.85;
      x = sign * (0.28 + wt * span);
      y = wt * dihedral;
      zOff = -wt * sweep;
      chord = rootChord * (1 - wt) + tipChord * wt;
    } else {
      const lt = (t - 0.85) / 0.15;
      const ang = lt * (Math.PI * 0.44);
      x = sign * (0.28 + span + Math.sin(ang) * 0.14);
      y = dihedral + (1 - Math.cos(ang)) * 0.25 + lt * 0.08;
      zOff = -sweep - lt * 0.12;
      chord = tipChord * (1 - lt * 0.46);
      roll = sign * ang;
    }

    const cosR = Math.cos(roll);
    const sinR = Math.sin(roll);

    for (let j = 0; j < ringLen; j++) {
      const lz = pts2D[j].x * chord;
      const ly = pts2D[j].y * chord;
      const rx = -ly * sinR;
      const ry = ly * cosR;
      positions.push(x + rx, y + ry, zOff + lz);
      uvs.push(t * 2.5, j / ringLen);
    }
  }

  for (let s = 0; s < stations; s++) {
    for (let j = 0; j < ringLen; j++) {
      const jNext = (j + 1) % ringLen;
      const a = s * ringLen + j;
      const b = (s + 1) * ringLen + j;
      const c = (s + 1) * ringLen + jNext;
      const d = s * ringLen + jNext;
      if (side === 'right') {
        indices.push(a, d, b, b, d, c);
      } else {
        indices.push(a, b, d, b, c, d);
      }
    }
  }

  const capRing = (stationIdx: number, flip: boolean): void => {
    const base = stationIdx * ringLen;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (let j = 0; j < ringLen; j++) {
      cx += positions[(base + j) * 3];
      cy += positions[(base + j) * 3 + 1];
      cz += positions[(base + j) * 3 + 2];
    }
    const cIdx = positions.length / 3;
    positions.push(cx / ringLen, cy / ringLen, cz / ringLen);
    uvs.push(0.5, 0.5);
    for (let j = 0; j < ringLen; j++) {
      const jNext = (j + 1) % ringLen;
      if (flip) indices.push(cIdx, base + jNext, base + j);
      else indices.push(cIdx, base + j, base + jNext);
    }
  };
  capRing(0, side === 'right');
  capRing(stations, side === 'left');

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Builds a streamlined lofted carbon UAV blended-body fuselage along Z (+Z nose, -Z tail). */
function buildStreamlinedFuselage(): THREE.BufferGeometry {
  const stations = 40;
  const radial = 40;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let s = 0; s <= stations; s++) {
    const t = s / stations;
    const z = 1.18 - t * 2.23;

    let w: number;
    let h: number;
    let yCenter: number;
    if (t < 0.25) {
      const nt = t / 0.25;
      w = 0.04 + 0.32 * Math.pow(Math.sin(nt * Math.PI * 0.5), 0.72);
      h = 0.04 + 0.20 * Math.pow(Math.sin(nt * Math.PI * 0.5), 0.78);
      yCenter = -0.02 + 0.04 * nt;
    } else if (t < 0.72) {
      const mt = (t - 0.25) / 0.47;
      w = 0.36 - 0.06 * mt * mt;
      h = 0.24 - 0.03 * mt;
      yCenter = 0.02 - 0.01 * mt;
    } else {
      const tt = (t - 0.72) / 0.28;
      w = 0.30 * (1 - 0.50 * tt * tt);
      h = 0.21 * (1 - 0.42 * tt * tt);
      yCenter = 0.01 + 0.02 * tt;
    }

    for (let j = 0; j <= radial; j++) {
      const ang = (j / radial) * Math.PI * 2;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const sx = Math.sign(ca) * Math.pow(Math.abs(ca), 0.82) * w;
      const syScale = sa < 0 ? h * 0.78 : h * 1.08;
      const sy = Math.sign(sa) * Math.pow(Math.abs(sa), 0.85) * syScale + yCenter;
      positions.push(sx, sy, z);
      uvs.push((j / radial) * 2, t * 3);
    }
  }

  const ring = radial + 1;
  for (let s = 0; s < stations; s++) {
    for (let j = 0; j < radial; j++) {
      const a = s * ring + j;
      const b = (s + 1) * ring + j;
      const c = (s + 1) * ring + (j + 1);
      const d = s * ring + (j + 1);
      indices.push(a, d, b, b, d, c);
    }
  }

  const lastBase = stations * ring;
  const tailCenterIdx = positions.length / 3;
  positions.push(0, 0.03, -1.05);
  uvs.push(0.5, 1);
  for (let j = 0; j < radial; j++) {
    indices.push(tailCenterIdx, lastBase + j, lastBase + j + 1);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Builds a flush curved dorsal avionics canopy fairing following the fuselage contour. */
function buildFlushDorsalCanopy(): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(1, 36, 20, 0, Math.PI * 2, 0, Math.PI * 0.46);
  geo.scale(0.24, 0.11, 0.48);
  geo.computeVertexNormals();
  return geo;
}

/** Builds a precision brushless outrunner motor with vented CNC bell + copper stator + pitched prop. */
function buildBrushlessMotorAssembly(options: {
  radius: number;
  height: number;
  blades: number;
  propRadius: number;
  bellMat: THREE.Material;
  copperMat: THREE.Material;
  steelMat: THREE.Material;
  propMat: THREE.Material;
  tipMat: THREE.Material;
}): { motorGroup: THREE.Group; propRotor: THREE.Group } {
  const motorGroup = new THREE.Group();

  const stator = new THREE.Mesh(
    new THREE.CylinderGeometry(options.radius * 0.78, options.radius * 0.78, options.height * 0.72, 28),
    options.copperMat,
  );
  motorGroup.add(stator);

  const bellWall = new THREE.Mesh(
    new THREE.CylinderGeometry(options.radius, options.radius * 0.98, options.height * 0.85, 36, 1, true),
    options.bellMat,
  );
  motorGroup.add(bellWall);

  const topCap = new THREE.Mesh(
    new THREE.CylinderGeometry(options.radius * 0.92, options.radius, options.height * 0.18, 36),
    options.bellMat,
  );
  topCap.position.y = options.height * 0.45;
  const basePlate = new THREE.Mesh(
    new THREE.CylinderGeometry(options.radius * 1.08, options.radius * 1.08, options.height * 0.14, 32),
    options.steelMat,
  );
  basePlate.position.y = -options.height * 0.45;
  motorGroup.add(topCap, basePlate);

  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const rib = new THREE.Mesh(
      new THREE.BoxGeometry(options.radius * 0.08, options.height * 0.56, options.radius * 0.14),
      options.steelMat,
    );
    rib.position.set(Math.cos(a) * options.radius * 0.99, 0, Math.sin(a) * options.radius * 0.99);
    rib.rotation.y = -a;
    motorGroup.add(rib);
  }

  const propRotor = new THREE.Group();
  propRotor.position.y = options.height * 0.62;

  const spinner = new THREE.Mesh(
    new THREE.ConeGeometry(options.radius * 0.56, options.height * 0.82, 28),
    options.steelMat,
  );
  spinner.position.y = options.height * 0.38;
  propRotor.add(spinner);

  const hub = new THREE.Mesh(
    new THREE.CylinderGeometry(options.radius * 0.48, options.radius * 0.52, options.height * 0.24, 24),
    options.propMat,
  );
  propRotor.add(hub);

  const bladeShape = new THREE.Shape();
  bladeShape.moveTo(0, -0.022);
  bladeShape.bezierCurveTo(
    options.propRadius * 0.25,
    -0.068,
    options.propRadius * 0.72,
    -0.056,
    options.propRadius,
    -0.014,
  );
  bladeShape.quadraticCurveTo(options.propRadius * 1.03, 0, options.propRadius, 0.018);
  bladeShape.bezierCurveTo(
    options.propRadius * 0.72,
    0.048,
    options.propRadius * 0.25,
    0.042,
    0,
    0.022,
  );
  bladeShape.closePath();

  const bladeGeo = new THREE.ExtrudeGeometry(bladeShape, {
    depth: 0.015,
    bevelEnabled: true,
    bevelThickness: 0.005,
    bevelSize: 0.005,
    bevelSegments: 3,
    curveSegments: 18,
  });
  bladeGeo.translate(0, 0, -0.0075);

  for (let b = 0; b < options.blades; b++) {
    const holder = new THREE.Group();
    holder.rotation.y = (b / options.blades) * Math.PI * 2;
    const blade = new THREE.Mesh(bladeGeo, options.propMat);
    blade.rotation.x = Math.PI / 2 - 0.34;
    holder.add(blade);

    // Subtle hi-vis aerospace blade safety tip
    const tip = new THREE.Mesh(
      new THREE.BoxGeometry(0.055, 0.036, 0.02),
      options.tipMat,
    );
    tip.position.set(options.propRadius * 0.94, 0, 0);
    tip.rotation.x = Math.PI / 2 - 0.34;
    holder.add(tip);

    propRotor.add(holder);
  }

  motorGroup.add(propRotor);
  return { motorGroup, propRotor };
}

/**
 * Builds a studio-grade high-poly Aerospace UAV CAD Assembly (Fixed-Wing Tactical UAV
 * matching `drone-cad-3d.3d.json` with swept NACA-2412 wings, 3K twill carbon fiber,
 * electro-optical nose gimbal, solidly anchored twin-boom V-tail, internal 6S LiPo + XT60,
 * detailed PCB flight stack, and CNC copper-wound brushless pusher propulsion).
 */
export function buildUavCadScene(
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

  const carbonMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0xd8dde8),
    map: textures.carbonMap,
    normalMap: textures.carbonNormal,
    normalScale: new THREE.Vector2(0.28, 0.28),
    roughnessMap: textures.carbonRoughness,
    roughness: 0.34,
    metalness: 0.2,
    clearcoat: 0.92,
    clearcoatRoughness: 0.12,
    side: THREE.DoubleSide,
    clippingPlanes,
    clipShadows: true,
  });

  const matteWingCarbonMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0xc5cddb),
    map: textures.carbonMap,
    normalMap: textures.carbonNormal,
    normalScale: new THREE.Vector2(0.22, 0.22),
    roughness: 0.4,
    metalness: 0.2,
    clearcoat: 0.62,
    clearcoatRoughness: 0.2,
    side: THREE.DoubleSide,
    clippingPlanes,
    clipShadows: true,
  });

  const anodizedAlumMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0xd0dae6),
    normalMap: textures.brushedMetalNormal,
    normalScale: new THREE.Vector2(0.20, 0.20),
    roughness: 0.2,
    metalness: 0.94,
    clearcoat: 0.3,
    side: THREE.DoubleSide,
    clippingPlanes,
    clipShadows: true,
  });

  const darkMetalMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0x2c3340),
    normalMap: textures.brushedMetalNormal,
    normalScale: new THREE.Vector2(0.5, 0.5),
    roughness: 0.28,
    metalness: 0.86,
    side: THREE.DoubleSide,
    clippingPlanes,
    clipShadows: true,
  });

  const propSatinMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0x4a5568),
    normalMap: textures.brushedMetalNormal,
    normalScale: new THREE.Vector2(0.45, 0.45),
    roughness: 0.24,
    metalness: 0.74,
    clearcoat: 0.48,
    side: THREE.DoubleSide,
    clippingPlanes,
    clipShadows: true,
  });

  const propTipMat = new THREE.MeshStandardMaterial({
    color: 0xf97316,
    roughness: 0.35,
    metalness: 0.1,
    clippingPlanes,
  });

  const redAnodizedMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0xd92b3a),
    normalMap: textures.brushedMetalNormal,
    normalScale: new THREE.Vector2(0.5, 0.5),
    roughness: 0.2,
    metalness: 0.9,
    clearcoat: 0.45,
    side: THREE.DoubleSide,
    clippingPlanes,
    clipShadows: true,
  });

  const copperMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0xd98042),
    map: textures.copperCoilMap,
    normalMap: textures.copperCoilNormal,
    normalScale: new THREE.Vector2(1.0, 1.0),
    roughness: 0.24,
    metalness: 0.94,
    side: THREE.DoubleSide,
    clippingPlanes,
    clipShadows: true,
  });

  const pcbMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0xffffff),
    map: textures.pcbMap,
    normalMap: textures.pcbNormal,
    normalScale: new THREE.Vector2(0.75, 0.75),
    roughness: 0.4,
    metalness: 0.16,
    clearcoat: 0.48,
    clearcoatRoughness: 0.24,
    side: THREE.DoubleSide,
    clippingPlanes,
    clipShadows: true,
  });

  const lipoYellowMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0xe59d18),
    roughness: 0.32,
    metalness: 0.08,
    clearcoat: 0.62,
    clearcoatRoughness: 0.2,
    side: THREE.DoubleSide,
    clippingPlanes,
    clipShadows: true,
  });

  const brassMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0xd9ae4c),
    roughness: 0.24,
    metalness: 0.94,
    clippingPlanes,
  });

  const canopyGlassMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0x0b101b),
    roughness: 0.08,
    metalness: 0.22,
    clearcoat: 1.0,
    clearcoatRoughness: 0.05,
    sheen: 0.22,
    sheenColor: new THREE.Color(0x38bdf8),
    clippingPlanes,
  });

  const opticGlassMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0x111e38),
    roughness: 0.05,
    metalness: 0.15,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    sheen: 0.75,
    sheenColor: new THREE.Color(0x6d5dfc),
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

  // 1. CARBON AIRFRAME MONOCOQUE + FLUSH DORSAL CANOPY + NOSE EO GIMBAL + SOLID TWIN-BOOM V-TAIL
  {
    const info = lookupMeta(
      'fuselage-core',
      ['chassis_core', 'fuselage', 'airframe'],
      'Carbon Airframe Monocoque',
      '#475569',
      'Autoclave-cured 3K twill carbon-fiber monocoque housing the avionics bay, forward battery tray, electro-optical nose turret, and twin-boom V-tail.',
    );
    const grp = new THREE.Group();

    grp.add(new THREE.Mesh(buildStreamlinedFuselage(), carbonMat));

    // Flush aerodynamic smoked-obsidian dorsal avionics canopy dome
    const canopyDome = new THREE.Mesh(buildFlushDorsalCanopy(), canopyGlassMat);
    canopyDome.position.set(0, 0.19, 0.16);
    grp.add(canopyDome);

    // Nose Electro-Optical Gimbal Turret
    const gimbalTurret = new THREE.Group();
    gimbalTurret.position.set(0, -0.09, 0.90);
    const turretBall = new THREE.Mesh(new THREE.SphereGeometry(0.142, 32, 24), darkMetalMat);
    const lensBezel = new THREE.Mesh(
      new THREE.TorusGeometry(0.070, 0.015, 16, 32),
      anodizedAlumMat,
    );
    lensBezel.position.set(0, -0.02, 0.122);
    const lensGlass = new THREE.Mesh(new THREE.SphereGeometry(0.066, 24, 16), opticGlassMat);
    lensGlass.scale.set(1, 1, 0.45);
    lensGlass.position.set(0, -0.02, 0.119);
    const auxLens = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.03, 18), opticGlassMat);
    auxLens.rotation.x = Math.PI / 2;
    auxLens.position.set(0.075, 0.02, 0.102);
    gimbalTurret.add(turretBall, lensBezel, lensGlass, auxLens);
    grp.add(gimbalTurret);

    // Ventral protective carbon belly skid
    const skid = new THREE.Mesh(new RoundedBoxGeometry(0.12, 0.03, 0.88, 3, 0.01), darkMetalMat);
    skid.position.set(0, -0.185, 0.06);
    grp.add(skid);

    // Solidly anchored twin carbon tail booms with fuselage root struts + CNC V-tail clevises
    for (const s of [-1, 1]) {
      // Swept fuselage-to-boom mounting strut
      const strut = new THREE.Mesh(new RoundedBoxGeometry(0.32, 0.042, 0.14, 3, 0.01), darkMetalMat);
      strut.position.set(s * 0.30, 0.02, -0.42);
      strut.rotation.y = -s * 0.24;
      grp.add(strut);

      // Boom pod fairing
      const pod = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.024, 1.06, 18), carbonMat);
      pod.rotation.x = Math.PI / 2;
      pod.position.set(s * 0.42, 0.02, -0.82);
      grp.add(pod);

      // Rear anodized clevis bracket joining boom to V-tail
      const clevis = new THREE.Mesh(new THREE.CylinderGeometry(0.038, 0.036, 0.09, 18), anodizedAlumMat);
      clevis.rotation.x = Math.PI / 2;
      clevis.position.set(s * 0.42, 0.02, -1.32);
      grp.add(clevis);

      // Swept Inverted-V Tail Stabilizer solidly mounted into clevis & meeting at center apex
      const stab = new THREE.Mesh(new RoundedBoxGeometry(0.56, 0.024, 0.24, 3, 0.008), matteWingCarbonMat);
      stab.position.set(s * 0.21, 0.21, -1.36);
      stab.rotation.z = -s * 0.68;
      stab.rotation.y = s * 0.14;
      grp.add(stab);
    }

    // Center V-tail apex joiner fairing
    const apexJoiner = new THREE.Mesh(new RoundedBoxGeometry(0.08, 0.045, 0.24, 3, 0.012), darkMetalMat);
    apexJoiner.position.set(0, 0.385, -1.38);
    grp.add(apexJoiner);

    registerPart(
      info,
      grp,
      new THREE.Vector3(0, 0.0, 0.0),
      new THREE.Vector3(0, 0.24, 0.18),
      false,
      'static',
    );
  }

  // 2. 6S LIPO BATTERY PACK (Forward CG, interior!)
  {
    const info = lookupMeta(
      'lipo-battery',
      ['lipo_battery', 'battery'],
      '6S LiPo Battery (Forward CG)',
      '#f59e0b',
      'High-discharge 6S (22.2 V) LiPo pack positioned forward of the aerodynamic neutral point to guarantee positive static pitch stability.',
    );
    const grp = new THREE.Group();
    grp.position.set(0, -0.02, 0.34);

    const pack = new THREE.Mesh(new RoundedBoxGeometry(0.28, 0.135, 0.48, 5, 0.022), lipoYellowMat);
    grp.add(pack);

    for (const sz of [-0.14, 0.14]) {
      const strap = new THREE.Mesh(new RoundedBoxGeometry(0.292, 0.145, 0.05, 3, 0.008), darkMetalMat);
      strap.position.z = sz;
      grp.add(strap);
    }
    const endCap = new THREE.Mesh(new RoundedBoxGeometry(0.268, 0.125, 0.038, 3, 0.01), darkMetalMat);
    endCap.position.z = -0.245;
    grp.add(endCap);

    const xt60 = new THREE.Mesh(new RoundedBoxGeometry(0.064, 0.04, 0.062, 3, 0.008), lipoYellowMat);
    xt60.position.set(0.055, 0.01, -0.325);
    grp.add(xt60);

    const redLeadMat = new THREE.MeshStandardMaterial({ color: 0xd92626, roughness: 0.45, clippingPlanes });
    const blkLeadMat = new THREE.MeshStandardMaterial({ color: 0x181a1f, roughness: 0.45, clippingPlanes });
    const redLead = new THREE.Mesh(
      new THREE.TubeGeometry(
        new THREE.CatmullRomCurve3([
          new THREE.Vector3(0.038, 0.012, -0.24),
          new THREE.Vector3(0.045, 0.028, -0.28),
          new THREE.Vector3(0.042, 0.012, -0.31),
        ]),
        12,
        0.009,
        8,
      ),
      redLeadMat,
    );
    const blkLead = new THREE.Mesh(
      new THREE.TubeGeometry(
        new THREE.CatmullRomCurve3([
          new THREE.Vector3(0.072, 0.012, -0.24),
          new THREE.Vector3(0.082, 0.028, -0.28),
          new THREE.Vector3(0.070, 0.012, -0.31),
        ]),
        12,
        0.009,
        8,
      ),
      blkLeadMat,
    );
    grp.add(redLead, blkLead);

    registerPart(
      info,
      grp,
      new THREE.Vector3(0, -0.68, 0.36),
      new THREE.Vector3(0, 0, 0),
      true,
      'static',
    );
  }

  // 3. IMU + FLIGHT CONTROLLER PCB STACK (Interior!)
  {
    const info = lookupMeta(
      'flight-controller',
      ['flight_controller', 'avionics'],
      'IMU + Flight Controller PCB',
      '#10b981',
      'Dual-redundant MEMS IMU + STM32H7 flight stack mounted on silicone dampers; executes the 400 Hz discrete PID attitude and airspeed control loop.',
    );
    const grp = new THREE.Group();
    grp.position.set(0, 0.08, -0.10);

    const board = new THREE.Mesh(new RoundedBoxGeometry(0.26, 0.02, 0.26, 3, 0.005), pcbMat);
    const mcu = new THREE.Mesh(new RoundedBoxGeometry(0.078, 0.015, 0.078, 2, 0.003), darkMetalMat);
    mcu.position.set(0, 0.017, 0);
    const imu1 = new THREE.Mesh(new RoundedBoxGeometry(0.036, 0.012, 0.036, 2, 0.002), darkMetalMat);
    imu1.position.set(-0.07, 0.015, 0.052);
    const usbC = new THREE.Mesh(new RoundedBoxGeometry(0.048, 0.02, 0.04, 2, 0.005), anodizedAlumMat);
    usbC.position.set(0.115, 0.016, 0.0);
    grp.add(board, mcu, imu1, usbC);

    for (const sx of [-0.10, 0.10]) {
      for (const sz of [-0.10, 0.10]) {
        const standoff = new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.013, 0.068, 6), brassMat);
        standoff.position.set(sx, -0.026, sz);
        grp.add(standoff);
      }
    }

    const ledMat = new THREE.MeshStandardMaterial({
      color: 0x0ea5e9,
      emissive: 0x38bdf8,
      emissiveIntensity: 2.2,
      roughness: 0.2,
      clippingPlanes,
    });
    const led = new THREE.Mesh(new THREE.SphereGeometry(0.013, 12, 12), ledMat);
    led.position.set(0.078, 0.018, 0.082);
    grp.add(led);

    registerPart(
      info,
      grp,
      new THREE.Vector3(0, 0.78, -0.04),
      new THREE.Vector3(0, 0.02, 0),
      true,
      'static',
      (phase) => {
        ledMat.emissiveIntensity = 1.1 + 1.8 * (Math.sin(phase * Math.PI * 8) * 0.5 + 0.5);
      },
    );
  }

  // 4. LEFT MAIN WING (Swept NACA-2412 + Blended Winglet + Root Joiner Tube + Port Red LED)
  {
    const info = lookupMeta(
      'left-wing',
      ['arm_fl', 'left_wing'],
      'Left Main Wing (NACA-2412)',
      '#64748b',
      'Swept cambered NACA-2412 lifting surface with blended winglet, machined titanium wing-joiner spar, trailing-edge aileron, and port red nav beacon.',
    );
    const grp = new THREE.Group();
    grp.position.set(0, 0.03, 0.04);

    grp.add(new THREE.Mesh(buildSweptAirfoilWing('left', 1.38, 0.56, 0.27, 0.34, 0.07), matteWingCarbonMat));

    // Machined titanium root wing-joiner pin (slotted into fuselage, revealed dramatically on Explode!)
    const joiner = new THREE.Mesh(new THREE.CylinderGeometry(0.019, 0.019, 0.34, 16), anodizedAlumMat);
    joiner.rotation.z = Math.PI / 2;
    joiner.position.set(-0.22, 0.012, 0.02);
    grp.add(joiner);

    const portLed = new THREE.Mesh(
      new THREE.SphereGeometry(0.020, 14, 14),
      new THREE.MeshStandardMaterial({
        color: 0xff2b3a,
        emissive: 0xff1e2d,
        emissiveIntensity: 2.4,
        clippingPlanes,
      }),
    );
    portLed.position.set(-1.66, 0.11, -0.32);
    grp.add(portLed);

    registerPart(
      info,
      grp,
      new THREE.Vector3(-0.68, 0.04, -0.05),
      new THREE.Vector3(-0.98, 0.06, -0.08),
      false,
      'static',
    );
  }

  // 5. RIGHT MAIN WING (Swept NACA-2412 + Forward Pitot-Static Probe + Root Joiner + Green LED)
  {
    const info = lookupMeta(
      'right-wing',
      ['arm_fr', 'right_wing'],
      'Right Main Wing & Pitot Probe',
      '#64748b',
      'Symmetric swept airfoil surface equipped with a forward CNC aluminum Pitot-Static airspeed probe, wing-joiner spar, and starboard green navigation strobe.',
    );
    const grp = new THREE.Group();
    grp.position.set(0, 0.03, 0.04);

    grp.add(new THREE.Mesh(buildSweptAirfoilWing('right', 1.38, 0.56, 0.27, 0.34, 0.07), matteWingCarbonMat));

    // Root wing-joiner pin
    const joiner = new THREE.Mesh(new THREE.CylinderGeometry(0.019, 0.019, 0.34, 16), anodizedAlumMat);
    joiner.rotation.z = Math.PI / 2;
    joiner.position.set(0.22, 0.012, 0.02);
    grp.add(joiner);

    // Forward-pointing CNC Pitot-Static Airspeed Probe mounted flush into the right wing leading edge
    const pitotBase = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.017, 0.07, 14), darkMetalMat);
    pitotBase.rotation.x = Math.PI / 2;
    pitotBase.position.set(0.84, 0.048, 0.10);
    const pitotTube = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.010, 0.30, 16), anodizedAlumMat);
    pitotTube.rotation.x = Math.PI / 2;
    pitotTube.position.set(0.84, 0.048, 0.24);
    grp.add(pitotBase, pitotTube);

    const stbdLed = new THREE.Mesh(
      new THREE.SphereGeometry(0.020, 14, 14),
      new THREE.MeshStandardMaterial({
        color: 0x10e56b,
        emissive: 0x10e56b,
        emissiveIntensity: 2.4,
        clippingPlanes,
      }),
    );
    stbdLed.position.set(1.66, 0.11, -0.32);
    grp.add(stbdLed);

    registerPart(
      info,
      grp,
      new THREE.Vector3(0.68, 0.04, -0.05),
      new THREE.Vector3(0.98, 0.06, -0.08),
      false,
      'static',
    );
  }

  // 6. REAR BRUSHLESS PUSHER MOTOR + COPPER STATOR + PITCHED AERODYNAMIC PROPELLER
  {
    const info = lookupMeta(
      'pusher-motor',
      ['motor_fl', 'pusher_motor', 'propulsion'],
      'Brushless Pusher Outrunner & Prop',
      '#ef4444',
      'High-efficiency CNC-vented brushless outrunner motor with wound copper stator poles, aluminum spinner cone, and pitched 2-blade carbon pusher propeller.',
    );
    const grp = new THREE.Group();
    grp.position.set(0, 0.03, -1.08);

    const { motorGroup, propRotor } = buildBrushlessMotorAssembly({
      radius: 0.135,
      height: 0.18,
      blades: 2,
      propRadius: 0.54,
      bellMat: redAnodizedMat,
      copperMat,
      steelMat: anodizedAlumMat,
      propMat: propSatinMat,
      tipMat: propTipMat,
    });
    motorGroup.rotation.x = -Math.PI / 2;
    grp.add(motorGroup);

    registerPart(
      info,
      grp,
      new THREE.Vector3(0, 0.02, -0.62),
      new THREE.Vector3(0, 0.04, -0.06),
      false,
      'rotor',
      (_phase, dt) => {
        propRotor.rotation.y += dt * 14.5;
      },
    );
  }

  return {
    root,
    parts: managedParts,
    defaultCameraPos: new THREE.Vector3(2.95, 1.55, 3.35),
    defaultTarget: new THREE.Vector3(0.0, 0.0, -0.10),
    animationKind: 'exploded_assembly',
    sliceRadius: 1.85,
    floorY: -0.92,
  };
}
