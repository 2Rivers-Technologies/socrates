import * as THREE from 'three';
import type { MaterialTextureSet } from '../textures.js';
import {
  type BuiltScene,
  type ManagedPart,
  type ScenePartMeta,
  normalizePartKey,
} from '../types.js';

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** Smooth pseudo-noise for organic anatomical surface relief. */
function organicNoise3(x: number, y: number, z: number): number {
  return (
    Math.sin(x * 4.7 + y * 3.1) * Math.cos(z * 4.3 - y * 2.5) * 0.5 +
    Math.sin(x * 11.3 - z * 9.7 + y * 6.1) * 0.25 +
    Math.cos(y * 14.2 + x * 8.4 - z * 7.9) * 0.15
  );
}

/**
 * Builds a thick-walled, smooth tapered organic blood vessel tube along a 3D Catmull-Rom curve.
 * Includes a subtle bevelled lumen lip at open ends so ostia look realistic and substantial.
 */
function buildTaperedTube(
  points: THREE.Vector3[],
  rStart: number,
  rEnd: number,
  tubularSegments = 56,
  radialSegments = 22,
  flareStart = 0,
  flareEnd = 0,
  openEnds = true,
): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(points, false, 'catmullrom', 0.5);
  const frames = curve.computeFrenetFrames(tubularSegments, false);
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= tubularSegments; i++) {
    const t = i / tubularSegments;
    const P = curve.getPointAt(t);
    const N = frames.normals[i];
    const B = frames.binormals[i];
    let r = rStart * (1 - t) + rEnd * t;
    if (flareStart > 0 && t < 0.14) {
      r += flareStart * Math.pow(1 - t / 0.14, 2);
    }
    if (flareEnd > 0 && t > 0.86) {
      r += flareEnd * Math.pow((t - 0.86) / 0.14, 2);
    }
    r *= 1 + 0.018 * Math.sin(t * Math.PI * 5);

    for (let j = 0; j <= radialSegments; j++) {
      const v = (j / radialSegments) * Math.PI * 2;
      const cos = Math.cos(v);
      const sin = Math.sin(v);
      const nx = cos * N.x + sin * B.x;
      const ny = cos * N.y + sin * B.y;
      const nz = cos * N.z + sin * B.z;
      positions.push(P.x + r * nx, P.y + r * ny, P.z + r * nz);
      uvs.push(j / radialSegments, t * 3);
    }
  }

  const ring = radialSegments + 1;
  for (let i = 0; i < tubularSegments; i++) {
    for (let j = 0; j < radialSegments; j++) {
      const a = i * ring + j;
      const b = (i + 1) * ring + j;
      const c = (i + 1) * ring + (j + 1);
      const d = i * ring + (j + 1);
      indices.push(a, b, d, b, c, d);
    }
  }

  if (openEnds) {
    // Add an inward-rolled bevelled lumen lip at the distal end so open vessels look thick-walled
    const P = curve.getPointAt(1);
    const T = curve.getTangentAt(1);
    const N = frames.normals[tubularSegments];
    const B = frames.binormals[tubularSegments];
    const rLip = (rEnd + flareEnd) * 0.78;
    const lipBase = positions.length / 3;
    for (let j = 0; j <= radialSegments; j++) {
      const v = (j / radialSegments) * Math.PI * 2;
      const nx = Math.cos(v) * N.x + Math.sin(v) * B.x;
      const ny = Math.cos(v) * N.y + Math.sin(v) * B.y;
      const nz = Math.cos(v) * N.z + Math.sin(v) * B.z;
      positions.push(
        P.x + rLip * nx - T.x * 0.04,
        P.y + rLip * ny - T.y * 0.04,
        P.z + rLip * nz - T.z * 0.04,
      );
      uvs.push(j / radialSegments, 3.15);
    }
    const lastRing = tubularSegments * ring;
    for (let j = 0; j < radialSegments; j++) {
      const a = lastRing + j;
      const b = lipBase + j;
      const c = lipBase + j + 1;
      const d = lastRing + j + 1;
      indices.push(a, b, d, b, c, d);
    }
  } else {
    const startP = curve.getPointAt(0);
    const startIdx = positions.length / 3;
    positions.push(startP.x, startP.y, startP.z);
    uvs.push(0.5, 0);
    for (let j = 0; j < radialSegments; j++) {
      indices.push(startIdx, j + 1, j);
    }
    const endP = curve.getPointAt(1);
    const endIdx = positions.length / 3;
    positions.push(endP.x, endP.y, endP.z);
    uvs.push(0.5, 1);
    const lastRing = tubularSegments * ring;
    for (let j = 0; j < radialSegments; j++) {
      indices.push(endIdx, lastRing + j, lastRing + j + 1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Sculpted organic Left Ventricle forming the classic rounded cardiac apex. */
function buildSculptedLeftVentricle(inner = false): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(1, inner ? 48 : 80, inner ? 36 : 64);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const scale = inner ? 0.72 : 1.0;

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);

    const apicalT = Math.max(0, -y);
    const taper = 1.0 - 0.50 * Math.pow(apicalT, 1.55);
    const baseSoft = y > 0 ? 1.0 - 0.12 * y * y : 1.0;

    let sx = x * 0.58 * taper * baseSoft;
    let sy = y * 0.86;
    let sz = z * 0.55 * taper * baseSoft;

    // Gentle anatomical leftward-anterior apical lean
    sx += Math.pow(apicalT, 1.35) * 0.22;
    sz += Math.pow(apicalT, 1.45) * 0.11;

    // Smooth septal flattening on the -X face (no hard kink)
    const septalMask = smoothstep(-0.08, -0.34, sx);
    sx = sx * (1 - septalMask * 0.34) - 0.04 * septalMask;

    const relief = inner
      ? 0.032 * organicNoise3(sx * 4.5, sy * 4.5, sz * 4.5)
      : 0.015 * organicNoise3(sx * 2.2, sy * 2.2, sz * 2.2);

    pos.setXYZ(
      i,
      (sx + relief * x) * scale + 0.19,
      (sy + relief * y) * scale - 0.34,
      (sz + relief * z) * scale + 0.02,
    );
  }

  geo.computeVertexNormals();
  return geo;
}

