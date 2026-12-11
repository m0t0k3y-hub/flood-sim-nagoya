// 色の定義（浸水ランクは国の浸水深の区分に合わせる）

export type RGB = [number, number, number];

export const DRY: RGB = [214, 214, 206];
export const RANK: [number, RGB][] = [
  [0.5, [247, 226, 107]],
  [3, [242, 155, 58]],
  [5, [224, 69, 43]],
  [Infinity, [142, 27, 59]],
];
export const rankColor = (d: number): RGB => RANK.find((r) => d < r[0])![1];

/** 水面の色（浸水深 → 青のグラデーション） */
const WATER: [number, RGB][] = [[0, [159, 224, 255]], [1, [30, 155, 224]], [3, [11, 79, 168]], [5, [6, 42, 99]]];
export function waterColor(d: number): RGB {
  if (d >= 5) return WATER[3][1];
  for (let k = 0; k < 3; k++) {
    const [d0, c0] = WATER[k], [d1, c1] = WATER[k + 1];
    if (d <= d1) {
      const t = (d - d0) / (d1 - d0);
      return [c0[0] + (c1[0] - c0[0]) * t, c0[1] + (c1[1] - c0[1]) * t, c0[2] + (c1[2] - c0[2]) * t];
    }
  }
  return WATER[3][1];
}

/** シミュレーション − 公式（±2m で振り切る） */
export function diffColor(e: number): RGB {
  const t = Math.max(-1, Math.min(1, e / 2));
  return t < 0 ? [240 + 200 * t, 240 + 150 * t, 240 + 40 * t] : [240 - 40 * t, 240 - 200 * t, 240 - 200 * t];
}

export const USAGE: Record<string, RGB> = {
  住宅: [233, 228, 216],
  共同住宅: [184, 204, 226],
  店舗等併用住宅: [238, 205, 170],
  店舗等併用共同住宅: [238, 205, 170],
  商業施設: [240, 170, 110],
  業務施設: [140, 170, 215],
  文教厚生施設: [150, 205, 160],
  運輸倉庫施設: [190, 180, 160],
  官公庁施設: [175, 150, 210],
};
export const USAGE_OTHER: RGB = [200, 200, 200];

export const LEGENDS: Record<string, [string, RGB][]> = {
  sim: [['浸水なし', DRY], ['〜0.5m', RANK[0][1]], ['0.5〜3m', RANK[1][1]], ['3〜5m', RANK[2][1]], ['5m〜', RANK[3][1]]],
  official: [['想定なし', DRY], ['〜0.5m', RANK[0][1]], ['0.5〜3m', RANK[1][1]], ['3〜5m', RANK[2][1]], ['5m〜', RANK[3][1]]],
  diff: [['シミュが2m以上浅い', diffColor(-2)], ['ほぼ一致', diffColor(0)], ['シミュが2m以上深い', diffColor(2)]],
  usage: [
    ['住宅', USAGE['住宅']], ['共同住宅', USAGE['共同住宅']], ['店舗併用', USAGE['店舗等併用住宅']],
    ['商業', USAGE['商業施設']], ['業務', USAGE['業務施設']], ['文教厚生', USAGE['文教厚生施設']],
    ['運輸倉庫', USAGE['運輸倉庫施設']], ['官公庁', USAGE['官公庁施設']], ['その他', USAGE_OTHER],
  ],
};
