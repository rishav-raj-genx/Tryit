import { expect,it } from 'vitest';
import { assertClientModules } from '../../scripts/release-boundary';
it('permits browser sources and dependencies while rejecting fixture/server imports',()=>{
 expect(()=> { assertClientModules(['/repo/src/main.tsx','/repo/node_modules/react/index.js','\0vite/preload-helper'],'/repo'); }).not.toThrow();
 for(const path of ['/repo/scripts/project-db-checks.ts','/repo/scripts/project-closeout-checks.ts?raw','/repo/e2e/projects-fixture.ts','/repo/tests/unit/projects.test.ts','/repo/supabase/functions/process-image/index.ts'])expect(()=> { assertClientModules([path],'/repo'); }).toThrow('Server or test module');
});