/** Smooth crescentic Right Ventricle blending cleanly into the apex & pulmonary infundibulum. */
function buildSculptedRightVentricle(inner = false): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(1, inner ? 44 : 72, inner ? 32 : 56);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const scale = inner ? 0.80 : 1.0;

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);

    const apicalT = Math.max(0, -y);
    const superiorT = Math.max(0, y);
    // Smoothly curve the lower-right acute margin inward toward the apex (no jagged bottom wedge!)
    const taper = 1.0 - 0.62 * Math.pow(apicalT, 1.42);

    let sx = x * 0.54 * taper;
    let sy = y * 0.72;
    let sz = z * 0.44 * taper;

    // Conus arteriosus / infundibulum tapering up smoothly into the pulmonary trunk
    const infund = Math.pow(superiorT, 1.35);
    sx += infund * 0.26;
    sz += infund * 0.10;

    // Smooth curve toward the anterior-inferior apex so LV & RV read as one cohesive heart
    sx += Math.pow(apicalT, 1.25) * 0.44;
    sy += Math.pow(apicalT, 2.0) * 0.06;
    sz += smoothstep(-0.1, 0.45, x) * 0.08 * (1 - apicalT * 0.5);

    // Smooth posterior concavity
    const backMask = smoothstep(-0.12, -0.40, z);
    sz *= 1 - backMask * 0.22;

    const relief = inner
      ? 0.026 * organicNoise3(sx * 4.2, sy * 4.2, sz * 4.2)
      : 0.014 * organicNoise3(sx * 2.4, sy * 2.4, sz * 2.4);

    pos.setXYZ(
      i,
      (sx + relief * x) * scale - 0.24,
      (sy + relief * y) * scale - 0.23,
      (sz + relief * z) * scale + 0.14,
    );
  }

  geo.computeVertexNormals();
  return geo;
}

/** Smoothly sculpted Atrial chamber + organic auricular appendage (zero crease!). */
function buildAtriumWithAuricle(side: 'left' | 'right'): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(1, 56, 44);
  const pos = geo.attributes.position as THREE.BufferAttribute;

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);

    if (side === 'right') {
      let sx = x * 0.43;
      let sy = y * 0.45;
      let sz = z * 0.41;
      // Smooth Gaussian-like right auricle wrapping anteriorly over the aortic root
      const ear =
        smoothstep(-0.05, 0.85, z) *
        smoothstep(-0.65, 0.25, y) *
        smoothstep(0.95, 0.15, y);
      sx += ear * 0.24;
      sz += ear * 0.14;
      sy += ear * 0.05;
      // Subtle pectinate surface texture on auricle
      const pectinate = Math.sin((y * 16 + z * 8)) * 0.011 * ear;
      sz += pectinate;

      const n = 0.012 * organicNoise3(sx * 3.5, sy * 3.5, sz * 3.5);
      pos.setXYZ(i, sx + n * x - 0.49, sy + n * y + 0.26, sz + n * z - 0.05);
    } else {
      let sx = x * 0.44;
      let sy = y * 0.36;
      let sz = z * 0.36;
      // Smooth left auricular appendage peeking anteriorly-left
      const ear = smoothstep(0.0, 0.9, x) * smoothstep(-0.1, 0.85, z);
      sx += ear * 0.28;
      sz += ear * 0.26;
      sy -= ear * 0.09;
      const scallop = Math.sin((x + z) * 14) * 0.012 * ear;
      sy += scallop;

      const n = 0.012 * organicNoise3(sx * 3.5, sy * 3.5, sz * 3.5);
      pos.setXYZ(i, sx + n * x + 0.26, sy + n * y + 0.37, sz + n * z - 0.31);
    }
  }
  geo.computeVertexNormals();
  return geo;
}

