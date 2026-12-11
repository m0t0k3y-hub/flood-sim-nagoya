// Worker とフロントで共有する、PLATEAU データカタログの軽量版の型。

export const PLATEAU_CATALOG_URL = 'https://api.plateauview.mlit.go.jp/datacatalog/plateau-datasets';

/** カタログ1件（建築物 bldg と洪水浸水想定区域 fld のみ残す） */
export interface SlimDataset {
  id: string;
  name: string;
  type: 'bldg' | 'fld';
  pref: string;
  city: string;
  cityCode: string;
  ward: string | null;
  wardCode: string | null;
  lod: string | null;
  texture: boolean;
  year: number;
  url: string;
}

export interface CityEntry {
  code: string;
  name: string;
  pref: string;
  year: number;
}

/** PLATEAU のカタログ原本の1件（使う項目だけ） */
interface RawDataset {
  id: string;
  name: string;
  pref: string;
  city: string;
  city_code: string;
  ward: string | null;
  ward_code: string | null;
  type_en: string;
  url: string;
  lod: string | number | null;
  texture: boolean | null;
  year: number;
  format: string;
}

export function slimCatalog(raw: unknown): SlimDataset[] {
  const list = (raw as { datasets?: RawDataset[] }).datasets ?? [];
  const out: SlimDataset[] = [];
  for (const d of list) {
    if ((d.type_en !== 'bldg' && d.type_en !== 'fld') || d.format !== '3D Tiles') continue;
    out.push({
      id: d.id,
      name: d.name,
      type: d.type_en,
      pref: d.pref,
      city: d.city,
      cityCode: d.city_code,
      ward: d.ward,
      wardCode: d.ward_code,
      lod: d.lod == null ? null : String(d.lod),
      texture: !!d.texture,
      year: d.year,
      url: d.url,
    });
  }
  return out;
}

export function citiesOf(slim: SlimDataset[]): CityEntry[] {
  const m = new Map<string, CityEntry>();
  for (const d of slim) {
    if (d.type !== 'bldg') continue;
    const cur = m.get(d.cityCode);
    if (!cur || d.year > cur.year) m.set(d.cityCode, { code: d.cityCode, name: d.city, pref: d.pref, year: d.year });
  }
  return [...m.values()].sort((a, b) => a.code.localeCompare(b.code));
}
