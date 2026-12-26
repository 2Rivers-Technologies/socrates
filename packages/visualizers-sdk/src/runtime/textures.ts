import * as THREE from 'three';

/** Deterministic fast PRNG for crisp, repeatable procedural PBR maps. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Tileable 2D value noise + 4-octave FBM for organic tissue & metal micro-grain. */
function createTileableNoise(size: number, seed: number): (u: number, v: number) => number {
  const rand = mulberry32(seed);
  const grid = new Float32Array(size * size);
  for (let i = 0; i < grid.length; i++) grid[i] = rand();

  const sample = (x: number, y: number): number => {
    const xi = ((Math.floor(x) % size) + size) % size;
    const yi = ((Math.floor(y) % size) + size) % size;
    const x1 = (xi + 1) % size;
    const y1 = (yi + 1) % size;
    const xf = x - Math.floor(x);
    const yf = y - Math.floor(y);
    const u = xf * xf * (3 - 2 * xf);
    const v = yf * yf * (3 - 2 * yf);
    const a = grid[yi * size + xi];
    const b = grid[yi * size + x1];
    const c = grid[y1 * size + xi];
    const d = grid[y1 * size + x1];
    return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
  };

  return (u: number, v: number): number => {
    let val = 0;
    let amp = 0.5;
    let freq = 1;
    for (let o = 0; o < 4; o++) {
      val += amp * sample(u * size * freq, v * size * freq);
      freq *= 2;
      amp *= 0.5;
    }
    return val;
  };
}

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  return [c, ctx];
}

/**
 * Converts a grayscale heightfield canvas into a true tangent-space RGB normal map
 * using a seamless tileable 3x3 Sobel filter. Produces dramatically crisper micro-relief
 * specular lighting than basic bumpMap screen-space derivatives.
 */
function heightToNormalCanvas(src: HTMLCanvasElement, strength = 2.4): HTMLCanvasElement {
  const w = src.width;
  const h = src.height;
  const srcCtx = src.getContext('2d')!;
  const srcData = srcCtx.getImageData(0, 0, w, h).data;
  const [outC, outCtx] = makeCanvas(w, h);
  const outImg = outCtx.createImageData(w, h);
  const out = outImg.data;

  const hAt = (x: number, y: number): number => {
    const wx = ((x % w) + w) % w;
    const wy = ((y % h) + h) % h;
    return srcData[(wy * w + wx) * 4] / 255;
  };

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const tl = hAt(x - 1, y - 1);
      const t = hAt(x, y - 1);
      const tr = hAt(x + 1, y - 1);
      const l = hAt(x - 1, y);
      const r = hAt(x + 1, y);
      const bl = hAt(x - 1, y + 1);
      const b = hAt(x, y + 1);
      const br = hAt(x + 1, y + 1);

      const dx = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
      const dy = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;
      const dz = 1.0;
      const invLen = 1 / Math.hypot(dx, dy, dz);

      const idx = (y * w + x) * 4;
      out[idx] = Math.round((-dx * invLen * 0.5 + 0.5) * 255);
      out[idx + 1] = Math.round((-dy * invLen * 0.5 + 0.5) * 255);
      out[idx + 2] = Math.round((dz * invLen * 0.5 + 0.5) * 255);
      out[idx + 3] = 255;
    }
  }
  outCtx.putImageData(outImg, 0, 0);
  return outC;
}

