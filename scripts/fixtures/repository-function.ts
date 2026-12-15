import { createRepositoryBackend, createRepositoryHandler } from '../../supabase/functions/_shared/repository-handler.ts';
declare const Deno: { readonly env: { readonly get: (key: string) => string | undefined }; readonly serve: (handler: (request: Request) => Promise<Response>) => void };
const required=(key:string):string=>{const value=Deno.env.get(key);if(!value)throw new Error('Missing fixture configuration.');return value;};
const config={restUrl:required('REPOSITORY_REST_URL'),serviceKey:required('SUPABASE_SERVICE_ROLE_KEY'),allowedOrigin:'http://127.0.0.1:4173'};
const fixtureFetch:typeof fetch=(input,init):Promise<Response>=>{
  const url=new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);if(url.origin!=='https://api.github.com')throw new Error('Unexpected fixture provider target.');
  return fetch('http://tryit-repository-provider:9000'+url.pathname,init);
};
const databaseFetch:typeof fetch=async(input,init):Promise<Response>=>{
  const response=await fetch(input,init);
  if(!response.ok){
    const body:unknown=await response.clone().json();
    const message=typeof body==='object'&&body!==null&&'message' in body&&typeof body.message==='string'?body.message.slice(0,500):'RPC unavailable';
    await fetch('http://tryit-repository-provider:9000/__rpc_error',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({status:response.status,message})});
  }
  return response;
};
Deno.serve(createRepositoryHandler(createRepositoryBackend(config,databaseFetch),config.allowedOrigin,fixtureFetch));
