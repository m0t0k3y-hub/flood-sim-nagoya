// PLATEAU：カタログ → 範囲にかかる建築物データセット → タイルセットの葉 → 建物ごとの外形と属性

import { PLATEAU_CATALOG_URL, citiesOf, slimCatalog, type CityEntry, type SlimDataset } from './catalog-types';
import { ecefToLonLat, parseB3dm } from './b3dm';
import { pool, toLocal, type BBox, type Grid, type Progress } from './grid';

export interface Building {
  id: string;
  /** 外形（凸包）ローカル座標 [m]：x0,y0,x1,y1,... */
  hull: Float32Array;
  /** 外形の重心 [m] */
  cx: number;
  cy: number;
  /** 地盤高（T.P. m） */
  z: number;
  /** 高さ [m] */
  h: number;
  /** 地上階数（0 = 不明） */
  storeys: number;
  usage: string;
  /** 公式の想定浸水深 L2（想定最大規模）[m]。河川が複数あれば最大値。無ければ NaN */
  depthL2: number;
}

export interface BuildingSet {
  buildings: Building[];
  /** 浸水深の属性が見つかった河川名 */
  rivers: string[];
  datasets: SlimDataset[];
  tiles: number;
  bytes: number;
}

// ---- カタログ ----
let fullSlim: SlimDataset[] | null = null;
async function slimDirect(): Promise<SlimDataset[]> {
  if (!fullSlim) fullSlim = slimCatalog(await (await fetch(PLATEAU_CATALOG_URL)).json());
  return fullSlim;
}

export async function loadCities(): Promise<CityEntry[]> {
  try {
    const r = await fetch('/api/cities');
    if (r.ok) return await r.json();
  } catch { /* API なし（開発時など）→ 直接取る */ }
  return citiesOf(await slimDirect());
}

async function loadCityCatalog(city: string): Promise<SlimDataset[]> {
  try {
    const r = await fetch(`/api/catalog?city=${city}`);
    if (r.ok) return await r.json();
  } catch { /* fallthrough */ }
  return (await slimDirect()).filter((d) => d.cityCode === city);
}

/** 区（または市）ごとに LOD1 の建築物データセットを1つずつ選ぶ（新しい年度を優先） */
function pickBuildingSets(list: SlimDataset[]): SlimDataset[] {
  const byArea = new Map<string, SlimDataset>();
  const score = (d: SlimDataset) => (d.lod === '1' ? 1e6 : 0) + (d.texture ? 0 : 1e5) + d.year;
  for (const d of list) {
    if (d.type !== 'bldg') continue;
    const key = d.wardCode ?? d.cityCode;
    const cur = byArea.get(key);
    if (!cur || score(d) > score(cur)) byArea.set(key, d);
  }
  return [...byArea.values()];
}

// ---- タイルセット走査 ----
type Region = [number, number, number, number, number, number];
interface TileNode {
  boundingVolume?: { region?: Region };
  content?: { uri?: string; url?: string };
  children?: TileNode[];
}

const RAD = Math.PI / 180;
function hits(node: TileNode, b: BBox): boolean {
  const r = node.boundingVolume?.region;
  if (!r) return true; // region 以外（box など）は判定せず通す
  return !(r[2] < b.west * RAD || r[0] > b.east * RAD || r[3] < b.south * RAD || r[1] > b.north * RAD);
}

/**
 * PLATEAU の建築物タイルセットは refine: REPLACE（子が親を置き換える）なので、
 * 範囲にかかる「いちばん深い」コンテンツだけを集める。
 */
async function collectLeaves(url: string, b: BBox, out: string[], depth = 0): Promise<void> {
  const ts = (await (await fetch(url)).json()) as { root: TileNode };
  const base = new URL('.', url).href;
  const walk = async (node: TileNode): Promise<void> => {
    if (!hits(node, b)) return;
    const kids = (node.children ?? []).filter((c) => hits(c, b));
    if (kids.length) {
      for (const c of kids) await walk(c);
      return;
    }
    const uri = node.content?.uri ?? node.content?.url;
    if (!uri) return;
    const abs = new URL(uri, base).href;
    if (abs.split('?')[0].endsWith('.json')) {
      if (depth < 4) await collectLeaves(abs, b, out, depth + 1); // 外部タイルセット
    } else out.push(abs);
  };
  await walk(ts.root);
}

