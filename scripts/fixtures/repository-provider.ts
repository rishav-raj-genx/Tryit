export {};
interface FixtureConfiguration { readonly mode: string }
declare const Deno: { readonly serve: (handler: (request: Request) => Promise<Response>) => void };
const calls: Record<string, number> = {};
const rpcErrors: unknown[] = [];
const modes: Record<string, FixtureConfiguration> = {};
Deno.serve(async (request: Request): Promise<Response> => {
  const path = new URL(request.url).pathname;
  if (path === '/') return Response.json({ready:true});
  if (path === '/__errors') return Response.json(rpcErrors);
  if (path === '/__rpc_error' && request.method === 'POST') { const value: unknown = await request.json(); rpcErrors.push(value); return Response.json({recorded:true}); }
  if (path === '/__counts') return Response.json(calls);
  if (path === '/__mode' && request.method === 'POST') {
    const value: unknown = await request.json();
    if (typeof value !== 'object' || value === null || !('path' in value) || typeof value.path !== 'string' || !('mode' in value) || typeof value.mode !== 'string') return new Response(null, { status: 400 });
    modes[value.path] = { mode: value.mode }; return Response.json({ configured: true });
  }
  if (request.method !== 'GET' || request.headers.has('authorization') || request.headers.has('apikey') || request.headers.get('x-github-api-version') !== '2026-03-10') return new Response(null, { status: 400 });
  calls[path] = (calls[path] ?? 0) + 1;
  const headers = new Headers({ 'content-type': 'application/json', 'x-ratelimit-limit': '60', 'x-ratelimit-remaining': '59', 'x-ratelimit-resource': 'core',
    'x-ratelimit-reset': String(Math.floor(Date.now()/1000)+3600), etag: '"native-fixture"' });
  const mode = modes[path]?.mode ?? 'public';
  if (mode === 'rate') { headers.set('retry-after','120'); return new Response('{"message":"secondary rate limit"}',{status:403,headers}); }
  if (mode === 'private') return new Response('{"private":true,"visibility":"private"}',{headers});
  if(path==='/repos/fixture/image-free-closeout'&&(mode==='rename'||mode==='transfer')){headers.set('location','https://api.github.com/repositories/99802');return new Response(null,{status:301,headers});}
  if (path === '/repos/fixture/slow') await new Promise<void>(resolve=>setTimeout(resolve,500));
  if (request.headers.get('if-none-match') === '"native-fixture"' && !['reuse','rename','transfer'].includes(mode)) return new Response(null,{status:304,headers});
  if (path === '/repos/fixture/old') {headers.set('location','https://api.github.com/repositories/50003');return new Response(null,{status:301,headers});}
  const canonical = path==='/repositories/99802'?(mode==='transfer'?'Moved/Renamed':'fixture/Renamed'):path === '/repositories/50003' ? 'Other/Renamed' : path.slice('/repos/'.length);
  const [owner,name] = canonical.split('/');
  const id = mode==='reuse'?59999:path==='/repos/fixture/browser-journey'?99801:(path==='/repos/fixture/image-free-closeout'||path==='/repositories/99802')?99802: path === '/repos/fixture/slow' ? 50001 : path === '/repositories/50003' ? 50003 : 50002;
  return new Response(JSON.stringify({ id,name,full_name:canonical,owner:{login:owner},html_url:'https://github.com/'+canonical,private:false,visibility:'public',
    description:path==='/repositories/99802'?null:'Synthetic provider',language:null,stargazers_count:path==='/repositories/99802'?0:7,pushed_at:null,fork:true,archived:path==='/repositories/99802' }),{headers});
});
