import { defineConfig } from 'vite';

// 開発中は /api を `npm run dev:api`（wrangler dev, :8787）へ転送する。
// API が起動していなくても、フロント側は PLATEAU のカタログを直接取りに行くので動く。
export default defineConfig({
  server: {
    proxy: { '/api': 'http://localhost:8787' },
  },
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
});
