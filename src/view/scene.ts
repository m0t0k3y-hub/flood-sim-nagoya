// 3D表示：地形（地理院DEM＋空中写真）、水面、PLATEAU建物
// ワールド座標：x=東、z=南、y=上（標高×強調倍率）。原点は範囲の中心。

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { Grid } from '../data/grid';
import type { Building } from '../data/plateau';
import type { RGB } from './colors';

/** sRGB(0-255) → 線形(0-255)。頂点カラーは線形として扱われるため */
const LIN = new Uint8Array(256).map((_, i) => {
  const c = i / 255;
  return Math.round((c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4) * 255);
});

export class FloodView {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(45, 1, 5, 60000);
  readonly controls: OrbitControls;
  private terrain: THREE.Mesh | null = null;
  private water: THREE.Mesh | null = null;
  private waterTex: THREE.DataTexture | null = null;
  readonly waterRGBA: Uint8Array = new Uint8Array(0);
  private bMesh: THREE.Mesh | null = null;
  private bColor: Uint8Array | null = null;
  private bRange: Uint32Array | null = null;
  private marker: THREE.Mesh;
  private grid: Grid | null = null;
  private exag = 2;
  private level = 0;

  constructor(private canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.scene.background = new THREE.Color(0x081012);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.maxPolarAngle = Math.PI * 0.48;
    this.controls.enableDamping = true;
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x445555, 2.2));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(-1, 1.4, -0.6);
    this.scene.add(sun);
    this.marker = new THREE.Mesh(new THREE.ConeGeometry(25, 90, 12), new THREE.MeshBasicMaterial({ color: 0xff6a3d }));
    this.marker.rotation.x = Math.PI;
    this.marker.visible = false;
    this.scene.add(this.marker);
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement!);
    this.resize();
    this.renderer.setAnimationLoop(() => {
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
    });
  }

  private resize() {
    const r = this.canvas.parentElement!.getBoundingClientRect();
    if (!r.width || !r.height) return;
    this.renderer.setSize(r.width, r.height, false);
    this.camera.aspect = r.width / r.height;
    this.camera.updateProjectionMatrix();
  }

  private clear() {
    for (const m of [this.terrain, this.water, this.bMesh]) {
      if (!m) continue;
      this.scene.remove(m);
      m.geometry.dispose();
      const mat = m.material as THREE.MeshBasicMaterial;
      mat.map?.dispose();
      mat.dispose();
    }
    this.terrain = this.water = this.bMesh = null;
    this.marker.visible = false;
  }

  setTerrain(g: Grid, h: Float32Array, photo: HTMLCanvasElement) {
    this.clear();
    this.grid = g;
    const { W, H } = g;
    // メッシュは最大 1024 頂点/辺に間引く
    const step = Math.max(1, Math.ceil(Math.max(W, H) / 1024));
    const SX = Math.floor((W - 1) / step) + 1, SY = Math.floor((H - 1) / step) + 1;
    const geo = new THREE.PlaneGeometry((SX - 1) * step * g.cell, (SY - 1) * step * g.cell, SX - 1, SY - 1);
    geo.rotateX(-Math.PI / 2);
    // 頂点 i がセル i*step の中心に来るように寄せる
    geo.translate(((SX - 1) * step * g.cell - g.widthM + g.cell) / 2, 0, ((SY - 1) * step * g.cell - g.heightM + g.cell) / 2);
    const pos = geo.attributes.position;
    for (let j = 0; j < SY; j++) for (let i = 0; i < SX; i++) pos.setY(j * SX + i, h[j * step * W + i * step]);
    geo.computeVertexNormals();
    const uv = geo.attributes.uv;
    for (let j = 0; j < SY; j++) for (let i = 0; i < SX; i++) uv.setXY(j * SX + i, (i * step + 0.5) / W, 1 - (j * step + 0.5) / H);
    const tex = new THREE.CanvasTexture(photo);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    this.terrain = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ map: tex }));
    this.scene.add(this.terrain);

    (this as { waterRGBA: Uint8Array }).waterRGBA = new Uint8Array(W * H * 4);
    this.waterTex = new THREE.DataTexture(this.waterRGBA, W, H, THREE.RGBAFormat);
    this.waterTex.colorSpace = THREE.SRGBColorSpace;
    this.waterTex.magFilter = THREE.LinearFilter;
    this.waterTex.flipY = false;
    this.water = new THREE.Mesh(
      new THREE.PlaneGeometry(g.widthM, g.heightM).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: this.waterTex, transparent: true, depthWrite: false }),
    );
    // DataTexture の1行目は v=0（南端）。こちらは北から書くので v を反転させる
    const wuv = this.water.geometry.attributes.uv;
    for (let i = 0; i < wuv.count; i++) wuv.setY(i, 1 - wuv.getY(i));
    this.scene.add(this.water);

    const span = Math.max(g.widthM, g.heightM);
    this.camera.position.set(-span * 0.12, span * 0.55, span * 0.75);
    this.controls.target.set(0, 0, 0);
    this.camera.far = span * 10;
    this.camera.updateProjectionMatrix();
    this.applyExag();
  }

  updateWater(level: number) {
    this.level = level;
    if (this.waterTex) this.waterTex.needsUpdate = true;
    this.applyExag();
  }

  setBuildings(list: Building[]) {
    if (this.bMesh) {
      this.scene.remove(this.bMesh);
      this.bMesh.geometry.dispose();
      (this.bMesh.material as THREE.Material).dispose();
      this.bMesh = null;
    }
    const g = this.grid!;
    let nv = 0, ni = 0;
    for (const b of list) { const n = b.hull.length / 2; nv += 2 * n; ni += 3 * (n - 2) + 6 * n; }
    const pos = new Float32Array(nv * 3), idx = new Uint32Array(ni);
    const col = new Uint8Array(nv * 3), range = new Uint32Array(list.length + 1);
    let v = 0, k = 0;
    list.forEach((b, bi) => {
      range[bi] = v;
      const p = b.hull, n = p.length / 2;
      for (let i = 0; i < n; i++) {
        const x = p[i * 2] - g.widthM / 2, z = p[i * 2 + 1] - g.heightM / 2;
        pos.set([x, b.z, z], (v + i) * 3);
        pos.set([x, b.z + b.h, z], (v + n + i) * 3);
      }
      for (let i = 1; i < n - 1; i++) { idx[k++] = v + n; idx[k++] = v + n + i + 1; idx[k++] = v + n + i; }
      for (let i = 0; i < n; i++) {
        const a = v + i, c = v + ((i + 1) % n), d = v + n + i, e = v + n + ((i + 1) % n);
        idx[k++] = a; idx[k++] = d; idx[k++] = c; idx[k++] = c; idx[k++] = d; idx[k++] = e;
      }
      v += 2 * n;
    });
    range[list.length] = v;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3, true));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    this.bMesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, side: THREE.DoubleSide }));
    this.bColor = col;
    this.bRange = range;
    this.scene.add(this.bMesh);
    this.applyExag();
  }

  /** 建物 i の色を設定（最後に commitBuildingColors を呼ぶ） */
  paintBuilding(i: number, c: RGB) {
    const col = this.bColor!, r = this.bRange!;
    const R = LIN[Math.round(c[0])], G = LIN[Math.round(c[1])], B = LIN[Math.round(c[2])];
    for (let v = r[i]; v < r[i + 1]; v++) { col[v * 3] = R; col[v * 3 + 1] = G; col[v * 3 + 2] = B; }
  }
  commitBuildingColors() {
    if (this.bMesh) this.bMesh.geometry.attributes.color.needsUpdate = true;
  }
  showBuildings(on: boolean) {
    if (this.bMesh) this.bMesh.visible = on;
  }

  setExag(e: number) {
    this.exag = e;
    this.applyExag();
  }
  private applyExag() {
    if (this.terrain) this.terrain.scale.y = this.exag;
    if (this.bMesh) this.bMesh.scale.y = this.exag;
    if (this.water) this.water.position.y = this.level * this.exag + 0.3;
  }

  /** 画面座標 → グリッドのセル番号（地形に当たらなければ null） */
  pick(clientX: number, clientY: number): { cell: number; point: THREE.Vector3 } | null {
    if (!this.terrain || !this.grid) return null;
    const r = this.canvas.getBoundingClientRect();
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1), this.camera);
    const hit = ray.intersectObject(this.terrain)[0];
    if (!hit) return null;
    const g = this.grid;
    const gx = Math.min(g.W - 1, Math.max(0, Math.floor((hit.point.x + g.widthM / 2) / g.cell)));
    const gy = Math.min(g.H - 1, Math.max(0, Math.floor((hit.point.z + g.heightM / 2) / g.cell)));
    return { cell: gy * g.W + gx, point: hit.point };
  }

  setMarker(p: THREE.Vector3 | null) {
    this.marker.visible = !!p;
    if (p) this.marker.position.set(p.x, p.y + 45, p.z);
  }
}
