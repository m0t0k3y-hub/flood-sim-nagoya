// PLATEAU の 3D Tiles（b3dm）を読む。
// 形状は glb（Draco圧縮）、属性はバッチテーブル（JSON＋バイナリ）に入っている。

import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import type { BufferGeometry } from 'three';

// decodeDracoFile は公開メソッドだが @types/three に載っていない
interface DecodeApi {
  decodeDracoFile(buf: ArrayBuffer, cb: (g: BufferGeometry) => void, ids: Record<string, number>, types: Record<string, string>, cs: undefined, onError: (e: unknown) => void): void;
}

let draco: DRACOLoader | null = null;
function getDraco(): DRACOLoader {
  if (!draco) {
    draco = new DRACOLoader();
    draco.setDecoderPath(`${import.meta.env.BASE_URL}draco/`);
    draco.setDecoderConfig({ type: 'wasm' });
    draco.setWorkerLimit(Math.min(4, navigator.hardwareConcurrency || 2));
  }
  return draco;
}

type BinRef = { byteOffset: number; componentType: string; type: string };
const CT: Record<string, Float64ArrayConstructor | Float32ArrayConstructor | Int8ArrayConstructor | Uint8ArrayConstructor | Int16ArrayConstructor | Uint16ArrayConstructor | Int32ArrayConstructor | Uint32ArrayConstructor> = {
  DOUBLE: Float64Array, FLOAT: Float32Array, BYTE: Int8Array, UNSIGNED_BYTE: Uint8Array,
  SHORT: Int16Array, UNSIGNED_SHORT: Uint16Array, INT: Int32Array, UNSIGNED_INT: Uint32Array,
};

export interface B3dm {
  n: number;
  /** バッチテーブルの列を配列で取り出す（無い列は null） */
  column(key: string): ArrayLike<unknown> | null;
  keys: string[];
  /** 頂点の ECEF 座標（倍精度）と、各頂点のバッチID */
  ecef: Float64Array;
  batchId: Uint32Array;
}

export async function parseB3dm(buf: ArrayBuffer): Promise<B3dm> {
  const dv = new DataView(buf);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== 'b3dm') throw new Error('b3dm ではありません');
  const ftJ = dv.getUint32(12, true), ftB = dv.getUint32(16, true), btJ = dv.getUint32(20, true), btB = dv.getUint32(24, true);
  const td = new TextDecoder();
  let o = 28;
  const ft = JSON.parse(td.decode(new Uint8Array(buf, o, ftJ)));
  o += ftJ + ftB;
  const n: number = ft.BATCH_LENGTH ?? 0;
  const bt: Record<string, unknown> = btJ ? JSON.parse(td.decode(new Uint8Array(buf, o, btJ))) : {};
  const btBin = buf.slice(o + btJ, o + btJ + btB);
  o += btJ + btB;

  const column = (key: string): ArrayLike<unknown> | null => {
    const v = bt[key];
    if (v == null) return null;
    if (Array.isArray(v)) return v;
    const r = v as BinRef;
    if (typeof r.byteOffset === 'number' && r.type === 'SCALAR' && CT[r.componentType]) {
      const T = CT[r.componentType];
      // byteOffset が型の境界に揃っていないことがあるのでコピーしてから読む
      const bytes = btBin.slice(r.byteOffset, r.byteOffset + n * T.BYTES_PER_ELEMENT);
      return new T(bytes);
    }
    return null;
  };

  const { ecef, batchId } = await readGlb(buf.slice(o), ft.RTC_CENTER as number[] | undefined);
  return { n, column, keys: Object.keys(bt), ecef, batchId };
}

async function readGlb(glb: ArrayBuffer, ftRtc?: number[]) {
  const dv = new DataView(glb);
  const jsonLen = dv.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(glb, 20, jsonLen)));
  const binStart = 20 + jsonLen + 8;
  const bin = glb.slice(binStart, binStart + dv.getUint32(20 + jsonLen, true));
  const rtc: number[] = json.extensions?.CESIUM_RTC?.center ?? ftRtc ?? [0, 0, 0];

  const parts: { pos: Float32Array; bid: Float32Array | Uint16Array | Uint32Array; t: number[] }[] = [];
  for (const node of json.nodes ?? []) {
    if (node.mesh == null) continue;
    const t: number[] = node.translation ?? (node.matrix ? [node.matrix[12], node.matrix[13], node.matrix[14]] : [0, 0, 0]);
    for (const pr of json.meshes[node.mesh].primitives) {
      const ext = pr.extensions?.KHR_draco_mesh_compression;
      if (ext) {
        const bv = json.bufferViews[ext.bufferView];
        const slice = bin.slice(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength);
        const ids: Record<string, number> = { position: ext.attributes.POSITION };
        const types: Record<string, string> = { position: 'Float32Array' };
        if (ext.attributes._BATCHID != null) { ids._batchid = ext.attributes._BATCHID; types._batchid = 'Float32Array'; }
        const geo = await new Promise<BufferGeometry>((res, rej) =>
          (getDraco() as unknown as DecodeApi).decodeDracoFile(slice, res, ids, types, undefined, rej),
        );
        const p = geo.getAttribute('position').array as Float32Array;
        const b = (geo.getAttribute('_batchid')?.array as Float32Array) ?? new Float32Array(p.length / 3);
        parts.push({ pos: p, bid: b, t });
        geo.dispose();
      } else {
        const acc = (i: number) => {
          const a = json.accessors[i], bv = json.bufferViews[a.bufferView];
          const off = (bv.byteOffset ?? 0) + (a.byteOffset ?? 0);
          const comps = a.type === 'VEC3' ? 3 : 1;
          const T = a.componentType === 5126 ? Float32Array : a.componentType === 5125 ? Uint32Array : Uint16Array;
          return new T(bin.slice(off, off + a.count * comps * T.BYTES_PER_ELEMENT));
        };
        const pos = acc(pr.attributes.POSITION) as Float32Array;
        const bid = pr.attributes._BATCHID != null ? acc(pr.attributes._BATCHID) : new Float32Array(pos.length / 3);
        parts.push({ pos, bid: bid as Float32Array, t });
      }
    }
  }

  const nv = parts.reduce((s, p) => s + p.pos.length / 3, 0);
  const ecef = new Float64Array(nv * 3);
  const batchId = new Uint32Array(nv);
  let k = 0;
  for (const { pos, bid, t } of parts) {
    for (let i = 0; i < pos.length / 3; i++, k++) {
      // glTF は Y-up。3D Tiles では Z-up（ECEF）に回して RTC を足す
      const x = pos[i * 3] + t[0], y = pos[i * 3 + 1] + t[1], z = pos[i * 3 + 2] + t[2];
      ecef[k * 3] = x + rtc[0];
      ecef[k * 3 + 1] = -z + rtc[1];
      ecef[k * 3 + 2] = y + rtc[2];
      batchId[k] = Math.round(bid[i]);
    }
  }
  return { ecef, batchId };
}

/** ECEF → 経緯度（度）。GRS80 */
export function ecefToLonLat(x: number, y: number, z: number): [number, number] {
  const a = 6378137.0, f = 1 / 298.257222101, e2 = f * (2 - f), b = a * (1 - f), ep2 = (a * a - b * b) / (b * b);
  const p = Math.hypot(x, y), th = Math.atan2(z * a, p * b);
  const lat = Math.atan2(z + ep2 * b * Math.sin(th) ** 3, p - e2 * a * Math.cos(th) ** 3);
  return [(Math.atan2(y, x) * 180) / Math.PI, (lat * 180) / Math.PI];
}
