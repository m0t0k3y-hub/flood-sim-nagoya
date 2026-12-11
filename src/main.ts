import './style.css';
import { makeGrid, type BBox, type Grid } from './data/grid';
import { loadDem, loadPhoto, type Dem } from './data/gsi';
import { loadBuildings, loadCities, type BuildingSet } from './data/plateau';
import { Bathtub } from './sim/bathtub';
import { AreaPicker } from './view/picker';
import { FloodView } from './view/scene';
import { DRY, LEGENDS, USAGE, USAGE_OTHER, diffColor, rankColor, waterColor, type RGB } from './view/colors';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const DEFAULT_CENTER: [number, number] = [136.875, 35.1825]; // 庄内川・名駅〜名古屋城

// ---- 状態 ----
let grid: Grid | null = null;
let dem: Dem | null = null;
let bset: BuildingSet | null = null;
let tub: Bathtub | null = null;
let seed: number | null = null;
let mode: 'seed' | 'all' = 'seed';
let bMode: keyof typeof LEGENDS = 'sim';
let bDepth = new Float32Array(0);
let bCell = new Int32Array(0);

// ---- 画面の切り替え ----
const view = new FloodView($<HTMLCanvasElement>('cv'));
function showTab(which: 'map' | '3d') {
  $('map').hidden = which !== 'map';
  $('view').hidden = which !== '3d';
  $('tabMap').setAttribute('aria-selected', String(which === 'map'));
  $('tab3d').setAttribute('aria-selected', String(which === '3d'));
  if (which === 'map') picker.invalidate();
}
$('tabMap').onclick = () => showTab('map');
$('tab3d').onclick = () => showTab('3d');

// ---- 範囲選択 ----
const describe = (b: BBox) => {
  const km = (b.east - b.west) * 111.32 * Math.cos(((b.north + b.south) / 2) * Math.PI / 180);
  return `中心 ${((b.north + b.south) / 2).toFixed(4)}, ${((b.east + b.west) / 2).toFixed(4)} ／ 約${km.toFixed(1)}km四方`;
};
const picker = new AreaPicker($('map'), DEFAULT_CENTER, 2.5, (b) => { $('areaInfo').textContent = describe(b); });
$('areaInfo').textContent = describe(picker.bbox());
$<HTMLInputElement>('size').oninput = (e) => {
  const v = +(e.target as HTMLInputElement).value;
  $('sizeO').textContent = `${v.toFixed(1)} km`;
  picker.setSize(v);
};

loadCities().then((cities) => {
  const sel = $<HTMLSelectElement>('city');
  sel.innerHTML = '';
  for (const c of cities) {
    const o = document.createElement('option');
    o.value = c.code;
    o.textContent = `${c.pref} ${c.name}（${c.year}）`;
    sel.append(o);
  }
  sel.value = cities.some((c) => c.code === '23100') ? '23100' : (cities[0]?.code ?? '');
}).catch((e) => console.warn('市区町村一覧の取得に失敗', e));

// ---- 読み込み ----
function busy(msg: string | null, done = 0, total = 0, sub = '') {
  $('busy').hidden = msg == null;
  if (msg == null) return;
  $('busyMsg').textContent = msg;
  $('busyBar').style.width = total ? `${(done / total) * 100}%` : '15%';
  $('busySub').textContent = sub || (total ? `${done} / ${total}` : '');
}

