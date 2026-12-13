import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const here = path.dirname(fileURLToPath(import.meta.url));
const staffSrc = path.resolve(here, 'src/staff');

// Smart OPD web app: ONE app for every role on port 5174 (docs/API_CONTRACT.md, "Ports").
// The four-card login is shared; administrators get the admin screens, doctors and staff the
// screens in src/staff (imported as `@staff/...`), patients the screens in src/patient.
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { '@staff': staffSrc },
  },
  server: {
    port: 5174,
    strictPort: true,
  },
  preview: { port: 5174, strictPort: true },
  build: {
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks: {
          react: ['react', 'react-dom', 'react-router-dom'],
          charts: ['recharts'],
        },
      },
    },
  },
  // Utility tests run in node; component tests opt into jsdom with a `@vitest-environment jsdom` docblock.
  test: { environment: 'node', include: ['src/**/*.test.{js,jsx}'] },
});
