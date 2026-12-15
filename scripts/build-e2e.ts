import { execFileSync } from 'node:child_process';

execFileSync('pnpm', ['build'], { stdio: 'inherit', env: { ...process.env, VITE_SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: 'synthetic-public-test-key' } });
