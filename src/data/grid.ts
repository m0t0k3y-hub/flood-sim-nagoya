// 解析グリッド：地理院タイルの z15 ピクセル（約3.9m）を1セルとする。
// 範囲（経緯度）→ グローバルピクセル座標 → ローカル座標（北西隅を原点、メートル）

export interface BBox {
  west: number;
  south: number;
  east: number;
  north: number;
}

export const Z = 15;
const EARTH = 40075016.686;

export const gpx = (lon: number, z = Z) => ((lon + 180) / 360) * 2 ** z * 256;
export const gpy = (lat: number, z = Z) => {
  const r = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z * 256;
};
export const lonOf = (px: number, z = Z) => (px / (2 ** z * 256)) * 360 - 180;
export const latOf = (py: number, z = Z) => {
  const n = Math.PI - (2 * Math.PI * py) / (2 ** z * 256);
  return (180 / Math.PI) * Math.atan(Math.sinh(n));
};

export interface Grid {
  bbox: BBox;
  /** グローバルピクセル座標での北西隅（z15） */
  px0: number;
  py0: number;
  W: number;
  H: number;
  /** 1セルの実距離 [m]（範囲中心の緯度で計算） */
  cell: number;
  /** 東西・南北の実距離 [m] */
  widthM: number;
  heightM: number;
}

export function makeGrid(b: BBox): Grid {
  const px0 = Math.floor(gpx(b.west));
  const py0 = Math.floor(gpy(b.north));
  const W = Math.ceil(gpx(b.east)) - px0;
  const H = Math.ceil(gpy(b.south)) - py0;
  const midLat = (b.north + b.south) / 2;
  const cell = (EARTH / 2 ** Z / 256) * Math.cos((midLat * Math.PI) / 180);
  // 実際のグリッドの端に合わせて bbox を取り直す
  const bbox = { west: lonOf(px0), east: lonOf(px0 + W), north: latOf(py0), south: latOf(py0 + H) };
  return { bbox, px0, py0, W, H, cell, widthM: W * cell, heightM: H * cell };
}

/** 経緯度 → ローカル座標 [m]（x: 東向き、y: 南向き、北西隅が原点） */
export function toLocal(g: Grid, lon: number, lat: number): [number, number] {
  return [(gpx(lon) - g.px0) * g.cell, (gpy(lat) - g.py0) * g.cell];
}

/** 中心と一辺の長さ [km] から範囲を作る */
export function bboxAround(lon: number, lat: number, sizeKm: number): BBox {
  const dLat = sizeKm / 2 / 111.32;
  const dLon = sizeKm / 2 / (111.32 * Math.cos((lat * Math.PI) / 180));
  return { west: lon - dLon, east: lon + dLon, south: lat - dLat, north: lat + dLat };
}

/** 同時実行数を絞って非同期処理を回す */
export async function pool<T, R>(items: T[], n: number, fn: (t: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, run));
  return out;
}

export type Progress = (msg: string, done?: number, total?: number) => void;