// ---- 建物の組み立て ----
function hull2d(pts: number[]): number[] {
  const P: [number, number][] = [];
  const seen = new Set<string>();
  for (let i = 0; i < pts.length; i += 2) {
    const x = Math.round(pts[i] * 10) / 10, y = Math.round(pts[i + 1] * 10) / 10, k = `${x},${y}`;
    if (!seen.has(k)) { seen.add(k); P.push([x, y]); }
  }
  if (P.length < 3) return [];
  P.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cr = (o: number[], a: number[], c: number[]) => (a[0] - o[0]) * (c[1] - o[1]) - (a[1] - o[1]) * (c[0] - o[0]);
  const lo: [number, number][] = [], up: [number, number][] = [];
  for (const p of P) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
  for (let i = P.length - 1; i >= 0; i--) { const p = P[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
  return [...lo.slice(0, -1), ...up.slice(0, -1)].flat();
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);
const L2_DEPTH = /^(.+?)_L2（想定最大規模）_浸水深$/;

async function tileBuildings(url: string, g: Grid, rivers: Set<string>): Promise<{ list: Building[]; bytes: number }> {
  const buf = await (await fetch(url)).arrayBuffer();
  const t = await parseB3dm(buf);
  const { n } = t;
  const ids = t.column('gml_id');
  const cxs = t.column('_x'), cys = t.column('_y');
  const zmin = t.column('_zmin'), zmax = t.column('_zmax');
  const hh = t.column('bldg:measuredHeight');
  const st = t.column('bldg:storeysAboveGround');
  const us = t.column('bldg:usage');
  const depthCols = t.keys.flatMap((k) => {
    const m = L2_DEPTH.exec(k);
    if (!m) return [];
    rivers.add(m[1]);
    const c = t.column(k);
    return c ? [c] : [];
  });

  // 頂点をバッチIDごとにローカル座標へ
  const per: number[][] = Array.from({ length: n }, () => []);
  const { ecef, batchId } = t;
  for (let v = 0; v < batchId.length; v++) {
    const b = batchId[v];
    if (b >= n) continue;
    const [lon, lat] = ecefToLonLat(ecef[v * 3], ecef[v * 3 + 1], ecef[v * 3 + 2]);
    const [x, y] = toLocal(g, lon, lat);
    per[b].push(x, y);
  }

  const bb = g.bbox;
  const list: Building[] = [];
  for (let i = 0; i < n; i++) {
    const lon = num(cxs?.[i]), lat = num(cys?.[i]);
    if (!(lon >= bb.west && lon <= bb.east && lat >= bb.south && lat <= bb.north)) continue;
    const hl = hull2d(per[i]);
    if (hl.length < 6) continue;
    let cx = 0, cy = 0;
    for (let k = 0; k < hl.length; k += 2) { cx += hl[k]; cy += hl[k + 1]; }
    cx /= hl.length / 2; cy /= hl.length / 2;
    const z0 = num(zmin?.[i]), z1 = num(zmax?.[i]);
    let h = num(hh?.[i]);
    if (!(h > 0 && h < 700)) h = Math.max(2, z1 - z0) || 3; // 高さ欠損時は形状の高さ
    let d = NaN;
    for (const c of depthCols) { const v = num(c[i]); if (v >= 0 && !(d >= v)) d = v; }
    const s = num(st?.[i]);
    list.push({
      id: String(ids?.[i] ?? `${url}#${i}`),
      hull: new Float32Array(hl), cx, cy,
      z: Number.isFinite(z0) ? z0 : 0, h,
      storeys: s > 0 && s < 200 ? s : 0,
      usage: typeof us?.[i] === 'string' ? (us[i] as string) : '',
      depthL2: d,
    });
  }
  return { list, bytes: buf.byteLength };
}

export async function loadBuildings(g: Grid, city: string, progress: Progress): Promise<BuildingSet> {
  progress('PLATEAUカタログ');
  const sets = pickBuildingSets(await loadCityCatalog(city));
  if (!sets.length) return { buildings: [], rivers: [], datasets: [], tiles: 0, bytes: 0 };

  progress('タイルセットを走査');
  const leaves: string[] = [];
  const used: SlimDataset[] = [];
  await pool(sets, 4, async (d) => {
    const mine: string[] = [];
    await collectLeaves(d.url, g.bbox, mine);
    if (mine.length) { used.push(d); leaves.push(...mine); }
  });

  const rivers = new Set<string>();
  const byId = new Map<string, Building>();
  let done = 0, bytes = 0;
  await pool(leaves, 6, async (u) => {
    try {
      const r = await tileBuildings(u, g, rivers);
      bytes += r.bytes;
      for (const b of r.list) byId.set(b.id, b);
    } catch (e) {
      console.warn('タイルの読み込みに失敗', u, e);
    }
    progress('建物タイル', ++done, leaves.length);
  });
  return { buildings: [...byId.values()], rivers: [...rivers], datasets: used, tiles: leaves.length, bytes };
}
