import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';
import { webAppFiles } from './web/plugin';

const clientPkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, './package.json'), 'utf8')) as { version: string };
const canonicalPublicUrl = (() => {
  const raw = process.env.VITE_PUBLIC_CANONICAL_URL?.trim();
  if (!raw) return '';
  try {
    const u = new URL(raw);
    return u.href.endsWith('/') ? u.href : `${u.href}/`;
  } catch {
    return '';
  }
})();

export default defineConfig({
  base: './',
  define: {
    __APP_VERSION__: JSON.stringify(clientPkg.version),
    // Only the build for the fixed web address knows it; pages sent by a painter's own computer do not
    __WEB_APP_URL__: JSON.stringify(canonicalPublicUrl),
  },
  plugins: [
    react(),
    {
      name: 'dev-csp',
      apply: 'serve',
      transformIndexHtml(html) {
        // Vite preview serves the built policy unchanged.
        return html.replace("script-src 'self' 'wasm-unsafe-eval';", "script-src 'self' 'wasm-unsafe-eval' 'unsafe-inline';");
      },
    },
    {
      name: 'canonical-og-meta',
      apply: 'build',
      transformIndexHtml(html) {
        if (!canonicalPublicUrl) return html;
        const shareImg = new URL('share-preview.png', canonicalPublicUrl).href;
        return html
          .replace(/(property="og:url" content=")[^"]*"/, `$1${canonicalPublicUrl}"`)
          .replace(/((?:property="og:image"|name="twitter:image") content=")[^"]*"/g, `$1${shareImg}"`);
      },
    },
    ...(canonicalPublicUrl ? [webAppFiles(clientPkg.version)] : []),
  ],
  worker: {
    // Keep the plugin runtime self-contained for the desktop file origin and Android's embedded page.
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  build: {
    // Tablets without an app store keep an old system WebView; newer calls are filled in by src/utils/enginePolyfills.ts
    target: ['es2020', 'chrome80', 'edge88', 'firefox78', 'safari14'],
    rollupOptions: {
      output: {
        // Libraries change less often than the app: their own files stay cached across releases
        manualChunks(id) {
          // Keep Vite's tiny preload helper out of heavy lazy chunks like vendor-pixi so the entry chunk never pulls Pixi on initial load.
          if (id.includes('vite/preload-helper')) return 'vendor-react';
          if (!id.includes('node_modules')) return undefined;
          if (/[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return 'vendor-react';
          if (/[\\/](pixi\.js|@pixi|earcut)[\\/]/.test(id)) return 'vendor-pixi';
          if (/[\\/](jszip|ag-psd|gifenc|pako|qrcode)[\\/]/.test(id)) return 'vendor-export';
          if (/[\\/](socket\.io-client|socket\.io-parser|engine\.io-client|engine\.io-parser|@msgpack)[\\/]/.test(id)) return 'vendor-socket';
          if (/[\\/]lucide-react[\\/]/.test(id)) return 'vendor-icons';
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true,
      },
      '/socket.io': {
        target: 'http://localhost:3000',
        ws: true,
      },
    },
  },
});
