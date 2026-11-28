import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

export default defineConfig(() => {
  const repository = process.env.GITHUB_REPOSITORY?.split('/')[1];
  const base = process.env.VITE_BASE_PATH
    || (process.env.GITHUB_ACTIONS && repository ? `/${repository}/` : '/');
  return {
    base,
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version),
    },
    build: {
      target: ['es2020', 'safari15'],
      cssCodeSplit: true,
      sourcemap: false,
      chunkSizeWarningLimit: 1200,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('/node_modules/three/')) return 'three';
            return undefined;
          },
        },
      },
    },
  };
});
