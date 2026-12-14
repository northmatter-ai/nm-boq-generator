import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'web',
  plugins: [react()],
  build: { outDir: '../dist', emptyOutDir: true },
  server: {
    port: 5181,
    proxy: { '/api': `http://127.0.0.1:${process.env.PORT ?? 3791}` },
  },
  test: { root: '.', include: ['tests/**/*.test.ts'] },
} as any);
