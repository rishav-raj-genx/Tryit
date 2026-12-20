import {parseReportInput,parseReceipt,ReportError,reportRecord,type ReportInput,type ReportReceipt} from './report-contracts.ts';
import { serviceHeaders } from './service-headers.ts';
export interface SafetyConfig { readonly restUrl:string;readonly serviceKey:string;readonly allowedOrigin:string;readonly sourceHeader:'cf-connecting-ip'|'x-real-ip';readonly salt:string }
export interface SafetyBackend { readonly submit:(input:ReportInput,key:string)=>Promise<ReportReceipt> }
export function createSafetyBackend(config:SafetyConfig,fetcher:typeof fetch=fetch):SafetyBackend{
 const url=new URL(config.restUrl);if(url.username||url.password||url.search||url.hash||(url.protocol!=='https:'&&!(url.protocol==='http:'&&['127.0.0.1','tryit-media-rest'].includes(url.hostname))))throw new ReportError(503);
 return{submit:async(input,key)=>{try{const response=await fetcher(config.restUrl+'/rpc/submit_safety_report',{method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),headers:{...serviceHeaders(config.serviceKey),'content-type':'application/json'},body:JSON.stringify({input,source_key:key})});const value:unknown=await response.json();if(!response.ok)throw new ReportError(reportRecord(value)&&value['code']==='54000'?429:503);return parseReceipt(value);}catch(error:unknown){if(error instanceof ReportError)throw error;throw new ReportError(503);}}};
}
async function body(request:Request):Promise<ReportInput>{
 if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))throw new ReportError(400);
 const reader=request.body?.getReader();if(!reader)throw new ReportError(400);const decoder=new TextDecoder('utf-8',{fatal:true});let size=0;let text='';
 try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>4096){await reader.cancel();throw new ReportError(400);}text+=decoder.decode(part.value,{stream:true});}text+=decoder.decode();const value:unknown=JSON.parse(text);return parseReportInput(value);}catch(error:unknown){if(error instanceof ReportError)throw error;throw new ReportError(400);}finally{reader.releaseLock();}
}
export function createSafetyHandler(backend:SafetyBackend,config:Pick<SafetyConfig,'allowedOrigin'|'salt'|'sourceHeader'>):(request:Request)=>Promise<Response>{
 if(new URL(config.allowedOrigin).origin!==config.allowedOrigin||config.salt.length<32||!['cf-connecting-ip','x-real-ip'].includes(config.sourceHeader))throw new ReportError(503);
 return async(request:Request):Promise<Response>=>{
  const headers={'cache-control':'private, no-store','content-type':'application/json','x-content-type-options':'nosniff',Vary:'Origin','access-control-allow-origin':config.allowedOrigin,'access-control-allow-methods':'POST, OPTIONS','access-control-allow-headers':'content-type, apikey'};
  const respond=(value:unknown,status:number):Response=>new Response(JSON.stringify(value),{status,headers});
  if(request.headers.get('origin')!==config.allowedOrigin)return respond({error:'Safety request unavailable.'},403);
  if(request.method==='OPTIONS')return new Response(null,{status:204,headers});
  if(request.method!=='POST'||new URL(request.url).search)return respond({error:'Invalid safety request.'},400);
  try{
   // Configure only a gateway-overwritten source header. Never accept an identity from the body or X-Forwarded-For.
   const source=request.headers.get(config.sourceHeader);if(!source||!/^[:.0-9a-f]{3,64}$/i.test(source))throw new ReportError(503);
   const input=await body(request);const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(config.salt),{name:'HMAC',hash:'SHA-256'},false,['sign']);
   const digest=await crypto.subtle.sign('HMAC',key,new TextEncoder().encode('safety:'+source.toLowerCase()));const hash=Array.from(new Uint8Array(digest),part=>part.toString(16).padStart(2,'0')).join('');
   return respond(await backend.submit(input,hash),202);
  }catch(error:unknown){const status=error instanceof ReportError?error.status:503;return respond({error:status===429?'Safety report limit reached. Try again later.':status===400?'Check the safety report fields.':'Safety reporting is temporarily unavailable.'},status);}
 };
}
