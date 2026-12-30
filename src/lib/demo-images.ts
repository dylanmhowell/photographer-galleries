import { crc32Hex } from "./crc32";

export type DemoPhotoSceneStyle =
  | "lake-sunset"
  | "alpine-morning"
  | "forest-ceremony"
  | "golden-portrait"
  | "candlelit-reception"
  | "autumn-foothills"
  | "studio-noir";

export type DemoPhotoArtSpec = {
  seed: number;
  orientation: "landscape" | "portrait";
  style: DemoPhotoSceneStyle;
  palette: [
    [number, number, number],
    [number, number, number],
    [number, number, number],
    [number, number, number],
  ];
};

export type GeneratedDemoPhotoVariants = {
  width: number;
  height: number;
  thumbBuffer: Uint8Array;
  webBuffer: Uint8Array;
  fullBuffer: Uint8Array;
  thumbBytes: number;
  webBytes: number;
  fullBytes: number;
  webCrc32: string;
  fullCrc32: string;
};

// --- Deterministic PRNG ---

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clampByte(v: number): number {
  return v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

// --- Procedural Editorial Photography Scene Renderer ---

/**
 * Renders a lightweight, cohesive photography-inspired RGB raster image with
 * natural gradients, horizons/silhouettes, warm bokeh/rim highlights, and subtle film grain.
 */
export function renderDemoPhotoRgb(
  spec: DemoPhotoArtSpec,
  width: number,
  height: number,
): Uint8Array {
  const rgb = new Uint8Array(width * height * 3);
  const rand = mulberry32(spec.seed);
  const [skyTop, skyMid, horizon, foreground] = spec.palette;

  const sunX = 0.25 + rand() * 0.5;
  const sunY =
    spec.style === "studio-noir"
      ? 0.32 + rand() * 0.16
      : 0.28 + rand() * 0.22;
  const horizonY =
    spec.style === "lake-sunset" || spec.style === "alpine-morning"
      ? 0.56 + (rand() - 0.5) * 0.08
      : spec.style === "autumn-foothills"
        ? 0.52 + (rand() - 0.5) * 0.08
        : 0.64 + (rand() - 0.5) * 0.08;

  // Generate subtle bokeh / glow circles for portraits, receptions, and golden hour.
  const bokehCount =
    spec.style === "candlelit-reception"
      ? 18
      : spec.style === "golden-portrait" || spec.style === "autumn-foothills"
        ? 9
        : 5;
  const bokeh = Array.from({ length: bokehCount }, () => ({
    cx: 0.08 + rand() * 0.84,
    cy: 0.1 + rand() * 0.78,
    radius: 0.035 + rand() * 0.11,
    intensity: 0.12 + rand() * 0.28,
  }));

  // Precompute layered mountain/treeline ridge profile per column.
  const ridgeFar = new Float32Array(width);
  const ridgeNear = new Float32Array(width);
  const phase1 = rand() * Math.PI * 2;
  const phase2 = rand() * Math.PI * 2;
  const phase3 = rand() * Math.PI * 2;
  for (let x = 0; x < width; x += 1) {
    const u = x / Math.max(1, width - 1);
    ridgeFar[x] =
      horizonY -
      0.06 -
      0.075 * Math.sin(u * Math.PI * 2.1 + phase1) -
      0.035 * Math.sin(u * Math.PI * 5.3 + phase2);
    ridgeNear[x] =
      horizonY -
      0.015 -
      0.045 * Math.sin(u * Math.PI * 3.2 + phase3) -
      0.02 * Math.cos(u * Math.PI * 7.5 + phase1);
  }

  for (let y = 0; y < height; y += 1) {
    const v = y / Math.max(1, height - 1);
    for (let x = 0; x < width; x += 1) {
      const u = x / Math.max(1, width - 1);
      let r = 0;
      let g = 0;
      let b = 0;

      if (spec.style === "studio-noir") {
        // Soft directional studio key light + dark moody backdrop.
        const dx = (u - sunX) * 1.15;
        const dy = (v - sunY) * 0.9;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const keyGlow = Math.exp(-dist * dist * 4.2);
        const rimGlow = Math.exp(-Math.pow(u - 0.78, 2) * 14 - Math.pow(v - 0.45, 2) * 6);
        r = lerp(foreground[0], skyTop[0], 0.35 + 0.45 * (1 - v)) + horizon[0] * keyGlow * 0.55 + skyMid[0] * rimGlow * 0.3;
        g = lerp(foreground[1], skyTop[1], 0.35 + 0.45 * (1 - v)) + horizon[1] * keyGlow * 0.5 + skyMid[1] * rimGlow * 0.28;
        b = lerp(foreground[2], skyTop[2], 0.35 + 0.45 * (1 - v)) + horizon[2] * keyGlow * 0.45 + skyMid[2] * rimGlow * 0.25;

        // Soft editorial silhouette curve
        const bodyDx = (u - 0.5) * 1.75;
        const bodyDy = (v - 0.76) * 1.1;
        const silhouette = smoothstep(0.55, 0.35, Math.sqrt(bodyDx * bodyDx + bodyDy * bodyDy));
        const headDist = Math.sqrt(Math.pow((u - 0.5) * 3.1, 2) + Math.pow((v - 0.41) * 2.5, 2));
        const head = smoothstep(0.45, 0.26, headDist);
        const subject = Math.max(silhouette, head);
        if (subject > 0.001) {
          const rim = smoothstep(0.32, 0.65, u) * 0.35;
          r = lerp(r, foreground[0] * 0.55 + horizon[0] * rim, subject * 0.75);
          g = lerp(g, foreground[1] * 0.55 + horizon[1] * rim, subject * 0.75);
          b = lerp(b, foreground[2] * 0.55 + horizon[2] * rim, subject * 0.75);
        }
      } else {
        // Multi-stop sky gradient
        const skyT = smoothstep(0, horizonY, v);
        if (skyT < 0.55) {
          const k = skyT / 0.55;
          r = lerp(skyTop[0], skyMid[0], k);
          g = lerp(skyTop[1], skyMid[1], k);
          b = lerp(skyTop[2], skyMid[2], k);
        } else {
          const k = (skyT - 0.55) / 0.45;
          r = lerp(skyMid[0], horizon[0], k);
          g = lerp(skyMid[1], horizon[1], k);
          b = lerp(skyMid[2], horizon[2], k);
        }

        // Warm sun / atmospheric bloom
        const sdx = (u - sunX) * (width / height);
        const sdy = v - sunY;
        const sunDist = Math.sqrt(sdx * sdx + sdy * sdy);
        const sunGlow = Math.exp(-sunDist * sunDist * 5.2);
        r += (255 - r) * sunGlow * 0.52;
        g += (240 - g) * sunGlow * 0.44;
        b += (210 - b) * sunGlow * 0.32;

        // Layered mountains / foothills
        if (v >= ridgeFar[x]!) {
          const blend = smoothstep(ridgeFar[x]!, ridgeFar[x]! + 0.015, v);
          const farR = lerp(foreground[0], skyMid[0], 0.48);
          const farG = lerp(foreground[1], skyMid[1], 0.48);
          const farB = lerp(foreground[2], skyMid[2], 0.48);
          r = lerp(r, farR, blend * 0.82);
          g = lerp(g, farG, blend * 0.82);
          b = lerp(b, farB, blend * 0.82);
        }

        if (v >= ridgeNear[x]!) {
          const blend = smoothstep(ridgeNear[x]!, ridgeNear[x]! + 0.012, v);
          const nearR = lerp(foreground[0], horizon[0], 0.2);
          const nearG = lerp(foreground[1], horizon[1], 0.2);
          const nearB = lerp(foreground[2], horizon[2], 0.2);
          r = lerp(r, nearR, blend * 0.9);
          g = lerp(g, nearG, blend * 0.9);
          b = lerp(b, nearB, blend * 0.9);
        }

        // Lake reflection or warm foreground meadow
        if (v >= horizonY) {
          const waterT = smoothstep(horizonY, 1, v);
          if (spec.style === "lake-sunset" || spec.style === "alpine-morning") {
            const ripple = Math.sin(v * 95 + u * 18) * 0.5 + 0.5;
            const shimmer =
              Math.exp(-Math.pow((u - sunX) * 4.5, 2)) * (1 - waterT * 0.55) * (0.45 + 0.55 * ripple);
            r = lerp(horizon[0] * 0.82, foreground[0] * 0.72, waterT) + 75 * shimmer;
            g = lerp(horizon[1] * 0.82, foreground[1] * 0.75, waterT) + 60 * shimmer;
            b = lerp(horizon[2] * 0.88, foreground[2] * 0.82, waterT) + 42 * shimmer;
          } else {
            r = lerp(foreground[0] * 1.05, foreground[0] * 0.6, waterT);
            g = lerp(foreground[1] * 1.05, foreground[1] * 0.6, waterT);
            b = lerp(foreground[2] * 1.05, foreground[2] * 0.6, waterT);
          }
        }
      }

      // Soft warm bokeh highlights
      for (const orb of bokeh) {
        const bx = (u - orb.cx) * (width / height);
        const by = v - orb.cy;
        const d = Math.sqrt(bx * bx + by * by);
        if (d < orb.radius) {
          const alpha = smoothstep(orb.radius, orb.radius * 0.15, d) * orb.intensity;
          r = lerp(r, Math.min(255, horizon[0] + 65), alpha);
          g = lerp(g, Math.min(255, horizon[1] + 55), alpha);
          b = lerp(b, Math.min(255, horizon[2] + 35), alpha);
        }
      }

      // Subtle natural optical vignette + gentle film grain
      const vx = (u - 0.5) * 1.65;
      const vy = (v - 0.5) * 1.65;
      const vignette = 1 - Math.min(0.32, (vx * vx + vy * vy) * 0.18);
      const grain = (rand() - 0.5) * 6;

      const idx = (y * width + x) * 3;
      rgb[idx] = clampByte(r * vignette + grain);
      rgb[idx + 1] = clampByte(g * vignette + grain);
      rgb[idx + 2] = clampByte(b * vignette + grain);
    }
  }

  return rgb;
}

// --- Pure TypeScript Baseline DCT JPEG Encoder (4:4:4 YCbCr, ISO/IEC 10918-1) ---

const ZIGZAG_ORDER = new Uint8Array([
  0, 1, 5, 6, 14, 15, 27, 28,
  2, 4, 7, 13, 16, 26, 29, 42,
  3, 8, 12, 17, 25, 30, 41, 43,
  9, 11, 18, 24, 31, 40, 44, 53,
  10, 19, 23, 32, 39, 45, 52, 54,
  20, 22, 33, 38, 46, 51, 55, 60,
  21, 34, 37, 47, 50, 56, 59, 61,
  35, 36, 48, 49, 57, 58, 62, 63,
]);

const BASE_LUMA_QUANT = new Uint8Array([
  16, 11, 10, 16, 24, 40, 51, 61,
  12, 12, 14, 19, 26, 58, 60, 55,
  14, 13, 16, 24, 40, 57, 69, 56,
  14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77,
  24, 35, 55, 64, 81, 104, 113, 92,
  49, 64, 78, 87, 103, 121, 120, 101,
  72, 92, 95, 98, 112, 100, 103, 99,
]);

const BASE_CHROMA_QUANT = new Uint8Array([
  17, 18, 24, 47, 99, 99, 99, 99,
  18, 21, 26, 66, 99, 99, 99, 99,
  24, 26, 56, 99, 99, 99, 99, 99,
  47, 66, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
]);

// Standard Annex K Huffman tables
const STD_DC_LUMA_NRCODES = [0, 0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const STD_DC_LUMA_VALUES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

const STD_AC_LUMA_NRCODES = [0, 0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d];
const STD_AC_LUMA_VALUES = [
  0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07,
  0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0,
  0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
  0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49,
  0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69,
  0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
  0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7,
  0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5,
  0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
  0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
  0xf9, 0xfa,
];

const STD_DC_CHROMA_NRCODES = [0, 0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0];
const STD_DC_CHROMA_VALUES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

const STD_AC_CHROMA_NRCODES = [0, 0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77];
const STD_AC_CHROMA_VALUES = [
  0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71,
  0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0,
  0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26,
  0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48,
  0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68,
  0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87,
  0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5,
  0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3,
  0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda,
  0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
  0xf9, 0xfa,
];

type HuffTable = Array<[number, number] | undefined>;

function buildHuffmanTable(nrcodes: readonly number[], values: readonly number[]): HuffTable {
  const table: HuffTable = [];
  let code = 0;
  let pos = 0;
  for (let len = 1; len <= 16; len += 1) {
    const count = nrcodes[len] ?? 0;
    for (let i = 0; i < count; i += 1) {
      table[values[pos++]!] = [code, len];
      code += 1;
    }
    code <<= 1;
  }
  return table;
}

const YDC_HT = buildHuffmanTable(STD_DC_LUMA_NRCODES, STD_DC_LUMA_VALUES);
const YAC_HT = buildHuffmanTable(STD_AC_LUMA_NRCODES, STD_AC_LUMA_VALUES);
const UVDC_HT = buildHuffmanTable(STD_DC_CHROMA_NRCODES, STD_DC_CHROMA_VALUES);
const UVAC_HT = buildHuffmanTable(STD_AC_CHROMA_NRCODES, STD_AC_CHROMA_VALUES);

// Precompute 1D DCT cosine basis matrix (8×8)
const DCT_COS = new Float64Array(64);
for (let u = 0; u < 8; u += 1) {
  const cu = u === 0 ? Math.SQRT1_2 : 1;
  for (let x = 0; x < 8; x += 1) {
    DCT_COS[u * 8 + x] = 0.5 * cu * Math.cos(((2 * x + 1) * u * Math.PI) / 16);
  }
}

function fdct8x8(input: Float64Array, tmp: Float64Array, out: Float64Array): void {
  // Rows
  for (let r = 0; r < 8; r += 1) {
    const rowOff = r * 8;
    for (let u = 0; u < 8; u += 1) {
      const cosOff = u * 8;
      let sum = 0;
      for (let x = 0; x < 8; x += 1) {
        sum += input[rowOff + x]! * DCT_COS[cosOff + x]!;
      }
      tmp[rowOff + u] = sum;
    }
  }
  // Columns
  for (let c = 0; c < 8; c += 1) {
    for (let v = 0; v < 8; v += 1) {
      const cosOff = v * 8;
      let sum = 0;
      for (let y = 0; y < 8; y += 1) {
        sum += tmp[y * 8 + c]! * DCT_COS[cosOff + y]!;
      }
      out[v * 8 + c] = sum;
    }
  }
}

function scaleQuantTable(base: Uint8Array, quality: number): Uint8Array {
  const q = Math.max(1, Math.min(100, Math.round(quality)));
  const sf = q < 50 ? Math.floor(5000 / q) : 200 - q * 2;
  const table = new Uint8Array(64);
  for (let i = 0; i < 64; i += 1) {
    const scaled = Math.floor((base[i]! * sf + 50) / 100);
    table[ZIGZAG_ORDER[i]!] = Math.max(1, Math.min(255, scaled));
  }
  return table;
}

function bitCategoryAndValue(val: number): [number, number] {
  if (val === 0) return [0, 0];
  const absVal = val < 0 ? -val : val;
  let bits = 0;
  let tmp = absVal;
  while (tmp > 0) {
    bits += 1;
    tmp >>= 1;
  }
  const encoded = val < 0 ? val + ((1 << bits) - 1) : val;
  return [bits, encoded];
}

/**
 * Encodes an RGB24 buffer into a standards-compliant Baseline DCT JPEG (`image/jpeg`).
 */
export function encodeRgbToJpeg(
  rgb: Uint8Array,
  width: number,
  height: number,
  quality = 82,
): Uint8Array {
  const yQuantZig = scaleQuantTable(BASE_LUMA_QUANT, quality);
  const uvQuantZig = scaleQuantTable(BASE_CHROMA_QUANT, quality);

  // Build natural-order quantization divisors for direct post-FDCT division
  const yQuantNat = new Float64Array(64);
  const uvQuantNat = new Float64Array(64);
  for (let i = 0; i < 64; i += 1) {
    yQuantNat[i] = yQuantZig[ZIGZAG_ORDER[i]!]!;
    uvQuantNat[i] = uvQuantZig[ZIGZAG_ORDER[i]!]!;
  }

  const out: number[] = [];
  const pushByte = (b: number) => out.push(b & 0xff);
  const pushWord = (w: number) => {
    out.push((w >> 8) & 0xff, w & 0xff);
  };

  // SOI
  pushWord(0xffd8);

  // APP0 (JFIF 1.01)
  pushWord(0xffe0);
  pushWord(16);
  out.push(0x4a, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, 0, 1, 0, 1, 0, 0);

  // DQT (Luminance table 0 + Chrominance table 1)
  pushWord(0xffdb);
  pushWord(132);
  pushByte(0);
  for (let i = 0; i < 64; i += 1) pushByte(yQuantZig[i]!);
  pushByte(1);
  for (let i = 0; i < 64; i += 1) pushByte(uvQuantZig[i]!);

  // SOF0 (Baseline DCT, 8-bit, 3 components 4:4:4)
  pushWord(0xffc0);
  pushWord(17);
  pushByte(8);
  pushWord(height);
  pushWord(width);
  pushByte(3);
  out.push(1, 0x11, 0); // Y
  out.push(2, 0x11, 1); // Cb
  out.push(3, 0x11, 1); // Cr

  // DHT (4 standard Huffman tables)
  const writeDht = (info: number, nrcodes: readonly number[], values: readonly number[]) => {
    pushByte(info);
    for (let i = 1; i <= 16; i += 1) pushByte(nrcodes[i] ?? 0);
    for (const v of values) pushByte(v);
  };
  const dhtLen =
    2 +
    (1 + 16 + STD_DC_LUMA_VALUES.length) +
    (1 + 16 + STD_AC_LUMA_VALUES.length) +
    (1 + 16 + STD_DC_CHROMA_VALUES.length) +
    (1 + 16 + STD_AC_CHROMA_VALUES.length);
  pushWord(0xffc4);
  pushWord(dhtLen);
  writeDht(0x00, STD_DC_LUMA_NRCODES, STD_DC_LUMA_VALUES);
  writeDht(0x10, STD_AC_LUMA_NRCODES, STD_AC_LUMA_VALUES);
  writeDht(0x01, STD_DC_CHROMA_NRCODES, STD_DC_CHROMA_VALUES);
  writeDht(0x11, STD_AC_CHROMA_NRCODES, STD_AC_CHROMA_VALUES);

  // SOS
  pushWord(0xffda);
  pushWord(12);
  pushByte(3);
  out.push(1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0);

  // Bit writer with JPEG 0xFF -> 0xFF 0x00 byte stuffing
  let bitBuf = 0;
  let bitCount = 0;
  const writeBits = (code: number, length: number) => {
    bitBuf = (bitBuf << length) | (code & ((1 << length) - 1));
    bitCount += length;
    while (bitCount >= 8) {
      bitCount -= 8;
      const byte = (bitBuf >> bitCount) & 0xff;
      out.push(byte);
      if (byte === 0xff) out.push(0x00);
    }
  };

  const yBlock = new Float64Array(64);
  const cbBlock = new Float64Array(64);
  const crBlock = new Float64Array(64);
  const dctTmp = new Float64Array(64);
  const dctOut = new Float64Array(64);
  const zz = new Int32Array(64);

  const encodeBlock = (
    block: Float64Array,
    quantNat: Float64Array,
    prevDc: number,
    dcHt: HuffTable,
    acHt: HuffTable,
  ): number => {
    fdct8x8(block, dctTmp, dctOut);
    for (let i = 0; i < 64; i += 1) {
      const qVal = Math.round(dctOut[i]! / quantNat[i]!);
      zz[ZIGZAG_ORDER[i]!] = qVal;
    }

    // DC coefficient
    const dc = zz[0]!;
    const diff = dc - prevDc;
    if (diff === 0) {
      const sym = dcHt[0]!;
      writeBits(sym[0], sym[1]);
    } else {
      const [cat, bits] = bitCategoryAndValue(diff);
      const sym = dcHt[cat]!;
      writeBits(sym[0], sym[1]);
      writeBits(bits, cat);
    }

    // AC coefficients
    let lastNonZero = 63;
    while (lastNonZero > 0 && zz[lastNonZero] === 0) {
      lastNonZero -= 1;
    }

    if (lastNonZero === 0) {
      const eob = acHt[0x00]!;
      writeBits(eob[0], eob[1]);
      return dc;
    }

    let zeroRun = 0;
    for (let i = 1; i <= lastNonZero; i += 1) {
      const val = zz[i]!;
      if (val === 0) {
        zeroRun += 1;
        if (zeroRun === 16) {
          const zrl = acHt[0xf0]!;
          writeBits(zrl[0], zrl[1]);
          zeroRun = 0;
        }
      } else {
        const [cat, bits] = bitCategoryAndValue(val);
        const sym = acHt[(zeroRun << 4) | cat]!;
        writeBits(sym[0], sym[1]);
        writeBits(bits, cat);
        zeroRun = 0;
      }
    }

    if (lastNonZero < 63) {
      const eob = acHt[0x00]!;
      writeBits(eob[0], eob[1]);
    }

    return dc;
  };

  let prevY = 0;
  let prevCb = 0;
  let prevCr = 0;

  for (let by = 0; by < height; by += 8) {
    for (let bx = 0; bx < width; bx += 8) {
      for (let dy = 0; dy < 8; dy += 1) {
        const py = Math.min(height - 1, by + dy);
        for (let dx = 0; dx < 8; dx += 1) {
          const px = Math.min(width - 1, bx + dx);
          const idx = (py * width + px) * 3;
          const r = rgb[idx]!;
          const g = rgb[idx + 1]!;
          const b = rgb[idx + 2]!;
          const k = dy * 8 + dx;
          yBlock[k] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
          cbBlock[k] = -0.168736 * r - 0.331264 * g + 0.5 * b;
          crBlock[k] = 0.5 * r - 0.418688 * g - 0.081312 * b;
        }
      }

      prevY = encodeBlock(yBlock, yQuantNat, prevY, YDC_HT, YAC_HT);
      prevCb = encodeBlock(cbBlock, uvQuantNat, prevCb, UVDC_HT, UVAC_HT);
      prevCr = encodeBlock(crBlock, uvQuantNat, prevCr, UVDC_HT, UVAC_HT);
    }
  }

  // Pad remaining bits with 1s before EOI
  if (bitCount > 0) {
    writeBits((1 << (8 - bitCount)) - 1, 8 - bitCount);
  }

  // EOI
  pushWord(0xffd9);
  return new Uint8Array(out);
}

// --- Pure TypeScript Lossless WebP (VP8L) Encoder with 256-Color Palette ---

const REV8 = new Uint8Array(256);
for (let i = 0; i < 256; i += 1) {
  let x = i;
  let r = 0;
  for (let b = 0; b < 8; b += 1) {
    r = (r << 1) | (x & 1);
    x >>= 1;
  }
  REV8[i] = r;
}

// 4x4 Bayer matrix normalized to [-0.5, 0.5] for smooth palette dithering
const BAYER_4X4 = [
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5,
].map((v) => (v + 0.5) / 16 - 0.5);

class LsbBitWriter {
  private readonly bytes: number[] = [];
  private acc = 0;
  private bitCount = 0;

  writeBits(value: number, count: number): void {
    let v = value >>> 0;
    let remaining = count;
    while (remaining > 0) {
      const space = 8 - this.bitCount;
      const take = Math.min(space, remaining);
      const mask = (1 << take) - 1;
      this.acc |= (v & mask) << this.bitCount;
      this.bitCount += take;
      v >>>= take;
      remaining -= take;
      if (this.bitCount === 8) {
        this.bytes.push(this.acc & 0xff);
        this.acc = 0;
        this.bitCount = 0;
      }
    }
  }

  finish(): Uint8Array {
    if (this.bitCount > 0) {
      this.bytes.push(this.acc & 0xff);
      this.acc = 0;
      this.bitCount = 0;
    }
    return new Uint8Array(this.bytes);
  }
}

/**
 * Writes a VP8L normal prefix code where symbols `0..255` all have code length 8
 * (complete binary tree; symbol `s` encodes as `REV8[s]`).
 *
 * Per RFC 9649 §3.4.2, `kCodeLengthCodeOrder` is:
 * `[17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]`
 * so symbol 18 is at index 1, symbol 16 is at index 8, and symbol 8 is at index 11.
 */
function writeFixed8BitPrefixCode(writer: LsbBitWriter, alphabetSize: number): void {
  writer.writeBits(0, 1); // is_simple = 0 (normal code)
  writer.writeBits(8, 4); // num_code_lengths = 4 + 8 = 12 (covers indices 0..11)

  if (alphabetSize === 256) {
    // 2 code-length symbols: 8 (index 11) and 16 (index 8), both length 1:
    // canonical codes: symbol 8 -> 0, symbol 16 -> 1.
    for (let i = 0; i < 12; i += 1) {
      writer.writeBits(i === 8 || i === 11 ? 1 : 0, 3);
    }
    writer.writeBits(0, 1); // use_max_symbol = 0
    writer.writeBits(0, 1); // symbol 8 -> len[0] = 8
    for (let i = 0; i < 42; i += 1) {
      writer.writeBits(1, 1); // symbol 16 (repeat prev)
      writer.writeBits(3, 2); // repeat 6 times (42 * 6 = 252)
    }
    writer.writeBits(1, 1); // symbol 16
    writer.writeBits(0, 2); // repeat 3 times -> 1 + 252 + 3 = 256 symbols
    return;
  }

  // alphabetSize === 280 (Green + 24 length codes, no color cache):
  // 3 code-length symbols: 8 (len 1 -> code 0), 16 (len 2 -> code 10 -> LSB 01 = 1),
  // 18 (len 2 -> code 11 -> LSB 11 = 3).
  for (let i = 0; i < 12; i += 1) {
    writer.writeBits(i === 11 ? 1 : i === 1 || i === 8 ? 2 : 0, 3);
  }
  writer.writeBits(0, 1); // use_max_symbol = 0
  writer.writeBits(0, 1); // symbol 8 -> len[0] = 8
  for (let i = 0; i < 42; i += 1) {
    writer.writeBits(1, 2); // symbol 16 (LSB 01)
    writer.writeBits(3, 2); // repeat 6 times
  }
  writer.writeBits(1, 2); // symbol 16
  writer.writeBits(0, 2); // repeat 3 times -> 256 symbols
  writer.writeBits(3, 2); // symbol 18 (repeat zeros, LSB 11)
  writer.writeBits(alphabetSize - 256 - 11, 7); // 24 zeros -> 280 symbols
}

function writeSingleSymbolPrefixCode(writer: LsbBitWriter, symbol: number): void {
  writer.writeBits(1, 1); // is_simple = 1
  writer.writeBits(0, 1); // num_symbols - 1 = 0 (1 symbol)
  if (symbol <= 1) {
    writer.writeBits(0, 1); // is_first_8bits = 0
    writer.writeBits(symbol, 1);
  } else {
    writer.writeBits(1, 1); // is_first_8bits = 1
    writer.writeBits(symbol, 8);
  }
}

function writeTwoSymbolPrefixCode(writer: LsbBitWriter, sym0: number, sym1: number): void {
  writer.writeBits(1, 1); // is_simple = 1
  writer.writeBits(1, 1); // num_symbols - 1 = 1 (2 symbols)
  if (sym0 <= 1) {
    writer.writeBits(0, 1);
    writer.writeBits(sym0, 1);
  } else {
    writer.writeBits(1, 1);
    writer.writeBits(sym0, 8);
  }
  writer.writeBits(sym1, 8);
}

/**
 * Encodes an RGB24 buffer into a standards-compliant Lossless WebP (`image/webp`, VP8L)
 * using a 256-color ColorIndexingTransform (3-3-2 RGB cube + ordered Bayer dithering).
 */
export function encodeRgbToWebp(
  rgb: Uint8Array,
  width: number,
  height: number,
): Uint8Array {
  // Build a 256-entry RGB palette (8 levels R × 8 levels G × 4 levels B)
  // tuned to the actual min/max channel bounds of this image for silky-smooth gradients!
  let minR = 255, maxR = 0;
  let minG = 255, maxG = 0;
  let minB = 255, maxB = 0;
  for (let i = 0; i < rgb.length; i += 3) {
    const r = rgb[i]!;
    const g = rgb[i + 1]!;
    const b = rgb[i + 2]!;
    if (r < minR) minR = r;
    if (r > maxR) maxR = r;
    if (g < minG) minG = g;
    if (g > maxG) maxG = g;
    if (b < minB) minB = b;
    if (b > maxB) maxB = b;
  }
  const spanR = Math.max(1, maxR - minR);
  const spanG = Math.max(1, maxG - minG);
  const spanB = Math.max(1, maxB - minB);

  const paletteR = new Uint8Array(256);
  const paletteG = new Uint8Array(256);
  const paletteB = new Uint8Array(256);
  for (let ri = 0; ri < 8; ri += 1) {
    for (let gi = 0; gi < 8; gi += 1) {
      for (let bi = 0; bi < 4; bi += 1) {
        const idx = (ri << 5) | (gi << 2) | bi;
        paletteR[idx] = clampByte(minR + (spanR * ri) / 7);
        paletteG[idx] = clampByte(minG + (spanG * gi) / 7);
        paletteB[idx] = clampByte(minB + (spanB * bi) / 3);
      }
    }
  }

  const writer = new LsbBitWriter();

  // VP8L signature + image header
  writer.writeBits(0x2f, 8);
  writer.writeBits(width - 1, 14);
  writer.writeBits(height - 1, 14);
  writer.writeBits(0, 1); // alpha_is_used = 0
  writer.writeBits(0, 3); // version_number = 0

  // Transform 1: Color Indexing Transform (type = 3) with 256-entry palette
  writer.writeBits(1, 1); // transform present
  writer.writeBits(3, 2); // COLOR_INDEXING_TRANSFORM
  writer.writeBits(255, 8); // color_table_size - 1 = 255 -> 256 colors

  // Palette sub-image (256 × 1, delta-encoded ARGB pixels)
  writer.writeBits(0, 1); // color_cache = 0
  writeFixed8BitPrefixCode(writer, 256 + 24); // Green
  writeFixed8BitPrefixCode(writer, 256); // Red
  writeFixed8BitPrefixCode(writer, 256); // Blue
  writeTwoSymbolPrefixCode(writer, 0, 255); // Alpha: 0 -> bit 0, 255 -> bit 1
  writeSingleSymbolPrefixCode(writer, 0); // Distance (unused)

  let prevR = 0;
  let prevG = 0;
  let prevB = 0;
  let prevA = 0;
  for (let i = 0; i < 256; i += 1) {
    const r = paletteR[i]!;
    const g = paletteG[i]!;
    const b = paletteB[i]!;
    const a = 255;
    const dr = (r - prevR) & 0xff;
    const dg = (g - prevG) & 0xff;
    const db = (b - prevB) & 0xff;
    const da = (a - prevA) & 0xff;
    writer.writeBits(REV8[dg]!, 8);
    writer.writeBits(REV8[dr]!, 8);
    writer.writeBits(REV8[db]!, 8);
    writer.writeBits(da === 255 ? 1 : 0, 1);
    prevR = r;
    prevG = g;
    prevB = b;
    prevA = a;
  }

  // No further transforms
  writer.writeBits(0, 1);
  // Main image: no color cache, no meta prefix codes
  writer.writeBits(0, 1);
  writer.writeBits(0, 1);

  // Main image 5 prefix codes: Green = 8-bit palette index; R/B/A/D = single-symbol 0 (0 bits/pixel!)
  writeFixed8BitPrefixCode(writer, 256 + 24);
  writeSingleSymbolPrefixCode(writer, 0);
  writeSingleSymbolPrefixCode(writer, 0);
  writeSingleSymbolPrefixCode(writer, 0);
  writeSingleSymbolPrefixCode(writer, 0);

  for (let y = 0; y < height; y += 1) {
    const by = (y & 3) << 2;
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 3;
      const d = BAYER_4X4[by | (x & 3)]!;
      const rn = ((rgb[idx]! - minR) / spanR) * 7 + d;
      const gn = ((rgb[idx + 1]! - minG) / spanG) * 7 + d;
      const bn = ((rgb[idx + 2]! - minB) / spanB) * 3 + d;
      const ri = Math.max(0, Math.min(7, Math.round(rn)));
      const gi = Math.max(0, Math.min(7, Math.round(gn)));
      const bi = Math.max(0, Math.min(3, Math.round(bn)));
      const paletteIndex = (ri << 5) | (gi << 2) | bi;
      writer.writeBits(REV8[paletteIndex]!, 8);
    }
  }

  const vp8lPayload = writer.finish();
  const paddedLen = vp8lPayload.byteLength + (vp8lPayload.byteLength & 1);
  const riffSize = 4 + 8 + paddedLen; // "WEBP" + "VP8L" chunk header + padded payload
  const out = new Uint8Array(8 + riffSize);
  const view = new DataView(out.buffer);

  // "RIFF" <riffSize> "WEBP" "VP8L" <payloadSize>
  out.set([0x52, 0x49, 0x46, 0x46], 0);
  view.setUint32(4, riffSize, true);
  out.set([0x57, 0x45, 0x42, 0x50], 8);
  out.set([0x56, 0x50, 0x38, 0x4c], 12);
  view.setUint32(16, vp8lPayload.byteLength, true);
  out.set(vp8lPayload, 20);

  return out;
}

/**
 * Generates real `thumb.webp`, `web.jpg`, and `full.jpg` buffers with matching
 * aspect ratios and IEEE 802.3 CRC-32 hashes for live demo galleries & streaming ZIPs.
 */
export function generateDemoPhotoVariants(
  spec: DemoPhotoArtSpec,
): GeneratedDemoPhotoVariants {
  const isPortrait = spec.orientation === "portrait";
  const thumbW = isPortrait ? 200 : 300;
  const thumbH = isPortrait ? 300 : 200;
  const webW = isPortrait ? 800 : 1200;
  const webH = isPortrait ? 1200 : 800;
  const fullW = isPortrait ? 1000 : 1500;
  const fullH = isPortrait ? 1500 : 1000;

  const thumbRgb = renderDemoPhotoRgb(spec, thumbW, thumbH);
  const webRgb = renderDemoPhotoRgb(spec, webW, webH);
  const fullRgb = renderDemoPhotoRgb(spec, fullW, fullH);

  const thumbBuffer = encodeRgbToWebp(thumbRgb, thumbW, thumbH);
  const webBuffer = encodeRgbToJpeg(webRgb, webW, webH, 82);
  const fullBuffer = encodeRgbToJpeg(fullRgb, fullW, fullH, 90);

  return {
    width: fullW,
    height: fullH,
    thumbBuffer,
    webBuffer,
    fullBuffer,
    thumbBytes: thumbBuffer.byteLength,
    webBytes: webBuffer.byteLength,
    fullBytes: fullBuffer.byteLength,
    webCrc32: crc32Hex(webBuffer),
    fullCrc32: crc32Hex(fullBuffer),
  };
}