/** Sculpted curved muscular Interventricular Septum recessed cleanly inside the ventricular walls. */
function buildInterventricularSeptum(): THREE.BufferGeometry {
  const geo = new THREE.BoxGeometry(0.16, 0.96, 0.56, 12, 32, 24);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);

    const ny = y / 0.48;
    const nz = z / 0.28;
    const radial = Math.min(1, Math.hypot(ny * 0.88, nz * 0.92));
    const edgePinch = Math.cos(radial * Math.PI * 0.48);
    x *= Math.max(0.18, edgePinch);

    const bow = -0.11 * (1 - ny * ny * 0.55) * (1 - nz * nz * 0.45);
    const oblique = -ny * 0.14;
    const n = 0.012 * organicNoise3(x * 5, y * 5, z * 5);

    pos.setXYZ(i, x + bow + oblique + n + 0.01, y - 0.28, z + 0.04);
  }
  geo.computeVertexNormals();
  return geo;
}

/** Builds a realistic multi-cusp heart valve with fibrous annulus and optional chordae tendineae. */
function buildValveAssembly(options: {
  cusps: number;
  radius: number;
  position: THREE.Vector3;
  rotation: THREE.Euler;
  valveMat: THREE.Material;
  chordaeMat?: THREE.Material;
  papillaryTargets?: THREE.Vector3[];
}): { group: THREE.Group; leafletPivots: THREE.Group[] } {
  const group = new THREE.Group();
  group.position.copy(options.position);
  group.rotation.copy(options.rotation);

  const annulus = new THREE.Mesh(
    new THREE.TorusGeometry(options.radius, options.radius * 0.15, 16, 40),
    options.valveMat,
  );
  annulus.rotation.x = Math.PI / 2;
  group.add(annulus);

  const leafletPivots: THREE.Group[] = [];
  const arcStep = (Math.PI * 2) / options.cusps;

  for (let c = 0; c < options.cusps; c++) {
    const angle = c * arcStep;
    const pivot = new THREE.Group();
    pivot.position.set(
      Math.cos(angle) * options.radius * 0.86,
      0,
      Math.sin(angle) * options.radius * 0.86,
    );
    pivot.rotation.y = -angle;

    const leafletGeo = new THREE.SphereGeometry(
      options.radius * 0.78,
      20,
      14,
      0,
      Math.PI * 0.92,
      0,
      Math.PI * 0.52,
    );
    leafletGeo.scale(0.85, 0.42, 0.92);
    const leaflet = new THREE.Mesh(leafletGeo, options.valveMat);
    leaflet.position.set(-options.radius * 0.46, -0.02, 0);
    leaflet.rotation.z = Math.PI * 0.18;
    pivot.add(leaflet);

    group.add(pivot);
    leafletPivots.push(pivot);

    if (options.chordaeMat && options.papillaryTargets && options.papillaryTargets.length > 0) {
      const strands = 4;
      for (let s = 0; s < strands; s++) {
        const subAngle = angle + ((s - (strands - 1) / 2) / strands) * arcStep * 0.75;
        const topPt = new THREE.Vector3(
          Math.cos(subAngle) * options.radius * 0.56,
          -0.06,
          Math.sin(subAngle) * options.radius * 0.56,
        );
        const pap = options.papillaryTargets[c % options.papillaryTargets.length];
        const midPt = topPt.clone().lerp(pap, 0.5);
        midPt.x += (s - 1.5) * 0.015;
        const chordGeo = buildTaperedTube([topPt, midPt, pap], 0.007, 0.01, 10, 6, 0, 0, false);
        group.add(new THREE.Mesh(chordGeo, options.chordaeMat));
      }
    }
  }

  return { group, leafletPivots };
}

/**
 * Builds the studio-grade high-poly Anatomical Human Heart (~65k smooth triangles)
 * with physiologically accurate Wiggers cardiac cycle animation, internal cavities,
 * papillary muscles, valves + chordae tendineae, great vessels, and coronary tree.
 */
