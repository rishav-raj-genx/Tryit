import { resolve, sep } from 'node:path';
export function assertClientModules(ids:Iterable<string>,root:string):void{
 const forbidden=['scripts','tests','e2e','supabase'].map(directory=>resolve(root,directory)+sep);
 for(const id of ids){
  const path=id.split('?')[0];
  if(path&&forbidden.some(prefix=>path.startsWith(prefix)))throw new Error('Server or test module reached the browser release graph.');
 }
}
