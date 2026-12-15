import { readFileSync, writeFileSync } from 'node:fs';
import { defineConfig, loadEnv } from 'vite';
import { buildHeaders } from './scripts/pages-headers.ts';
import react from '@vitejs/plugin-react';
import {assertClientModules} from './scripts/release-boundary.ts';

export default defineConfig(({ mode }) => ({
  plugins: [react(), {name:'release-boundary',generateBundle(){assertClientModules(this.getModuleIds(),process.cwd());}}, { name: 'pages-headers', closeBundle() {
    const env = loadEnv(mode, process.cwd(), 'VITE_');
    writeFileSync('dist/_headers', buildHeaders(readFileSync('public/_headers', 'utf8'), env['VITE_SUPABASE_URL'] ?? ''));
  } }],
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  preview: { host: '127.0.0.1', port: 4173, strictPort: true },
}));
