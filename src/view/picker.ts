// 範囲選択：地図の中心に正方形の枠を出し、地図を動かして場所を決める

import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { bboxAround, type BBox } from '../data/grid';

const ATTR = '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">地理院タイル</a>';

export class AreaPicker {
  readonly map: L.Map;
  private rect: L.Rectangle;
  private loaded: L.Rectangle | null = null;
  sizeKm: number;

  constructor(el: HTMLElement, center: [number, number], sizeKm: number, private onChange: (b: BBox) => void) {
    this.sizeKm = sizeKm;
    this.map = L.map(el, { zoomControl: true, attributionControl: true }).setView([center[1], center[0]], 13);
    const pale = L.tileLayer('https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png', { attribution: ATTR, maxZoom: 18 });
    const photo = L.tileLayer('https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg', { attribution: ATTR, maxZoom: 18 });
    pale.addTo(this.map);
    L.control.layers({ 淡色地図: pale, 空中写真: photo }, {}, { position: 'topright' }).addTo(this.map);
    this.rect = L.rectangle(this.toBounds(this.bbox()), { color: '#ff6a3d', weight: 2, fillOpacity: 0.08, interactive: false }).addTo(this.map);
    this.map.on('move', () => this.update());
  }

  bbox(): BBox {
    const c = this.map.getCenter();
    return bboxAround(c.lng, c.lat, this.sizeKm);
  }

  setSize(km: number) {
    this.sizeKm = km;
    this.update();
  }

  /** 読み込み済みの範囲を点線で残す */
  markLoaded(b: BBox) {
    this.loaded?.remove();
    this.loaded = L.rectangle(this.toBounds(b), { color: '#1e9be0', weight: 1.5, dashArray: '6 6', fill: false, interactive: false }).addTo(this.map);
  }

  invalidate() {
    this.map.invalidateSize();
  }

  private update() {
    const b = this.bbox();
    this.rect.setBounds(this.toBounds(b));
    this.onChange(b);
  }

  private toBounds(b: BBox): L.LatLngBoundsExpression {
    return [[b.south, b.west], [b.north, b.east]];
  }
}