function toTexture(
  canvas: HTMLCanvasElement,
  isColor: boolean,
  repeatX = 1,
  repeatY = 1,
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 8;
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export interface MaterialTextureSet {
  myocardiumMap: THREE.CanvasTexture;
  myocardiumNormal: THREE.CanvasTexture;
  myocardiumBump: THREE.CanvasTexture;
  myocardiumRoughness: THREE.CanvasTexture;
  endocardiumMap: THREE.CanvasTexture;
  endocardiumNormal: THREE.CanvasTexture;
  endocardiumBump: THREE.CanvasTexture;
  vesselNormal: THREE.CanvasTexture;
  vesselBump: THREE.CanvasTexture;
  valveMap: THREE.CanvasTexture;
  valveNormal: THREE.CanvasTexture;
  valveBump: THREE.CanvasTexture;
  carbonMap: THREE.CanvasTexture;
  carbonNormal: THREE.CanvasTexture;
  carbonBump: THREE.CanvasTexture;
  carbonRoughness: THREE.CanvasTexture;
  brushedMetalNormal: THREE.CanvasTexture;
  brushedMetalBump: THREE.CanvasTexture;
  castAlumMap: THREE.CanvasTexture;
  castAlumNormal: THREE.CanvasTexture;
  castAlumRoughness: THREE.CanvasTexture;
  honedSteelNormal: THREE.CanvasTexture;
  copperCoilMap: THREE.CanvasTexture;
  copperCoilNormal: THREE.CanvasTexture;
  copperCoilBump: THREE.CanvasTexture;
  pcbMap: THREE.CanvasTexture;
  pcbNormal: THREE.CanvasTexture;
  pcbBump: THREE.CanvasTexture;
  studioFloorMap: THREE.CanvasTexture;
  dispose: () => void;
}

/**
 * Generates high-resolution procedural PBR textures + Sobel tangent-space normal maps
 * completely offline on 2D canvases (zero network fetches, pure MIT procedural synthesis).
 */
export function createProceduralTextureSet(): MaterialTextureSet {
  const all: THREE.CanvasTexture[] = [];
  const reg = (t: THREE.CanvasTexture): THREE.CanvasTexture => {
    all.push(t);
    return t;
  };

  // 1. Myocardium (cardiac muscle): helical striated fibers + capillaries + true normal map
  const myoSize = 512;
  const [myoColC, myoColCtx] = makeCanvas(myoSize, myoSize);
  const [myoBmpC, myoBmpCtx] = makeCanvas(myoSize, myoSize);
  const [myoRghC, myoRghCtx] = makeCanvas(myoSize, myoSize);

  const fbm1 = createTileableNoise(16, 1337);
  const fbm2 = createTileableNoise(32, 4201);
  const colImg = myoColCtx.createImageData(myoSize, myoSize);
  const bmpImg = myoBmpCtx.createImageData(myoSize, myoSize);
  const rghImg = myoRghCtx.createImageData(myoSize, myoSize);

  for (let y = 0; y < myoSize; y++) {
    const v = y / myoSize;
    for (let x = 0; x < myoSize; x++) {
      const u = x / myoSize;
      const n1 = fbm1(u, v);
      const n2 = fbm2(u * 2, v * 2);
      const fiberWave = Math.sin((u * 18 + v * 44 + n1 * 4.2) * Math.PI * 2) * 0.5 + 0.5;
      const fineFiber = Math.sin((u * 56 + v * 124 + n2 * 3.0) * Math.PI * 2) * 0.5 + 0.5;
      const striation = fiberWave * 0.64 + fineFiber * 0.36;
      const mottle = n1 * 0.55 + n2 * 0.45;
      const idx = (y * myoSize + x) * 4;

      const baseR = 208 + (striation - 0.5) * 34 + (mottle - 0.5) * 30;
      const baseG = 164 + (striation - 0.5) * 28 + (mottle - 0.5) * 32;
      const baseB = 158 + (striation - 0.5) * 24 + (mottle - 0.5) * 26;

      colImg.data[idx] = Math.max(120, Math.min(255, baseR));
      colImg.data[idx + 1] = Math.max(92, Math.min(232, baseG));
      colImg.data[idx + 2] = Math.max(90, Math.min(228, baseB));
      colImg.data[idx + 3] = 255;

      const bump = Math.max(0, Math.min(255, Math.round((striation * 0.62 + n2 * 0.38) * 255)));
      bmpImg.data[idx] = bmpImg.data[idx + 1] = bmpImg.data[idx + 2] = bump;
      bmpImg.data[idx + 3] = 255;

      const rough = Math.max(48, Math.min(182, Math.round((0.24 + (1 - striation) * 0.26 + n1 * 0.14) * 255)));
      rghImg.data[idx] = rghImg.data[idx + 1] = rghImg.data[idx + 2] = rough;
      rghImg.data[idx + 3] = 255;
    }
  }
  myoColCtx.putImageData(colImg, 0, 0);
  myoBmpCtx.putImageData(bmpImg, 0, 0);
  myoRghCtx.putImageData(rghImg, 0, 0);

  // Subtle epicardial capillary micro-veins painted onto myocardium albedo
  const randCap = mulberry32(9917);
  myoColCtx.strokeStyle = 'rgba(85, 16, 26, 0.28)';
  myoColCtx.lineCap = 'round';
  for (let i = 0; i < 48; i++) {
    let px = randCap() * myoSize;
    let py = randCap() * myoSize;
    let angle = randCap() * Math.PI * 2;
    myoColCtx.lineWidth = 0.6 + randCap() * 1.4;
    myoColCtx.beginPath();
    myoColCtx.moveTo(px, py);
    for (let s = 0; s < 16; s++) {
      angle += (randCap() - 0.5) * 0.72;
      px += Math.cos(angle) * 9;
      py += Math.sin(angle) * 9;
      myoColCtx.lineTo(px, py);
    }
    myoColCtx.stroke();
  }
  const myoNormC = heightToNormalCanvas(myoBmpC, 2.2);

  // 2. Endocardium / Trabeculae carneae interior texture
  const [endoColC, endoColCtx] = makeCanvas(512, 512);
  const [endoBmpC, endoBmpCtx] = makeCanvas(512, 512);
  const endoFbm = createTileableNoise(24, 7771);
  const eCol = endoColCtx.createImageData(512, 512);
  const eBmp = endoBmpCtx.createImageData(512, 512);
  for (let y = 0; y < 512; y++) {
    for (let x = 0; x < 512; x++) {
      const u = x / 512;
      const v = y / 512;
      const n = endoFbm(u, v);
      const ridge = 1 - Math.abs(Math.sin((u * 14 + n * 3.5) * Math.PI) * Math.cos((v * 14 - n * 3.2) * Math.PI));
      const idx = (y * 512 + x) * 4;
      eCol.data[idx] = Math.round(135 + ridge * 70);
      eCol.data[idx + 1] = Math.round(42 + ridge * 38);
      eCol.data[idx + 2] = Math.round(50 + ridge * 36);
      eCol.data[idx + 3] = 255;
      const bv = Math.round(ridge * 255);
      eBmp.data[idx] = eBmp.data[idx + 1] = eBmp.data[idx + 2] = bv;
      eBmp.data[idx + 3] = 255;
    }
  }
  endoColCtx.putImageData(eCol, 0, 0);
  endoBmpCtx.putImageData(eBmp, 0, 0);
  const endoNormC = heightToNormalCanvas(endoBmpC, 3.0);

  // 3. Vessel wall subtle longitudinal elastic texture
  const [vesC, vesCtx] = makeCanvas(256, 256);
  const vFbm = createTileableNoise(16, 3031);
  const vImg = vesCtx.createImageData(256, 256);
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      const u = x / 256;
      const v = y / 256;
      const val = (Math.sin((u * 24 + vFbm(u, v) * 1.4) * Math.PI * 2) * 0.5 + 0.5) * 0.55 + vFbm(u * 2, v * 2) * 0.45;
      const b = Math.round(val * 255);
      const idx = (y * 256 + x) * 4;
      vImg.data[idx] = vImg.data[idx + 1] = vImg.data[idx + 2] = b;
      vImg.data[idx + 3] = 255;
    }
  }
  vesCtx.putImageData(vImg, 0, 0);
  const vesNormC = heightToNormalCanvas(vesC, 1.5);

  // 4. Collagen Valve Leaflet texture
  const [valColC, valColCtx] = makeCanvas(256, 256);
  const [valBmpC, valBmpCtx] = makeCanvas(256, 256);
  const valNoise = createTileableNoise(16, 5151);
  const vcImg = valColCtx.createImageData(256, 256);
  const vbImg = valBmpCtx.createImageData(256, 256);
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      const u = x / 256;
      const v = y / 256;
      const n = valNoise(u, v);
      const fib = Math.sin((v * 32 + n * 2.1) * Math.PI * 2) * 0.5 + 0.5;
      const idx = (y * 256 + x) * 4;
      vcImg.data[idx] = Math.round(230 + fib * 20);
      vcImg.data[idx + 1] = Math.round(218 + fib * 20);
      vcImg.data[idx + 2] = Math.round(196 + fib * 18);
      vcImg.data[idx + 3] = 255;
      const b = Math.round((fib * 0.7 + n * 0.3) * 255);
      vbImg.data[idx] = vbImg.data[idx + 1] = vbImg.data[idx + 2] = b;
      vbImg.data[idx + 3] = 255;
    }
  }
  valColCtx.putImageData(vcImg, 0, 0);
  valBmpCtx.putImageData(vbImg, 0, 0);
  const valNormC = heightToNormalCanvas(valBmpC, 1.8);

  // 5. 3K 2x2 Twill Woven Carbon Fiber (Albedo + True Normal Map + Anisotropic Roughness)
  const cfSize = 512;
  const [cfColC, cfColCtx] = makeCanvas(cfSize, cfSize);
  const [cfBmpC, cfBmpCtx] = makeCanvas(cfSize, cfSize);
  const [cfRghC, cfRghCtx] = makeCanvas(cfSize, cfSize);
  const cfCol = cfColCtx.createImageData(cfSize, cfSize);
  const cfBmp = cfBmpCtx.createImageData(cfSize, cfSize);
  const cfRgh = cfRghCtx.createImageData(cfSize, cfSize);
  const cell = 16;
  for (let y = 0; y < cfSize; y++) {
    for (let x = 0; x < cfSize; x++) {
      const cx = Math.floor(x / cell);
      const cy = Math.floor(y / cell);
      const lx = (x % cell) / cell;
      const ly = (y % cell) / cell;
      const phase = (cx + cy) % 4;
      const isWarp = phase < 2;
      const profile = isWarp
        ? Math.sin(ly * Math.PI) * (0.85 + 0.15 * Math.sin(lx * Math.PI))
        : Math.sin(lx * Math.PI) * (0.85 + 0.15 * Math.sin(ly * Math.PI));
      const filament = isWarp
        ? Math.sin(lx * Math.PI * 10) * 0.08
        : Math.sin(ly * Math.PI * 10) * 0.08;
      const shade = isWarp ? 44 + profile * 36 + filament * 30 : 28 + profile * 28 + filament * 26;
      const idx = (y * cfSize + x) * 4;
      cfCol.data[idx] = Math.max(16, Math.min(110, Math.round(shade)));
      cfCol.data[idx + 1] = Math.max(18, Math.min(116, Math.round(shade * 1.04)));
      cfCol.data[idx + 2] = Math.max(22, Math.min(128, Math.round(shade * 1.12)));
      cfCol.data[idx + 3] = 255;

      const b = Math.max(0, Math.min(255, Math.round(profile * 245)));
      cfBmp.data[idx] = cfBmp.data[idx + 1] = cfBmp.data[idx + 2] = b;
      cfBmp.data[idx + 3] = 255;

      const r = isWarp ? 58 + Math.round((1 - profile) * 72) : 102 + Math.round((1 - profile) * 70);
      cfRgh.data[idx] = cfRgh.data[idx + 1] = cfRgh.data[idx + 2] = r;
      cfRgh.data[idx + 3] = 255;
    }
  }
  cfColCtx.putImageData(cfCol, 0, 0);
  cfBmpCtx.putImageData(cfBmp, 0, 0);
  cfRghCtx.putImageData(cfRgh, 0, 0);
  const cfNormC = heightToNormalCanvas(cfBmpC, 2.8);

  // 6. Brushed Anodized Metal normal & bump map
  const [metC, metCtx] = makeCanvas(256, 256);
  const randMet = mulberry32(8191);
  metCtx.fillStyle = '#808080';
  metCtx.fillRect(0, 0, 256, 256);
  for (let y = 0; y < 256; y++) {
    const lum = 100 + Math.round(randMet() * 58);
    metCtx.fillStyle = `rgb(${lum},${lum},${lum})`;
    metCtx.fillRect(0, y, 256, 1);
  }
  const metNormC = heightToNormalCanvas(metC, 1.4);

  // 7. Sand-Blasted Cast Aluminum (for Engine Block, Cylinder Head, Intake & Oil Pan)
  const [castColC, castColCtx] = makeCanvas(512, 512);
  const [castBmpC, castBmpCtx] = makeCanvas(512, 512);
  const [castRghC, castRghCtx] = makeCanvas(512, 512);
  const castFbm = createTileableNoise(32, 6241);
  const randGrain = mulberry32(6247);
  const caCol = castColCtx.createImageData(512, 512);
  const caBmp = castBmpCtx.createImageData(512, 512);
  const caRgh = castRghCtx.createImageData(512, 512);
  for (let y = 0; y < 512; y++) {
    for (let x = 0; x < 512; x++) {
      const u = x / 512;
      const v = y / 512;
      const macro = castFbm(u, v);
      const grain = randGrain();
      const h = macro * 0.45 + grain * 0.55;
      const idx = (y * 512 + x) * 4;
      const shade = Math.round(172 + (h - 0.5) * 42);
      caCol.data[idx] = shade;
      caCol.data[idx + 1] = Math.min(255, shade + 4);
      caCol.data[idx + 2] = Math.min(255, shade + 10);
      caCol.data[idx + 3] = 255;
      const bv = Math.round(h * 255);
      caBmp.data[idx] = caBmp.data[idx + 1] = caBmp.data[idx + 2] = bv;
      caBmp.data[idx + 3] = 255;
      const rv = Math.round((0.36 + (1 - h) * 0.22) * 255);
      caRgh.data[idx] = caRgh.data[idx + 1] = caRgh.data[idx + 2] = rv;
      caRgh.data[idx + 3] = 255;
    }
  }
  castColCtx.putImageData(caCol, 0, 0);
  castBmpCtx.putImageData(caBmp, 0, 0);
  castRghCtx.putImageData(caRgh, 0, 0);
  const castNormC = heightToNormalCanvas(castBmpC, 1.9);

  // 8. 45-degree Cross-Hatch Honed Steel (cylinder liners & machined bores)
  const [honC, honCtx] = makeCanvas(256, 256);
  honCtx.fillStyle = '#808080';
  honCtx.fillRect(0, 0, 256, 256);
  honCtx.strokeStyle = 'rgba(220,220,220,0.42)';
  honCtx.lineWidth = 1;
  for (let i = -256; i < 512; i += 6) {
    honCtx.beginPath();
    honCtx.moveTo(i, 0);
    honCtx.lineTo(i + 256, 256);
    honCtx.stroke();
    honCtx.beginPath();
    honCtx.moveTo(i + 256, 0);
    honCtx.lineTo(i, 256);
    honCtx.stroke();
  }
  const honNormC = heightToNormalCanvas(honC, 1.3);

  // 9. Wound Enameled Copper Stator Coils
  const [copColC, copColCtx] = makeCanvas(256, 256);
  const [copBmpC, copBmpCtx] = makeCanvas(256, 256);
  for (let y = 0; y < 256; y++) {
    const wire = Math.sin((y / 256) * Math.PI * 56) * 0.5 + 0.5;
    const r = Math.round(145 + wire * 95);
    const g = Math.round(68 + wire * 58);
    const b = Math.round(28 + wire * 26);
    copColCtx.fillStyle = `rgb(${r},${g},${b})`;
    copColCtx.fillRect(0, y, 256, 1);
    const bv = Math.round(wire * 255);
    copBmpCtx.fillStyle = `rgb(${bv},${bv},${bv})`;
    copBmpCtx.fillRect(0, y, 256, 1);
  }
  const copNormC = heightToNormalCanvas(copBmpC, 2.5);

  // 10. Matte Dark Solder-Mask PCB with Gold Traces & Copper Vias
  const [pcbColC, pcbColCtx] = makeCanvas(512, 512);
  const [pcbBmpC, pcbBmpCtx] = makeCanvas(512, 512);
  pcbColCtx.fillStyle = '#0e3528';
  pcbColCtx.fillRect(0, 0, 512, 512);
  pcbBmpCtx.fillStyle = '#606060';
  pcbBmpCtx.fillRect(0, 0, 512, 512);

  const randPcb = mulberry32(2026);
  pcbColCtx.strokeStyle = '#18543f';
  pcbBmpCtx.strokeStyle = '#b0b0b0';
  pcbColCtx.lineWidth = 3;
  pcbBmpCtx.lineWidth = 3;
  for (let i = 0; i < 48; i++) {
    const x0 = Math.floor(randPcb() * 32) * 16;
    const y0 = Math.floor(randPcb() * 32) * 16;
    const dx = (Math.floor(randPcb() * 8) - 4) * 16;
    const dy = (Math.floor(randPcb() * 8) - 4) * 16;
    pcbColCtx.beginPath();
    pcbColCtx.moveTo(x0, y0);
    pcbColCtx.lineTo(x0 + dx, y0);
    pcbColCtx.lineTo(x0 + dx + 16, y0 + dy);
    pcbColCtx.stroke();
    pcbBmpCtx.beginPath();
    pcbBmpCtx.moveTo(x0, y0);
    pcbBmpCtx.lineTo(x0 + dx, y0);
    pcbBmpCtx.lineTo(x0 + dx + 16, y0 + dy);
    pcbBmpCtx.stroke();
  }
  for (let i = 0; i < 16; i++) {
    const px = 28 + i * 29;
    pcbColCtx.fillStyle = '#d4a648';
    pcbColCtx.fillRect(px, 12, 14, 24);
    pcbColCtx.fillRect(px, 476, 14, 24);
    pcbBmpCtx.fillStyle = '#f0f0f0';
    pcbBmpCtx.fillRect(px, 12, 14, 24);
    pcbBmpCtx.fillRect(px, 476, 14, 24);
  }
  for (let i = 0; i < 36; i++) {
    const vx = 40 + randPcb() * 432;
    const vy = 48 + randPcb() * 416;
    pcbColCtx.fillStyle = '#c89e46';
    pcbColCtx.beginPath();
    pcbColCtx.arc(vx, vy, 4.5, 0, Math.PI * 2);
    pcbColCtx.fill();
    pcbColCtx.fillStyle = '#081b15';
    pcbColCtx.beginPath();
    pcbColCtx.arc(vx, vy, 2, 0, Math.PI * 2);
    pcbColCtx.fill();
  }
  const pcbNormC = heightToNormalCanvas(pcbBmpC, 2.0);

  // 11. Subtle Radial Studio Pedestal Disc (museum-grade engineering reference grid)
  const [flrC, flrCtx] = makeCanvas(512, 512);
  flrCtx.clearRect(0, 0, 512, 512);
  const cx = 256;
  const cy = 256;
  const radGrad = flrCtx.createRadialGradient(cx, cy, 10, cx, cy, 248);
  radGrad.addColorStop(0, 'rgba(148, 178, 224, 0.12)');
  radGrad.addColorStop(0.55, 'rgba(110, 145, 200, 0.05)');
  radGrad.addColorStop(1, 'rgba(110, 145, 200, 0.0)');
  flrCtx.fillStyle = radGrad;
  flrCtx.fillRect(0, 0, 512, 512);
  for (const r of [72, 136, 198, 242]) {
    flrCtx.strokeStyle = r === 198 ? 'rgba(125, 175, 235, 0.22)' : 'rgba(125, 175, 235, 0.11)';
    flrCtx.lineWidth = r === 198 ? 1.5 : 1;
    flrCtx.beginPath();
    flrCtx.arc(cx, cy, r, 0, Math.PI * 2);
    flrCtx.stroke();
  }
  flrCtx.strokeStyle = 'rgba(125, 175, 235, 0.10)';
  flrCtx.lineWidth = 1;
  for (let a = 0; a < 12; a++) {
    const rad = (a / 12) * Math.PI * 2;
    flrCtx.beginPath();
    flrCtx.moveTo(cx + Math.cos(rad) * 72, cy + Math.sin(rad) * 72);
    flrCtx.lineTo(cx + Math.cos(rad) * 242, cy + Math.sin(rad) * 242);
    flrCtx.stroke();
  }
  const floorTex = new THREE.CanvasTexture(flrC);
  floorTex.colorSpace = THREE.SRGBColorSpace;
  floorTex.needsUpdate = true;

  return {
    myocardiumMap: reg(toTexture(myoColC, true, 2, 2)),
    myocardiumNormal: reg(toTexture(myoNormC, false, 2, 2)),
    myocardiumBump: reg(toTexture(myoBmpC, false, 2, 2)),
    myocardiumRoughness: reg(toTexture(myoRghC, false, 2, 2)),
    endocardiumMap: reg(toTexture(endoColC, true, 2, 2)),
    endocardiumNormal: reg(toTexture(endoNormC, false, 2, 2)),
    endocardiumBump: reg(toTexture(endoBmpC, false, 2, 2)),
    vesselNormal: reg(toTexture(vesNormC, false, 2, 4)),
    vesselBump: reg(toTexture(vesC, false, 2, 4)),
    valveMap: reg(toTexture(valColC, true, 1, 1)),
    valveNormal: reg(toTexture(valNormC, false, 1, 1)),
    valveBump: reg(toTexture(valBmpC, false, 1, 1)),
    carbonMap: reg(toTexture(cfColC, true, 3, 3)),
    carbonNormal: reg(toTexture(cfNormC, false, 3, 3)),
    carbonBump: reg(toTexture(cfBmpC, false, 3, 3)),
    carbonRoughness: reg(toTexture(cfRghC, false, 3, 3)),
    brushedMetalNormal: reg(toTexture(metNormC, false, 2, 2)),
    brushedMetalBump: reg(toTexture(metC, false, 2, 2)),
    castAlumMap: reg(toTexture(castColC, true, 3, 3)),
    castAlumNormal: reg(toTexture(castNormC, false, 3, 3)),
    castAlumRoughness: reg(toTexture(castRghC, false, 3, 3)),
    honedSteelNormal: reg(toTexture(honNormC, false, 3, 3)),
    copperCoilMap: reg(toTexture(copColC, true, 2, 2)),
    copperCoilNormal: reg(toTexture(copNormC, false, 2, 2)),
    copperCoilBump: reg(toTexture(copBmpC, false, 2, 2)),
    pcbMap: reg(toTexture(pcbColC, true, 1, 1)),
    pcbNormal: reg(toTexture(pcbNormC, false, 1, 1)),
    pcbBump: reg(toTexture(pcbBmpC, false, 1, 1)),
    studioFloorMap: reg(floorTex),
    dispose() {
      for (const t of all) t.dispose();
    },
  };
}

