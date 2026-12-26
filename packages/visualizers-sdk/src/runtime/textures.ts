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

/** Tileable 2D value noise + FBM for organic tissue & surface micro-detail. */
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
  myocardiumBump: THREE.CanvasTexture;
  myocardiumRoughness: THREE.CanvasTexture;
  endocardiumMap: THREE.CanvasTexture;
  endocardiumBump: THREE.CanvasTexture;
  vesselBump: THREE.CanvasTexture;
  valveMap: THREE.CanvasTexture;
  valveBump: THREE.CanvasTexture;
  carbonMap: THREE.CanvasTexture;
  carbonBump: THREE.CanvasTexture;
  carbonRoughness: THREE.CanvasTexture;
  brushedMetalBump: THREE.CanvasTexture;
  copperCoilMap: THREE.CanvasTexture;
  copperCoilBump: THREE.CanvasTexture;
  pcbMap: THREE.CanvasTexture;
  pcbBump: THREE.CanvasTexture;
  dispose: () => void;
}

/**
 * Generates high-resolution procedural PBR textures offline on 2D canvases.
 * Zero network fetches, zero external assets, pure MIT procedural synthesis.
 */
export function createProceduralTextureSet(): MaterialTextureSet {
  const all: THREE.CanvasTexture[] = [];
  const reg = (t: THREE.CanvasTexture): THREE.CanvasTexture => {
    all.push(t);
    return t;
  };

  // 1. Myocardium (cardiac muscle): helical striated fibers + subtle capillaries + wet roughness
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
      // Helical striated myocardial muscle bundles
      const fiberWave = Math.sin((u * 18 + v * 42 + n1 * 4.2) * Math.PI * 2) * 0.5 + 0.5;
      const fineFiber = Math.sin((u * 54 + v * 120 + n2 * 3.0) * Math.PI * 2) * 0.5 + 0.5;
      const striation = fiberWave * 0.65 + fineFiber * 0.35;

      // Subtle epicardial sheen & capillary tone modulation
      const mottle = n1 * 0.55 + n2 * 0.45;
      const idx = (y * myoSize + x) * 4;

      // Rich organic deep crimson-terracotta muscle base (tinted further by material color)
      const baseR = 205 + (striation - 0.5) * 34 + (mottle - 0.5) * 28;
      const baseG = 166 + (striation - 0.5) * 26 + (mottle - 0.5) * 30;
      const baseB = 162 + (striation - 0.5) * 22 + (mottle - 0.5) * 24;

      colImg.data[idx] = Math.max(120, Math.min(255, baseR));
      colImg.data[idx + 1] = Math.max(95, Math.min(235, baseG));
      colImg.data[idx + 2] = Math.max(95, Math.min(230, baseB));
      colImg.data[idx + 3] = 255;

      const bump = Math.max(0, Math.min(255, Math.round((striation * 0.6 + n2 * 0.4) * 255)));
      bmpImg.data[idx] = bmpImg.data[idx + 1] = bmpImg.data[idx + 2] = bump;
      bmpImg.data[idx + 3] = 255;

      // Wet epicardium roughness: low (glossy) in highlights, slightly rougher in micro-grooves
      const rough = Math.max(55, Math.min(185, Math.round((0.28 + (1 - striation) * 0.24 + n1 * 0.14) * 255)));
      rghImg.data[idx] = rghImg.data[idx + 1] = rghImg.data[idx + 2] = rough;
      rghImg.data[idx + 3] = 255;
    }
  }
  myoColCtx.putImageData(colImg, 0, 0);
  myoBmpCtx.putImageData(bmpImg, 0, 0);
  myoRghCtx.putImageData(rghImg, 0, 0);

  // Subtle epicardial capillary micro-veins painted onto myocardium albedo
  const randCap = mulberry32(9917);
  myoColCtx.strokeStyle = 'rgba(95, 18, 28, 0.26)';
  myoColCtx.lineCap = 'round';
  for (let i = 0; i < 42; i++) {
    let px = randCap() * myoSize;
    let py = randCap() * myoSize;
    let angle = randCap() * Math.PI * 2;
    myoColCtx.lineWidth = 0.6 + randCap() * 1.4;
    myoColCtx.beginPath();
    myoColCtx.moveTo(px, py);
    for (let s = 0; s < 14; s++) {
      angle += (randCap() - 0.5) * 0.7;
      px += Math.cos(angle) * 9;
      py += Math.sin(angle) * 9;
      myoColCtx.lineTo(px, py);
    }
    myoColCtx.stroke();
  }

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
      // Ridged trabecular mesh pattern
      const ridge = 1 - Math.abs(Math.sin((u * 14 + n * 3.5) * Math.PI) * Math.cos((v * 14 - n * 3.2) * Math.PI));
      const idx = (y * 512 + x) * 4;
      eCol.data[idx] = Math.round(135 + ridge * 68);
      eCol.data[idx + 1] = Math.round(45 + ridge * 38);
      eCol.data[idx + 2] = Math.round(52 + ridge * 36);
      eCol.data[idx + 3] = 255;
      const bv = Math.round(ridge * 255);
      eBmp.data[idx] = eBmp.data[idx + 1] = eBmp.data[idx + 2] = bv;
      eBmp.data[idx + 3] = 255;
    }
  }
  endoColCtx.putImageData(eCol, 0, 0);
  endoBmpCtx.putImageData(eBmp, 0, 0);

  // 3. Vessel wall subtle longitudinal elastic bump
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

  // 5. 3K 2x2 Twill Woven Carbon Fiber (Albedo + Bump + Anisotropic Roughness)
  const cfSize = 512;
  const [cfColC, cfColCtx] = makeCanvas(cfSize, cfSize);
  const [cfBmpC, cfBmpCtx] = makeCanvas(cfSize, cfSize);
  const [cfRghC, cfRghCtx] = makeCanvas(cfSize, cfSize);
  const cfCol = cfColCtx.createImageData(cfSize, cfSize);
  const cfBmp = cfBmpCtx.createImageData(cfSize, cfSize);
  const cfRgh = cfRghCtx.createImageData(cfSize, cfSize);
  const cell = 16; // 32 cells across 512px
  for (let y = 0; y < cfSize; y++) {
    for (let x = 0; x < cfSize; x++) {
      const cx = Math.floor(x / cell);
      const cy = Math.floor(y / cell);
      const lx = (x % cell) / cell;
      const ly = (y % cell) / cell;
      // 2x2 twill pattern: shifts diagonally every row
      const phase = (cx + cy) % 4;
      const isWarp = phase < 2;
      const profile = isWarp
        ? Math.sin(ly * Math.PI) * (0.85 + 0.15 * Math.sin(lx * Math.PI))
        : Math.sin(lx * Math.PI) * (0.85 + 0.15 * Math.sin(ly * Math.PI));
      // Subtle parallel micro-filament sheen
      const filament = isWarp
        ? Math.sin(lx * Math.PI * 10) * 0.08
        : Math.sin(ly * Math.PI * 10) * 0.08;
      const shade = isWarp ? 42 + profile * 34 + filament * 30 : 28 + profile * 26 + filament * 26;
      const idx = (y * cfSize + x) * 4;
      cfCol.data[idx] = Math.max(16, Math.min(105, Math.round(shade)));
      cfCol.data[idx + 1] = Math.max(18, Math.min(112, Math.round(shade * 1.04)));
      cfCol.data[idx + 2] = Math.max(22, Math.min(124, Math.round(shade * 1.12)));
      cfCol.data[idx + 3] = 255;

      const b = Math.max(0, Math.min(255, Math.round(profile * 240)));
      cfBmp.data[idx] = cfBmp.data[idx + 1] = cfBmp.data[idx + 2] = b;
      cfBmp.data[idx + 3] = 255;

      const r = isWarp ? 65 + Math.round((1 - profile) * 70) : 105 + Math.round((1 - profile) * 70);
      cfRgh.data[idx] = cfRgh.data[idx + 1] = cfRgh.data[idx + 2] = r;
      cfRgh.data[idx + 3] = 255;
    }
  }
  cfColCtx.putImageData(cfCol, 0, 0);
  cfBmpCtx.putImageData(cfBmp, 0, 0);
  cfRghCtx.putImageData(cfRgh, 0, 0);

  // 6. Brushed Anodized Metal bump map
  const [metC, metCtx] = makeCanvas(256, 256);
  const randMet = mulberry32(8191);
  metCtx.fillStyle = '#808080';
  metCtx.fillRect(0, 0, 256, 256);
  for (let y = 0; y < 256; y++) {
    const lum = 105 + Math.round(randMet() * 50);
    metCtx.fillStyle = `rgb(${lum},${lum},${lum})`;
    metCtx.fillRect(0, y, 256, 1);
  }

  // 7. Wound Enameled Copper Stator Coils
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

  // 8. Matte Dark Solder-Mask PCB with Gold Traces & Copper Vias
  const [pcbColC, pcbColCtx] = makeCanvas(512, 512);
  const [pcbBmpC, pcbBmpCtx] = makeCanvas(512, 512);
  pcbColCtx.fillStyle = '#0e3528';
  pcbColCtx.fillRect(0, 0, 512, 512);
  pcbBmpCtx.fillStyle = '#606060';
  pcbBmpCtx.fillRect(0, 0, 512, 512);

  // Fine copper traces under solder mask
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
  // Gold edge solder pads & vias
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

  return {
    myocardiumMap: reg(toTexture(myoColC, true, 2, 2)),
    myocardiumBump: reg(toTexture(myoBmpC, false, 2, 2)),
    myocardiumRoughness: reg(toTexture(myoRghC, false, 2, 2)),
    endocardiumMap: reg(toTexture(endoColC, true, 2, 2)),
    endocardiumBump: reg(toTexture(endoBmpC, false, 2, 2)),
    vesselBump: reg(toTexture(vesC, false, 2, 4)),
    valveMap: reg(toTexture(valColC, true, 1, 1)),
    valveBump: reg(toTexture(valBmpC, false, 1, 1)),
    carbonMap: reg(toTexture(cfColC, true, 3, 3)),
    carbonBump: reg(toTexture(cfBmpC, false, 3, 3)),
    carbonRoughness: reg(toTexture(cfRghC, false, 3, 3)),
    brushedMetalBump: reg(toTexture(metC, false, 2, 2)),
    copperCoilMap: reg(toTexture(copColC, true, 2, 2)),
    copperCoilBump: reg(toTexture(copBmpC, false, 2, 2)),
    pcbMap: reg(toTexture(pcbColC, true, 1, 1)),
    pcbBump: reg(toTexture(pcbBmpC, false, 1, 1)),
    dispose() {
      for (const t of all) t.dispose();
    },
  };
}