$('load').onclick = async () => {
  const btn = $<HTMLButtonElement>('load');
  btn.disabled = true;
  const t0 = performance.now();
  try {
    const g = makeGrid(picker.bbox());
    const prog = (m: string, d?: number, t?: number) => busy(m, d, t);
    busy('標高タイル');
    const [d, photo] = await Promise.all([loadDem(g, prog), loadPhoto(g, () => {})]);
    grid = g; dem = d; tub = new Bathtub(d.h, g.W, g.H); seed = null;
    view.setTerrain(g, d.h, photo);
    view.setMarker(null);
    $('pick').textContent = '起点：未設定（3D画面をクリック）';
    showTab('3d');
    $<HTMLButtonElement>('tab3d').disabled = false;
    $('areaTitle').textContent = `${$<HTMLSelectElement>('city').selectedOptions[0]?.textContent?.replace(/（.*/, '') ?? ''} 周辺`;

    bset = await loadBuildings(g, $<HTMLSelectElement>('city').value, prog);
    view.setBuildings(bset.buildings);
    bDepth = new Float32Array(bset.buildings.length);
    bCell = new Int32Array(bset.buildings.map((b) => {
      const x = Math.min(g.W - 1, Math.max(0, Math.floor(b.cx / g.cell)));
      const y = Math.min(g.H - 1, Math.max(0, Math.floor(b.cy / g.cell)));
      return y * g.W + x;
    }));
    picker.markLoaded(g.bbox);
    showDataInfo(performance.now() - t0);
    $('riverNote').textContent = bset.rivers.length
      ? `公式L2＝建物属性の想定最大規模の浸水深（${bset.rivers.join('、')}のうち最大値）。`
      : 'この範囲の建物には想定浸水深の属性がありません。';
    // 水位スライダーの範囲を地形に合わせる
    const lv = $<HTMLInputElement>('lv');
    lv.min = String(Math.floor(d.min));
    lv.max = String(Math.ceil(Math.min(d.max, d.min + 30)));
    if (+lv.value < +lv.min || +lv.value > +lv.max) lv.value = String(Math.round(d.min + 4));
    runFlood();
  } catch (e) {
    console.error(e);
    alertBox(`読み込みに失敗しました：${(e as Error).message}`);
  } finally {
    busy(null);
    btn.disabled = false;
  }
};

function alertBox(msg: string) {
  busy(msg, 0, 0, 'もう一度お試しください');
  setTimeout(() => busy(null), 3500);
}

function showDataInfo(ms: number) {
  if (!grid || !dem) return;
  const n = grid.W * grid.H;
  const cnt = [0, 0, 0, 0, 0];
  for (const s of dem.src) cnt[s]++;
  const pct = (k: number) => `${Math.round((cnt[k] / n) * 100)}%`;
  const rows: [string, string][] = [
    ['範囲', `${(grid.widthM / 1000).toFixed(1)}×${(grid.heightM / 1000).toFixed(1)} km（${grid.W}×${grid.H}セル）`],
    ['セル幅', `${grid.cell.toFixed(2)} m`],
    ['標高の出典', `5mA ${pct(1)}／5mB ${pct(2)}／5mC ${pct(3)}／10m ${pct(4)}`],
    ['標高の範囲', `${dem.min.toFixed(1)} 〜 ${dem.max.toFixed(1)} m`],
    ['建物', `${(bset?.buildings.length ?? 0).toLocaleString()} 棟`],
    ['建物データセット', bset?.datasets.map((d) => d.ward ?? d.city).join('、') || 'なし'],
    ['建物タイル', `${bset?.tiles ?? 0} 枚・${((bset?.bytes ?? 0) / 1048576).toFixed(0)} MB`],
    ['読み込み時間', `${(ms / 1000).toFixed(1)} 秒`],
  ];
  const ul = $('dataInfo');
  ul.replaceChildren(...rows.map(([k, v]) => {
    const li = document.createElement('li');
    const a = document.createElement('span'), b = document.createElement('span');
    a.textContent = k; b.textContent = v;
    li.append(a, b);
    return li;
  }));
}

// ---- 方式A ----
function runFlood() {
  if (!tub || !grid || !dem) return;
  const L = +$<HTMLInputElement>('lv').value;
  const r = tub.run(L, mode === 'all' ? null : seed);
  const { W, H } = grid, rgba = view.waterRGBA, h = dem.h;
  for (let i = 0; i < W * H; i++) {
    const o = i * 4;
    if (r.wet[i]) {
      const c = waterColor(L - h[i]);
      rgba[o] = c[0]; rgba[o + 1] = c[1]; rgba[o + 2] = c[2]; rgba[o + 3] = 200;
    } else rgba[o + 3] = 0;
  }
  view.updateWater(L);
  $('sArea').textContent = r.cells ? `${((r.cells * grid.cell ** 2) / 1e6).toFixed(2)} km²` : '0';
  $('sMax').textContent = r.cells ? `${r.maxDepth.toFixed(2)} m` : '–';
  $('sMean').textContent = r.cells ? `${r.meanDepth.toFixed(2)} m` : '–';
  $('sMs').textContent = `${Math.round(r.ms)} ms`;
  colorBuildings(L, r.wet);
}

