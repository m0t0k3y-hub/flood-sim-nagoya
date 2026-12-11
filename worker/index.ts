// Cloudflare Worker：/api/* だけを処理し、それ以外は静的アセットを返す。
//
// PLATEAU のカタログ原本は約10MBあるので、ブラウザで毎回取ると重い。
// ここで bldg / fld だけに絞り、市区町村で切り出して返す（1日キャッシュ）。

import { PLATEAU_CATALOG_URL, citiesOf, slimCatalog, type SlimDataset } from '../src/data/catalog-types';

interface Env {
  ASSETS: Fetcher;
}

const TTL = 60 * 60 * 24; // 1日
let memo: { at: number; data: SlimDataset[] } | null = null; // 同じisolate内の再利用

async function loadSlim(ctx: ExecutionContext): Promise<SlimDataset[]> {
  if (memo && Date.now() - memo.at < TTL * 1000) return memo.data;

  const cache = caches.default;
  const key = new Request('https://cache.internal/plateau-slim-v1');
  const hit = await cache.match(key);
  if (hit) {
    const data = (await hit.json()) as SlimDataset[];
    memo = { at: Date.now(), data };
    return data;
  }

  const res = await fetch(PLATEAU_CATALOG_URL, { cf: { cacheTtl: TTL, cacheEverything: true } });
  if (!res.ok) throw new Error(`PLATEAU catalog HTTP ${res.status}`);
  const data = slimCatalog(await res.json());
  memo = { at: Date.now(), data };
  ctx.waitUntil(
    cache.put(key, new Response(JSON.stringify(data), {
      headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${TTL}` },
    })),
  );
  return data;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'public, max-age=3600',
      'access-control-allow-origin': '*',
    },
  });
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);

    try {
      if (url.pathname === '/api/cities') {
        return json(citiesOf(await loadSlim(ctx)));
      }
      if (url.pathname === '/api/catalog') {
        const city = url.searchParams.get('city') ?? '';
        if (!/^\d{5}$/.test(city)) return json({ error: 'city は5桁の市区町村コードで指定してください' }, 400);
        return json((await loadSlim(ctx)).filter((d) => d.cityCode === city));
      }
      return json({ error: 'not found' }, 404);
    } catch (e) {
      return json({ error: String(e) }, 502);
    }
  },
} satisfies ExportedHandler<Env>;
