// 地理院タイルの取得：標高（PNG標高タイル）と空中写真
// https://maps.gsi.go.jp/development/demtile.html

import { Z, pool, type Grid, type Progress } from './grid';

const BASE = 'https://cyberjapandata.gsi.go.jp/xyz';

/** z15 で使う標高タイルの優先順位（5m → 10m は z14 で別処理） */
const DEM_LAYERS = ['dem5a_png', 'dem5b_png', 'dem5c_png'] as const;

async function fetchPixels(url: string): Promise<Uint8ClampedArray | null> {
  const res = await fetch(url);
  if (!res.ok) return null; // 404 = その場所にデータなし
  const bmp = await createImageBitmap(await res.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  const c = new OffscreenCanvas(256, 256);
  const cx = c.getContext('2d', { willReadFrequently: true })!;
  cx.drawImage(bmp, 0, 0);
  return cx.getImageData(0, 0, 256, 256).data;
}

/** PNG標高タイルの1画素 → 標高[m]。無効値は NaN */
function decode(px: Uint8ClampedArray, i: number): number {
  let x = px[i * 4] * 65536 + px[i * 4 + 1] * 256 + px[i * 4 + 2];
  if (x === 8388608) return NaN;
  if (x > 8388608) x -= 16777216;
  return x * 0.01;
}

function tilesOf(g: Grid, z: number) {
  const s = 2 ** (z - Z);
  const tx0 = Math.floor((g.px0 * s) / 256), tx1 = Math.floor(((g.px0 + g.W) * s - 1) / 256);
  const ty0 = Math.floor((g.py0 * s) / 256), ty1 = Math.floor(((g.py0 + g.H) * s - 1) / 256);
  const list: [number, number][] = [];
  for (let y = ty0; y <= ty1; y++) for (let x = tx0; x <= tx1; x++) list.push([x, y]);
  return list;
}

export interface Dem {
  h: Float32Array;
  /** 各セルの出典 0:なし 1:5mA 2:5mB 3:5mC 4:10m */
  src: Uint8Array;
  min: number;
  max: number;
}

export async function loadDem(g: Grid, progress: Progress): Promise<Dem> {
  const { W, H } = g;
  const h = new Float32Array(W * H).fill(NaN);
  const src = new Uint8Array(W * H);
  const tiles = tilesOf(g, Z);
  let done = 0;
  const total = tiles.length;

  await pool(tiles, 8, async ([tx, ty]) => {
    for (let li = 0; li < DEM_LAYERS.length; li++) {
      const px = await fetchPixels(`${BASE}/${DEM_LAYERS[li]}/${Z}/${tx}/${ty}.png`);
      if (!px) continue;
      let missing = 0;
      for (let yy = 0; yy < 256; yy++) {
        const gy = ty * 256 + yy - g.py0;
        if (gy < 0 || gy >= H) continue;
        for (let xx = 0; xx < 256; xx++) {
          const gx = tx * 256 + xx - g.px0;
          if (gx < 0 || gx >= W) continue;
          const k = gy * W + gx;
          if (!Number.isNaN(h[k])) continue;
          const v = decode(px, yy * 256 + xx);
          if (Number.isNaN(v)) { missing++; continue; }
          h[k] = v;
          src[k] = li + 1;
        }
      }
      if (missing === 0) break; // このタイルは埋まった
    }
    progress('標高タイル', ++done, total);
  });

  // 5mで埋まらない所（河川の水面など）は 10m（z14）で補う
  const holes = h.some(Number.isNaN);
  if (holes) {
    const t14 = new Set(tiles.map(([x, y]) => `${x >> 1}/${y >> 1}`));
    await pool([...t14], 6, async (key) => {
      const [tx, ty] = key.split('/').map(Number);
      const px = await fetchPixels(`${BASE}/dem_png/14/${tx}/${ty}.png`);
      if (!px) return;
      for (let gy = 0; gy < H; gy++) {
        const yy = ((g.py0 + gy) >> 1) - ty * 256;
        if (yy < 0 || yy >= 256) continue;
        for (let gx = 0; gx < W; gx++) {
          const k = gy * W + gx;
          if (!Number.isNaN(h[k])) continue;
          const xx = ((g.px0 + gx) >> 1) - tx * 256;
          if (xx < 0 || xx >= 256) continue;
          const v = decode(px, yy * 256 + xx);
          if (!Number.isNaN(v)) { h[k] = v; src[k] = 4; }
        }
      }
    });
  }

  // それでも残る穴は近傍で埋める（海など）
  fillHoles(h, W, H);
  let min = Infinity, max = -Infinity;
  for (const v of h) { if (v < min) min = v; if (v > max) max = v; }
  return { h, src, min, max };
}

function fillHoles(h: Float32Array, W: number, H: number) {
  for (let pass = 0; pass < 64; pass++) {
    let left = 0;
    const prev = h.slice();
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const k = y * W + x;
      if (!Number.isNaN(prev[k])) continue;
      let s = 0, n = 0;
      if (x > 0 && !Number.isNaN(prev[k - 1])) { s += prev[k - 1]; n++; }
      if (x < W - 1 && !Number.isNaN(prev[k + 1])) { s += prev[k + 1]; n++; }
      if (y > 0 && !Number.isNaN(prev[k - W])) { s += prev[k - W]; n++; }
      if (y < H - 1 && !Number.isNaN(prev[k + W])) { s += prev[k + W]; n++; }
      if (n) h[k] = s / n; else left++;
    }
    if (!left) return;
  }
  for (let k = 0; k < h.length; k++) if (Number.isNaN(h[k])) h[k] = 0;
}

/** 空中写真（シームレス）を範囲ぴったりの canvas に貼る。z16 なら1セル=2×2画素 */
export async function loadPhoto(g: Grid, progress: Progress, z = 16): Promise<HTMLCanvasElement> {
  const s = 2 ** (z - Z);
  const c = document.createElement('canvas');
  c.width = g.W * s;
  c.height = g.H * s;
  const cx = c.getContext('2d')!;
  cx.fillStyle = '#556';
  cx.fillRect(0, 0, c.width, c.height);
  const tiles = tilesOf(g, z);
  let done = 0;
  await pool(tiles, 8, async ([tx, ty]) => {
    const res = await fetch(`${BASE}/seamlessphoto/${z}/${tx}/${ty}.jpg`);
    if (res.ok) {
      const bmp = await createImageBitmap(await res.blob());
      cx.drawImage(bmp, tx * 256 - g.px0 * s, ty * 256 - g.py0 * s);
    }
    progress('空中写真', ++done, tiles.length);
  });
  return c;
}
