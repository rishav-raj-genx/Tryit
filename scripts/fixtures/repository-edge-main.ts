export {};
interface RepositoryWorker { readonly fetch: (request: Request) => Promise<Response> }
declare const Deno: { readonly serve: (handler: (request: Request) => Promise<Response>) => void; readonly env: { readonly toObject: () => Readonly<Record<string,string>> } };
declare const EdgeRuntime: { readonly userWorkers: { readonly create: (options: Readonly<Record<string,unknown>>) => Promise<RepositoryWorker> } };
Deno.serve(async(request:Request):Promise<Response>=>{
 const path=new URL(request.url).pathname;
 if(path!=='/fixture'&&path!=='/repository-metadata')return new Response(null,{status:404});
 try{
  const worker=await EdgeRuntime.userWorkers.create({servicePath:path==='/fixture'?'/work/fixtures/function':'/work/functions/repository-metadata',memoryLimitMb:128,workerTimeoutMs:20_000,
   forceCreate:true,noModuleCache:false,envVars:Object.entries(Deno.env.toObject()),cpuTimeSoftLimitMs:1000,cpuTimeHardLimitMs:2000});
  return await worker.fetch(request);
 }catch{return Response.json({error:'native_repository_worker_failed'},{status:503});}
});
