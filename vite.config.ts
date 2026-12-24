import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';
import solid from 'vite-plugin-solid';

export default defineConfig({
  plugins: [solid(), tailwindcss()],
  root: 'src/client',
  base: '/',
  publicDir: false,
  build: {
    outDir: '../../dist/public',
    emptyOutDir: true,
    cssCodeSplit: false,
    // Ship readable code, so that anyone can review what the package runs.
    minify: false,
    cssMinify: true,
    sourcemap: false,
    chunkSizeWarningLimit: 600,
    rolldownOptions: {
      output: {
        codeSplitting: false,
        entryFileNames: 'assets/bundle.js',
        assetFileNames(assetInfo) {
          const name = assetInfo.names?.[0] ?? assetInfo.name ?? '';
          if (name.endsWith('.css')) return 'assets/bundle.css';
          return 'assets/[name][extname]';
        },
      },
    },
  },
});
