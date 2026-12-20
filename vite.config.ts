import { readFileSync, writeFileSync } from 'node:fs';
import { defineConfig, loadEnv } from 'vite';
import { buildHeaders } from './scripts/pages-headers.ts';
import react from '@vitejs/plugin-react';
import {assertClientModules} from './scripts/release-boundary.ts';
import {assertBuildEnvironment} from './scripts/build-environment.ts';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  assertBuildEnvironment(mode, {url: env['VITE_SUPABASE_URL'] ?? '', key: env['VITE_SUPABASE_PUBLISHABLE_KEY'] ?? ''});
  return ({
  plugins: [react(), {name:'release-boundary',generateBundle(){assertClientModules(this.getModuleIds(),process.cwd());}}, { name: 'pages-headers', closeBundle() {
    writeFileSync('dist/_headers', buildHeaders(readFileSync('public/_headers', 'utf8'), env['VITE_SUPABASE_URL'] ?? ''));
    if (mode === 'e2e') writeFileSync('dist/tryit-fixture-build.txt', 'Synthetic local browser fixture; rebuild before release checks.\n');
  } }],
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  preview: { host: '127.0.0.1', port: 4173, strictPort: true },
});
});
