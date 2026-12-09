import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig, loadEnv} from 'vite';

export default defineConfig(({mode}) => {
  const _env = loadEnv(mode, '.', '');
  const buildId = Date.now().toString(36);
  return {
    plugins: [react(), tailwindcss()],
    define: {
      __APP_BUILD_ID__: JSON.stringify(buildId),
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    build: {
      sourcemap: false,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (!id.includes('node_modules')) return;
            if (/[\\/]node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler)[\\/]/.test(id)) {
              return 'react-vendor';
            }
            if (/[\\/]node_modules[\\/](firebase|@firebase)[\\/]/.test(id)) {
              return 'firebase-vendor';
            }
            if (/[\\/]node_modules[\\/](motion|framer-motion)[\\/]/.test(id)) {
              return 'motion-vendor';
            }
            if (/[\\/]node_modules[\\/](@google[\\/]model-viewer|three)[\\/]/.test(id)) {
              return '3d-vendor';
            }
            if (/[\\/]node_modules[\\/](recharts|victory-vendor)[\\/]/.test(id)) {
              return 'charts-vendor';
            }
            if (
              /[\\/]node_modules[\\/](react-markdown|remark-|rehype-|unified|micromark|mdast|hast|unist|katex|vfile|bail|trough|is-plain-obj|devlop|property-information|space-separated-tokens|comma-separated-tokens|html-url-attributes|decode-named-character-reference|character-entities|escape-string-regexp)[\\/]/.test(
                id
              )
            ) {
              return 'markdown-vendor';
            }
          },
        },
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
    },
  };
});