/**
 * Multi-softbox HDR-intensity Studio PMREM Environment.
 * Six directional light panels + subtle overhead softbox ring produce natural
 * automotive/medical specular wraps on curved wet tissue, chrome, and carbon fiber.
 */
export function createStudioEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x0c1018);

  const roomGeo = new THREE.BoxGeometry(26, 18, 26);
  const roomMat = new THREE.MeshBasicMaterial({ color: 0x141a26, side: THREE.BackSide });
  envScene.add(new THREE.Mesh(roomGeo, roomMat));

  const addPanel = (
    w: number,
    h: number,
    pos: [number, number, number],
    rgb: [number, number, number],
  ): void => {
    const p = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(rgb[0], rgb[1], rgb[2]),
        side: THREE.DoubleSide,
      }),
    );
    p.position.set(pos[0], pos[1], pos[2]);
    p.lookAt(0, 0, 0);
    envScene.add(p);
  };

  // Overhead warm-white main softbox
  addPanel(12, 7.5, [4.2, 7.8, 5.2], [3.8, 3.65, 3.45]);
  // Overhead secondary specular strip (creates classic automotive studio highlight stripe!)
  addPanel(14, 1.8, [-1.0, 8.2, -1.5], [2.9, 3.1, 3.4]);
  // Cool clinical cyan-blue left rim strip
  addPanel(4.5, 10, [-10.5, 2.5, -2.5], [1.35, 2.25, 3.6]);
  // Warm amber-rose right rim accent
  addPanel(5.5, 8.0, [10.5, 1.0, -3.5], [2.7, 1.85, 1.45]);
  // Front-low soft fill so dark undersides keep rich detail
  addPanel(9.0, 4.5, [0, -3.5, 10.5], [1.1, 1.18, 1.32]);
  // Floor bounce
  const floorBounce = new THREE.Mesh(
    new THREE.PlaneGeometry(16, 16),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0.58, 0.66, 0.8), side: THREE.DoubleSide }),
  );
  floorBounce.position.set(0, -8.2, 0);
  floorBounce.rotation.x = -Math.PI / 2;
  envScene.add(floorBounce);

  const target = pmrem.fromScene(envScene, 0.03);
  roomGeo.dispose();
  roomMat.dispose();
  pmrem.dispose();
  return target.texture;
}