export function buildAnatomicalHeartScene(
  textures: MaterialTextureSet,
  clippingPlanes: THREE.Plane[],
  metaParts?: ScenePartMeta[],
): BuiltScene {
  const root = new THREE.Group();
  const managedParts: ManagedPart[] = [];

  const metaMap = new Map<string, ScenePartMeta>();
  if (metaParts) {
    for (const p of metaParts) {
      metaMap.set(normalizePartKey(p.id), p);
    }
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
    return {
      id: canonicalId,
      label: fallbackLabel,
      color: fallbackColor,
      description: fallbackDesc,
    };
  };

  const makeTissueMat = (
    hex: number,
    roughness = 0.32,
    clearcoat = 0.78,
    doubleSided = true,
  ): THREE.MeshPhysicalMaterial =>
    new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(hex),
      map: textures.myocardiumMap,
      normalMap: textures.myocardiumNormal,
      normalScale: new THREE.Vector2(0.24, 0.24),
      roughnessMap: textures.myocardiumRoughness,
      roughness,
      metalness: 0.02,
      clearcoat,
      clearcoatRoughness: 0.17,
      sheen: 0.48,
      sheenRoughness: 0.45,
      sheenColor: new THREE.Color(0xffb8bd),
      side: doubleSided ? THREE.DoubleSide : THREE.FrontSide,
      clippingPlanes,
      clipShadows: true,
    });

  const endocardiumMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0x942a39),
    map: textures.endocardiumMap,
    normalMap: textures.endocardiumNormal,
    normalScale: new THREE.Vector2(1.15, 1.15),
    roughness: 0.4,
    metalness: 0.0,
    clearcoat: 0.62,
    clearcoatRoughness: 0.22,
    side: THREE.DoubleSide,
    clippingPlanes,
    clipShadows: true,
  });

  const aortaMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0xd24b53),
    normalMap: textures.vesselNormal,
    normalScale: new THREE.Vector2(0.55, 0.55),
    roughness: 0.3,
    metalness: 0.02,
    clearcoat: 0.68,
    clearcoatRoughness: 0.2,
    sheen: 0.35,
    sheenColor: new THREE.Color(0xffccd0),
    side: THREE.DoubleSide,
    clippingPlanes,
    clipShadows: true,
  });

  const pulmonaryArteryMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0x526596),
    normalMap: textures.vesselNormal,
    normalScale: new THREE.Vector2(0.55, 0.55),
    roughness: 0.34,
    metalness: 0.02,
    clearcoat: 0.62,
    clearcoatRoughness: 0.24,
    sheen: 0.32,
    sheenColor: new THREE.Color(0xa6bbf0),
    side: THREE.DoubleSide,
    clippingPlanes,
    clipShadows: true,
  });

  const venaCavaMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0x3f507d),
    normalMap: textures.vesselNormal,
    normalScale: new THREE.Vector2(0.5, 0.5),
    roughness: 0.36,
    metalness: 0.02,
    clearcoat: 0.54,
    clearcoatRoughness: 0.26,
    side: THREE.DoubleSide,
    clippingPlanes,
    clipShadows: true,
  });

  const coronaryArteryMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0xd92534),
    normalMap: textures.vesselNormal,
    normalScale: new THREE.Vector2(0.4, 0.4),
    roughness: 0.22,
    metalness: 0.04,
    clearcoat: 0.86,
    clearcoatRoughness: 0.14,
    side: THREE.DoubleSide,
    clippingPlanes,
    clipShadows: true,
  });

  const coronaryVeinMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0x3b487d),
    normalMap: textures.vesselNormal,
    normalScale: new THREE.Vector2(0.4, 0.4),
    roughness: 0.26,
    metalness: 0.03,
    clearcoat: 0.74,
    clearcoatRoughness: 0.18,
    side: THREE.DoubleSide,
    clippingPlanes,
    clipShadows: true,
  });

  const adiposeMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0xdfbf74),
    normalMap: textures.myocardiumNormal,
    normalScale: new THREE.Vector2(0.6, 0.6),
    roughness: 0.36,
    metalness: 0.0,
    clearcoat: 0.55,
    clearcoatRoughness: 0.26,
    side: THREE.DoubleSide,
    clippingPlanes,
    clipShadows: true,
  });

  const valveMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0xf2e7d2),
    map: textures.valveMap,
    normalMap: textures.valveNormal,
    normalScale: new THREE.Vector2(0.7, 0.7),
    roughness: 0.26,
    metalness: 0.0,
    clearcoat: 0.74,
    clearcoatRoughness: 0.18,
    sheen: 0.52,
    sheenColor: new THREE.Color(0xffffff),
    side: THREE.DoubleSide,
    clippingPlanes,
    clipShadows: true,
  });

  const chordaeMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0xf4efe4),
    roughness: 0.25,
    clearcoat: 0.75,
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

  // 1. LEFT VENTRICLE
  {
    const info = lookupMeta(
      'left-ventricle',
      ['left_ventricle', 'lv'],
      'Left Ventricle (LV)',
      '#b83240',
      'Thick-walled systemic pumping chamber (12–15 mm myocardium) generating peak systolic pressure >120 mmHg to perfuse the systemic circulation.',
    );
    const grp = new THREE.Group();
    grp.add(
      new THREE.Mesh(buildSculptedLeftVentricle(false), makeTissueMat(0xb83542, 0.34, 0.72)),
      new THREE.Mesh(buildSculptedLeftVentricle(true), endocardiumMat),
    );
    const papGeo = new THREE.ConeGeometry(0.072, 0.32, 18, 8);
    const papAnt = new THREE.Mesh(papGeo, endocardiumMat);
    papAnt.position.set(0.30, -0.56, 0.13);
    papAnt.rotation.z = 0.25;
    const papPost = new THREE.Mesh(papGeo, endocardiumMat);
    papPost.position.set(0.22, -0.58, -0.13);
    papPost.rotation.z = 0.18;
    grp.add(papAnt, papPost);

    registerPart(
      info,
      grp,
      new THREE.Vector3(0.72, -0.32, 0.16),
      new THREE.Vector3(0.56, -0.44, 0.22),
      false,
      'ventricles',
    );
  }

  // 2. RIGHT VENTRICLE
  {
    const info = lookupMeta(
      'right-ventricle',
      ['right_ventricle', 'rv'],
      'Right Ventricle (RV)',
      '#9d3a51',
      'Crescentic low-pressure chamber (3–5 mm wall) wrapping anteriorly around the LV and ejecting venous blood via the infundibulum into the pulmonary trunk.',
    );
    const grp = new THREE.Group();
    grp.add(
      new THREE.Mesh(buildSculptedRightVentricle(false), makeTissueMat(0xa53b52, 0.36, 0.68)),
      new THREE.Mesh(buildSculptedRightVentricle(true), endocardiumMat),
    );

    registerPart(
      info,
      grp,
      new THREE.Vector3(-0.72, -0.26, 0.32),
      new THREE.Vector3(-0.46, -0.32, 0.36),
      false,
      'ventricles',
    );
  }

  // 3. INTERVENTRICULAR SEPTUM
  {
    const info = lookupMeta(
      'iv-septum',
      ['iv_septum', 'interventricular_septum'],
      'Interventricular Septum',
      '#8f2939',
      'Thick curved muscular septum dividing the high-pressure LV from the low-pressure RV; carries the left & right bundle branches of the His-Purkinje system.',
    );
    const grp = new THREE.Group();
    grp.add(new THREE.Mesh(buildInterventricularSeptum(), makeTissueMat(0x942a3a, 0.42, 0.55)));
    registerPart(
      info,
      grp,
      new THREE.Vector3(0.0, -0.62, -0.38),
      new THREE.Vector3(0.0, -0.30, 0.06),
      true,
      'ventricles',
    );
  }

  // 4. LEFT ATRIUM + 4 PULMONARY VEINS
  {
    const info = lookupMeta(
      'left-atrium',
      ['left_atrium', 'la'],
      'Left Atrium (LA) & Pulmonary Veins',
      '#c74b52',
      'Posterior-superior oxygenated chamber receiving blood from the four pulmonary veins and emptying into the LV across the mitral valve.',
    );
    const grp = new THREE.Group();
    grp.add(new THREE.Mesh(buildAtriumWithAuricle('left'), makeTissueMat(0xc54850, 0.36, 0.66)));

    const pvPaths: THREE.Vector3[][] = [
      [new THREE.Vector3(0.44, 0.50, -0.35), new THREE.Vector3(0.74, 0.56, -0.42), new THREE.Vector3(0.95, 0.60, -0.46)],
      [new THREE.Vector3(0.45, 0.31, -0.39), new THREE.Vector3(0.73, 0.29, -0.46), new THREE.Vector3(0.92, 0.27, -0.50)],
      [new THREE.Vector3(0.02, 0.49, -0.40), new THREE.Vector3(-0.34, 0.52, -0.46), new THREE.Vector3(-0.60, 0.54, -0.48)],
      [new THREE.Vector3(0.04, 0.30, -0.42), new THREE.Vector3(-0.32, 0.28, -0.48), new THREE.Vector3(-0.56, 0.26, -0.50)],
    ];
    for (const pts of pvPaths) {
      grp.add(new THREE.Mesh(buildTaperedTube(pts, 0.09, 0.078, 24, 18, 0.018, 0.014), aortaMat));
    }

    registerPart(
      info,
      grp,
      new THREE.Vector3(0.68, 0.50, -0.48),
      new THREE.Vector3(0.56, 0.42, -0.18),
      false,
      'atria',
    );
  }

  // 5. RIGHT ATRIUM + SVC & IVC
  {
    const info = lookupMeta(
      'right-atrium',
      ['right_atrium', 'ra'],
      'Right Atrium (RA) & Venae Cavae',
      '#4f628e',
      'Receives systemic venous return via the Superior & Inferior Vena Cava and coronary sinus; houses the SA pacemaker node near the SVC junction.',
    );
    const grp = new THREE.Group();
    grp.add(new THREE.Mesh(buildAtriumWithAuricle('right'), makeTissueMat(0x5c4c72, 0.38, 0.62)));

    const svc = buildTaperedTube(
      [
        new THREE.Vector3(-0.49, 0.46, -0.08),
        new THREE.Vector3(-0.49, 0.84, -0.10),
        new THREE.Vector3(-0.47, 1.22, -0.12),
      ],
      0.16,
      0.145,
      32,
      22,
      0.026,
      0.014,
    );
    const ivc = buildTaperedTube(
      [
        new THREE.Vector3(-0.47, -0.02, -0.22),
        new THREE.Vector3(-0.46, -0.32, -0.25),
        new THREE.Vector3(-0.45, -0.58, -0.27),
      ],
      0.17,
      0.158,
      24,
      20,
      0.02,
      0.014,
    );
    grp.add(new THREE.Mesh(svc, venaCavaMat), new THREE.Mesh(ivc, venaCavaMat));

    registerPart(
      info,
      grp,
      new THREE.Vector3(-0.74, 0.46, -0.22),
      new THREE.Vector3(-0.60, 0.34, 0.08),
      false,
      'atria',
    );
  }

  // 6. ASCENDING AORTA, AORTIC ARCH & 3 SUPERIOR BRANCHES
  {
    const info = lookupMeta(
      'aortic-arch',
      ['aortic_arch', 'aorta'],
      'Ascending Aorta & Aortic Arch',
      '#d44852',
      'Elastic systemic conduit buffering pulsatile LV ejection (Windkessel effect), giving off the brachiocephalic, left common carotid, and left subclavian arteries.',
    );
    const grp = new THREE.Group();

    const mainArch = buildTaperedTube(
      [
        new THREE.Vector3(0.06, 0.14, 0.04),
        new THREE.Vector3(-0.08, 0.55, 0.08),
        new THREE.Vector3(-0.06, 0.92, 0.0),
        new THREE.Vector3(0.14, 1.04, -0.16),
        new THREE.Vector3(0.32, 0.86, -0.36),
        new THREE.Vector3(0.28, 0.24, -0.52),
        new THREE.Vector3(0.22, -0.76, -0.54),
      ],
      0.18,
      0.142,
      72,
      28,
      0.032,
      0.01,
    );
    const brachiocephalic = buildTaperedTube(
      [
        new THREE.Vector3(-0.04, 0.94, 0.0),
        new THREE.Vector3(-0.11, 1.20, 0.0),
        new THREE.Vector3(-0.16, 1.40, -0.02),
      ],
      0.072,
      0.060,
      22,
      18,
      0.018,
      0.008,
    );
    const leftCarotid = buildTaperedTube(
      [
        new THREE.Vector3(0.09, 1.02, -0.10),
        new THREE.Vector3(0.10, 1.28, -0.12),
        new THREE.Vector3(0.11, 1.46, -0.14),
      ],
      0.054,
      0.046,
      22,
      18,
      0.014,
      0.007,
    );
    const leftSubclavian = buildTaperedTube(
      [
        new THREE.Vector3(0.23, 0.99, -0.22),
        new THREE.Vector3(0.29, 1.24, -0.25),
        new THREE.Vector3(0.36, 1.42, -0.28),
      ],
      0.060,
      0.050,
      22,
      18,
      0.015,
      0.007,
    );
    grp.add(
      new THREE.Mesh(mainArch, aortaMat),
      new THREE.Mesh(brachiocephalic, aortaMat),
      new THREE.Mesh(leftCarotid, aortaMat),
      new THREE.Mesh(leftSubclavian, aortaMat),
    );

    registerPart(
      info,
      grp,
      new THREE.Vector3(0.08, 0.88, -0.18),
      new THREE.Vector3(0.04, 1.04, -0.02),
      false,
      'vessels',
    );
  }

  // 7. PULMONARY TRUNK & BIFURCATION
  {
    const info = lookupMeta(
      'pulmonary-artery',
      ['pulmonary_artery', 'pulmonary_trunk'],
      'Pulmonary Trunk & Arteries',
      '#52689b',
      'Emerges anteriorly from the RV infundibulum, spiraling in front of the ascending aorta before bifurcating under the aortic arch into left and right pulmonary arteries.',
    );
    const grp = new THREE.Group();

    const trunk = buildTaperedTube(
      [
        new THREE.Vector3(-0.08, 0.22, 0.29),
        new THREE.Vector3(0.02, 0.51, 0.25),
        new THREE.Vector3(0.14, 0.70, 0.10),
      ],
      0.165,
      0.142,
      36,
      24,
      0.028,
      0.01,
    );
    const leftPA = buildTaperedTube(
      [
        new THREE.Vector3(0.12, 0.69, 0.08),
        new THREE.Vector3(0.45, 0.70, -0.04),
        new THREE.Vector3(0.82, 0.66, -0.14),
      ],
      0.122,
      0.102,
      28,
      20,
      0.014,
      0.012,
    );
    const rightPA = buildTaperedTube(
      [
        new THREE.Vector3(0.10, 0.68, 0.06),
        new THREE.Vector3(-0.26, 0.66, -0.16),
        new THREE.Vector3(-0.72, 0.62, -0.24),
      ],
      0.122,
      0.102,
      28,
      20,
      0.014,
      0.012,
    );
    grp.add(
      new THREE.Mesh(trunk, pulmonaryArteryMat),
      new THREE.Mesh(leftPA, pulmonaryArteryMat),
      new THREE.Mesh(rightPA, pulmonaryArteryMat),
    );

    registerPart(
      info,
      grp,
      new THREE.Vector3(0.12, 0.72, 0.48),
      new THREE.Vector3(0.08, 0.64, 0.22),
      false,
      'vessels',
    );
  }

  // 8. CORONARY VASCULAR TREE (Snug epicardial contour wrapping!)
  {
    const info = lookupMeta(
      'lad-coronary',
      ['lad_coronary', 'coronary_arteries'],
      'Coronary Arterial Tree (LAD / LCx / RCA)',
      '#e02838',
      'Epicardial vessels supplying oxygenated myocardium during diastole; the LAD perfuses the anterior LV wall and anterior two-thirds of the interventricular septum.',
    );
    const grp = new THREE.Group();

    // LAD tightly hugging the sculpted anterior interventricular sulcus on the epicardial surface
    const ladPts = [
      new THREE.Vector3(0.12, 0.24, 0.34),
      new THREE.Vector3(0.06, 0.04, 0.51),
      new THREE.Vector3(0.10, -0.22, 0.55),
      new THREE.Vector3(0.19, -0.52, 0.49),
      new THREE.Vector3(0.31, -0.82, 0.36),
      new THREE.Vector3(0.40, -1.01, 0.22),
    ];
    grp.add(new THREE.Mesh(buildTaperedTube(ladPts, 0.026, 0.009, 44, 14, 0, 0, false), coronaryArteryMat));

    // Gently curving diagonal branches hugging the anterior-lateral LV epicardium
    const d1Pts = [
      new THREE.Vector3(0.08, -0.08, 0.53),
      new THREE.Vector3(0.30, -0.20, 0.53),
      new THREE.Vector3(0.52, -0.36, 0.41),
      new THREE.Vector3(0.66, -0.52, 0.22),
    ];
    const d2Pts = [
      new THREE.Vector3(0.16, -0.40, 0.52),
      new THREE.Vector3(0.36, -0.52, 0.45),
      new THREE.Vector3(0.53, -0.66, 0.30),
    ];
    grp.add(
      new THREE.Mesh(buildTaperedTube(d1Pts, 0.017, 0.006, 28, 12, 0, 0, false), coronaryArteryMat),
      new THREE.Mesh(buildTaperedTube(d2Pts, 0.015, 0.006, 24, 12, 0, 0, false), coronaryArteryMat),
    );

    // LCx wrapping left AV sulcus
    const lcxPts = [
      new THREE.Vector3(0.12, 0.24, 0.34),
      new THREE.Vector3(0.44, 0.18, 0.28),
      new THREE.Vector3(0.66, 0.05, 0.05),
      new THREE.Vector3(0.64, -0.09, -0.24),
      new THREE.Vector3(0.40, -0.18, -0.44),
    ];
    // RCA wrapping right AV sulcus
    const rcaPts = [
      new THREE.Vector3(-0.08, 0.22, 0.31),
      new THREE.Vector3(-0.37, 0.12, 0.40),
      new THREE.Vector3(-0.62, -0.04, 0.35),
      new THREE.Vector3(-0.67, -0.24, 0.17),
      new THREE.Vector3(-0.52, -0.44, -0.12),
    ];
    // Great Cardiac Vein paired right beside LAD
    const gcvPts = [
      new THREE.Vector3(0.35, -0.88, 0.32),
      new THREE.Vector3(0.23, -0.52, 0.48),
      new THREE.Vector3(0.14, -0.20, 0.54),
      new THREE.Vector3(0.14, 0.07, 0.47),
      new THREE.Vector3(0.42, 0.14, 0.25),
      new THREE.Vector3(0.62, 0.02, -0.02),
    ];
    grp.add(
      new THREE.Mesh(buildTaperedTube(lcxPts, 0.024, 0.009, 36, 12, 0, 0, false), coronaryArteryMat),
      new THREE.Mesh(buildTaperedTube(rcaPts, 0.024, 0.009, 36, 12, 0, 0, false), coronaryArteryMat),
      new THREE.Mesh(buildTaperedTube(gcvPts, 0.010, 0.024, 40, 12, 0, 0, false), coronaryVeinMat),
    );

    // Subtle recessed epicardial adipose cushioning nestled deep inside the sulcus
    const fatIvPts = [
      new THREE.Vector3(0.08, 0.12, 0.38),
      new THREE.Vector3(0.09, -0.20, 0.44),
      new THREE.Vector3(0.19, -0.52, 0.39),
      new THREE.Vector3(0.30, -0.78, 0.29),
    ];
    const fatAvPts = [
      new THREE.Vector3(-0.26, 0.14, 0.30),
      new THREE.Vector3(-0.54, -0.01, 0.29),
      new THREE.Vector3(-0.61, -0.20, 0.15),
    ];
    grp.add(
      new THREE.Mesh(buildTaperedTube(fatIvPts, 0.044, 0.022, 24, 12, 0, 0, false), adiposeMat),
      new THREE.Mesh(buildTaperedTube(fatAvPts, 0.042, 0.024, 22, 12, 0, 0, false), adiposeMat),
    );

    registerPart(
      info,
      grp,
      new THREE.Vector3(0.10, -0.10, 0.78),
      new THREE.Vector3(0.10, -0.24, 0.51),
      false,
      'vessels',
    );
  }

  // 9. MITRAL VALVE + CHORDAE TENDINEAE
  {
    const info = lookupMeta(
      'mitral-valve',
      ['mitral_valve', 'bicuspid_valve'],
      'Mitral (Bicuspid) Valve',
      '#ebd9b4',
      'Two-leaflet AV valve anchored by chordae tendineae to LV papillary muscles; snaps shut at ventricular systole onset (S1) to prevent regurgitation into the LA.',
    );
    const built = buildValveAssembly({
      cusps: 2,
      radius: 0.205,
      position: new THREE.Vector3(0.24, 0.10, -0.10),
      rotation: new THREE.Euler(0.28, 0.2, -0.32),
      valveMat,
      chordaeMat,
      papillaryTargets: [
        new THREE.Vector3(0.08, -0.54, 0.15),
        new THREE.Vector3(-0.04, -0.54, -0.13),
      ],
    });
    registerPart(
      info,
      built.group,
      new THREE.Vector3(0.42, 0.12, 0.50),
      new THREE.Vector3(0, 0, 0),
      true,
      'valve_av',
      (phase) => {
        const openAmt =
          phase >= 0.16 && phase <= 0.48
            ? 0.04
            : 0.65 + 0.25 * Math.sin(phase * Math.PI * 2);
        for (const pivot of built.leafletPivots) {
          pivot.rotation.z = openAmt * 0.72;
        }
      },
    );
  }

  // 10. AORTIC SEMILUNAR VALVE
  {
    const info = lookupMeta(
      'aortic-valve',
      ['aortic_valve', 'semilunar_valve'],
      'Aortic Semilunar Valve',
      '#f2e2be',
      'Three pocket-shaped semilunar cusps opening when LV pressure exceeds aortic diastolic pressure and snapping shut at end-systole (S2).',
    );
    const built = buildValveAssembly({
      cusps: 3,
      radius: 0.162,
      position: new THREE.Vector3(0.05, 0.20, 0.05),
      rotation: new THREE.Euler(-0.18, 0.0, 0.18),
      valveMat,
    });
    registerPart(
      info,
      built.group,
      new THREE.Vector3(0.05, 0.34, 0.58),
      new THREE.Vector3(0, 0, 0),
      true,
      'valve_semi',
      (phase) => {
        const openAmt =
          phase >= 0.2 && phase <= 0.46
            ? Math.sin(((phase - 0.2) / 0.26) * Math.PI)
            : 0.02;
        for (const pivot of built.leafletPivots) {
          pivot.rotation.z = -openAmt * 0.85;
        }
      },
    );
  }

  // 11. TRICUSPID VALVE + CHORDAE TENDINEAE
  {
    const info = lookupMeta(
      'tricuspid-valve',
      ['tricuspid_valve'],
      'Tricuspid Valve',
      '#e5cfa5',
      'Three-leaflet right AV valve regulating venous inflow from the Right Atrium into the Right Ventricle and closing alongside the mitral valve at S1.',
    );
    const built = buildValveAssembly({
      cusps: 3,
      radius: 0.215,
      position: new THREE.Vector3(-0.33, 0.04, 0.06),
      rotation: new THREE.Euler(0.24, -0.15, 0.28),
      valveMat,
      chordaeMat,
      papillaryTargets: [
        new THREE.Vector3(-0.09, -0.46, 0.11),
        new THREE.Vector3(0.07, -0.44, 0.08),
        new THREE.Vector3(-0.02, -0.46, -0.11),
      ],
    });
    registerPart(
      info,
      built.group,
      new THREE.Vector3(-0.52, 0.05, 0.50),
      new THREE.Vector3(0, 0, 0),
      true,
      'valve_av',
      (phase) => {
        const openAmt = phase >= 0.16 && phase <= 0.48 ? 0.04 : 0.65;
        for (const pivot of built.leafletPivots) {
          pivot.rotation.z = openAmt * 0.68;
        }
      },
    );
  }

  // 12. PULMONARY SEMILUNAR VALVE (RV Infundibulum -> Pulmonary Trunk Root)
  {
    const info = lookupMeta(
      'pulmonary-valve',
      ['pulmonary_valve', 'pulmonic_valve', 'pulmonary_semilunar_valve'],
      'Pulmonary Semilunar Valve',
      '#d8e4f2',
      'Three semilunar cusps at the RV outflow tract (infundibulum) opening during ventricular systole into the pulmonary trunk and closing slightly after the aortic valve (P2 component of S2).',
    );
    const built = buildValveAssembly({
      cusps: 3,
      radius: 0.155,
      position: new THREE.Vector3(-0.08, 0.24, 0.28),
      rotation: new THREE.Euler(0.14, 0.0, -0.32),
      valveMat,
    });
    registerPart(
      info,
      built.group,
      new THREE.Vector3(-0.16, 0.36, 0.62),
      new THREE.Vector3(0, 0, 0),
      true,
      'valve_semi',
      (phase) => {
        // Opens during RV systolic ejection and closes slightly after A2 (physiological S2 split)
        const openAmt =
          phase >= 0.20 && phase <= 0.48
            ? Math.sin(((phase - 0.20) / 0.28) * Math.PI)
            : 0.02;
        for (const pivot of built.leafletPivots) {
          pivot.rotation.z = -openAmt * 0.85;
        }
      },
    );
  }

  return {
    root,
    parts: managedParts,
    defaultCameraPos: new THREE.Vector3(0.35, 0.34, 4.78),
    defaultTarget: new THREE.Vector3(0.02, 0.14, -0.05),
    animationKind: 'cardiac_cycle',
    sliceRadius: 1.32,
    floorY: -1.48,
    subsurfaceTint: 0xff4252,
  };
}