function colorBuildings(L: number, wet: Uint8Array) {
  if (!bset) return;
  const list = bset.buildings;
  let nWet = 0, nTop = 0, se = 0, sd = 0, nc = 0;
  for (let i = 0; i < list.length; i++) {
    const b = list[i];
    const dep = wet[bCell[i]] ? Math.max(0, L - b.z) : 0;
    bDepth[i] = dep;
    if (dep > 0) {
      nWet++;
      const floors = b.storeys || Math.max(1, Math.round(b.h / 3));
      if (dep >= floors * 3) nTop++;
    }
    const hasOff = Number.isFinite(b.depthL2);
    if (hasOff) { const e = dep - b.depthL2; se += e * e; sd += e; nc++; }
    let c: RGB;
    if (bMode === 'sim') c = dep > 0 ? rankColor(dep) : DRY;
    else if (bMode === 'official') c = hasOff ? rankColor(b.depthL2) : DRY;
    else if (bMode === 'diff') c = hasOff ? diffColor(dep - b.depthL2) : DRY;
    else c = USAGE[b.usage] ?? USAGE_OTHER;
    view.paintBuilding(i, c);
  }
  view.commitBuildingColors();
  $('bN').textContent = `${nWet.toLocaleString()} 棟`;
  $('bTop').textContent = `${nTop.toLocaleString()} 棟`;
  $('bRmse').textContent = nc ? `${Math.sqrt(se / nc).toFixed(2)} m` : '–';
  $('bBias').textContent = nc ? `${sd / nc >= 0 ? '+' : ''}${(sd / nc).toFixed(2)} m` : '–';
}

function drawLegend() {
  $('bleg').replaceChildren(...LEGENDS[bMode].map(([t, c]) => {
    const s = document.createElement('span'), i = document.createElement('i');
    i.style.background = `rgb(${c.join(',')})`;
    s.append(i, t);
    return s;
  }));
}
drawLegend();

// ---- 操作 ----
const setPressed = (groupId: string, val: string) => {
  for (const b of $(groupId).querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.m === val));
};
$<HTMLInputElement>('lv').oninput = (e) => {
  $('lvO').textContent = `${(+(e.target as HTMLInputElement).value).toFixed(1)} m`;
  runFlood();
};
$<HTMLInputElement>('ex').oninput = (e) => {
  const v = +(e.target as HTMLInputElement).value;
  $('exO').textContent = `×${v}`;
  view.setExag(v);
};
$('mode').onclick = (e) => {
  const b = (e.target as HTMLElement).closest('button');
  if (!b) return;
  mode = b.dataset.m as typeof mode;
  setPressed('mode', mode);
  runFlood();
};
$('bmode').onclick = (e) => {
  const b = (e.target as HTMLElement).closest('button');
  if (!b) return;
  bMode = b.dataset.m as typeof bMode;
  setPressed('bmode', bMode);
  drawLegend();
  if (tub) runFlood();
};
$<HTMLInputElement>('showB').onchange = (e) => view.showBuildings((e.target as HTMLInputElement).checked);
$('fit').onclick = () => {
  if (!bset) return;
  const surf = bset.buildings.filter((b) => Number.isFinite(b.depthL2)).map((b) => b.z + b.depthL2).sort((a, b) => a - b);
  if (!surf.length) return;
  const med = surf[surf.length >> 1];
  mode = 'all';
  setPressed('mode', 'all');
  const lv = $<HTMLInputElement>('lv');
  lv.value = med.toFixed(1);
  $('lvO').textContent = `${med.toFixed(1)} m`;
  runFlood();
};

// クリック（ドラッグではない）で起点を置く
let down: [number, number] | null = null;
const cv = $('cv');
cv.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
cv.addEventListener('pointerup', (e) => {
  if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5 || !grid || !dem) return;
  const hit = view.pick(e.clientX, e.clientY);
  if (!hit) return;
  seed = hit.cell;
  view.setMarker(hit.point);
  $('pick').textContent = `起点：標高 ${dem.h[seed].toFixed(2)} m`;
  mode = 'seed';
  setPressed('mode', 'seed');
  runFlood();
});
