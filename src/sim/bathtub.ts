// 方式A：バスタブモデル（水位一定）
// seed を与えると、そこから4近傍でつながる「水位より低いセル」だけを浸水とする。

export interface FloodResult {
  /** 1 = 浸水 */
  wet: Uint8Array;
  level: number;
  cells: number;
  maxDepth: number;
  meanDepth: number;
  ms: number;
}

export class Bathtub {
  readonly wet: Uint8Array;
  private queue: Int32Array;

  constructor(private h: Float32Array, private W: number, private H: number) {
    this.wet = new Uint8Array(W * H);
    this.queue = new Int32Array(W * H);
  }

  run(level: number, seed: number | null): FloodResult {
    const t = performance.now();
    const { h, W, H, wet, queue } = this;
    wet.fill(0);
    if (seed == null) {
      for (let i = 0; i < h.length; i++) if (h[i] < level) wet[i] = 1;
    } else if (h[seed] < level) {
      let qh = 0, qt = 0;
      queue[qt++] = seed;
      wet[seed] = 1;
      while (qh < qt) {
        const i = queue[qh++], x = i % W;
        const push = (j: number) => { if (!wet[j] && h[j] < level) { wet[j] = 1; queue[qt++] = j; } };
        if (x > 0) push(i - 1);
        if (x < W - 1) push(i + 1);
        if (i >= W) push(i - W);
        if (i < (H - 1) * W) push(i + W);
      }
    }
    let cells = 0, sum = 0, max = 0;
    for (let i = 0; i < h.length; i++) if (wet[i]) { const d = level - h[i]; cells++; sum += d; if (d > max) max = d; }
    return { wet, level, cells, maxDepth: max, meanDepth: cells ? sum / cells : 0, ms: performance.now() - t };
  }
}
