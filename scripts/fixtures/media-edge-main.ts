interface UserWorker { readonly fetch: (request: Request) => Promise<Response> }
declare const Deno: { readonly serve: (handler: (request: Request) => Promise<Response>) => void; readonly env: { readonly toObject: () => Readonly<Record<string, string>> } };
declare const EdgeRuntime: { readonly getRuntimeMetrics: () => Promise<unknown>; readonly userWorkers: { readonly create: (input: Readonly<Record<string, unknown>>) => Promise<UserWorker> } };
Deno.serve(async (request: Request): Promise<Response> => {
 if (new URL(request.url).pathname === '/__media_metrics') return Response.json(await EdgeRuntime.getRuntimeMetrics());
 const name = new URL(request.url).pathname.split('/')[1];
 if (!name || !['process-image', 'media-access', 'cleanup-images','repository-metadata','safety-report'].includes(name)) return new Response(null, { status: 404 });
 try {
  const worker = await EdgeRuntime.userWorkers.create({ servicePath: name==='repository-metadata'?'/work/repository-fixture':`/work/functions/${name}`, memoryLimitMb: 256, workerTimeoutMs: 150_000,
   noModuleCache: false, forceCreate: request.headers.get('x-fixture-cold') === 'true', envVars: Object.entries(Deno.env.toObject()),
   cpuTimeSoftLimitMs: 1800, cpuTimeHardLimitMs: 2000, staticPatterns: ['/work/functions/**/*.wasm'], context: { useReadSyncFileAPI: true } });
  return await worker.fetch(request);
 } catch { return Response.json({ error: 'local_worker_resource_or_runtime_failure' }, { status: 503 }); }
});