/**
 * Creates a crisp Studio Softbox HDR-like PMREM environment map completely
 * offline. Gives wet cardiac tissue lifelike glossy highlights and gives
 * CNC aluminum / 3K carbon realistic directional metallic reflections.
 */
export function createStudioEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x0d111a);

  // Subtle ambient enclosure
  const roomGeo = new THREE.BoxGeometry(24, 16, 24);
  const roomMat = new THREE.MeshBasicMaterial({ color: 0x161b26, side: THREE.BackSide });
  envScene.add(new THREE.Mesh(roomGeo, roomMat));

  // Large warm-white overhead key softbox
  const keyPanel = new THREE.Mesh(
    new THREE.PlaneGeometry(11, 7),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(3.4, 3.3, 3.15), side: THREE.DoubleSide }),
  );
  keyPanel.position.set(4, 7.2, 5);
  keyPanel.lookAt(0, 0, 0);
  envScene.add(keyPanel);

  // Cool clinical cyan-blue left rim strip
  const rimLeft = new THREE.Mesh(
    new THREE.PlaneGeometry(4.5, 9),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(1.2, 2.0, 3.2), side: THREE.DoubleSide }),
  );
  rimLeft.position.set(-9.5, 2.5, -2.5);
  rimLeft.lookAt(0, 0, 0);
  envScene.add(rimLeft);

  // Warm rose-amber right accent fill
  const fillRight = new THREE.Mesh(
    new THREE.PlaneGeometry(5, 7),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 1.7, 1.45), side: THREE.DoubleSide }),
  );
  fillRight.position.set(9.5, 0.5, -3.5);
  fillRight.lookAt(0, 0, 0);
  envScene.add(fillRight);

  // Subtle floor bounce panel so undersides never clip to pure black
  const floorBounce = new THREE.Mesh(
    new THREE.PlaneGeometry(14, 14),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0.55, 0.62, 0.75), side: THREE.DoubleSide }),
  );
  floorBounce.position.set(0, -7.2, 0);
  floorBounce.rotation.x = -Math.PI / 2;
  envScene.add(floorBounce);

  const target = pmrem.fromScene(envScene, 0.035);
  roomGeo.dispose();
  roomMat.dispose();
  pmrem.dispose();
  return target.texture;
}
