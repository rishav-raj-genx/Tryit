import {createSafetyBackend,createSafetyHandler,type SafetyConfig} from '../_shared/safety-handler.ts';
declare const Deno:{readonly env:{readonly get:(key:string)=>string|undefined};readonly serve:(handler:(request:Request)=>Promise<Response>)=>void};
const required=(key:string):string=>{const value=Deno.env.get(key);if(!value)throw new Error('Missing safety configuration: '+key);return value;};
const sourceHeader=required('SAFETY_SOURCE_HEADER');if(sourceHeader!=='cf-connecting-ip'&&sourceHeader!=='x-real-ip')throw new Error('Unsupported trusted safety source header.');
const config:SafetyConfig={restUrl:required('SAFETY_REST_URL'),serviceKey:(Deno.env.get('TRYIT_SERVICE_KEY') || required('SUPABASE_SERVICE_ROLE_KEY')),allowedOrigin:required('SAFETY_ALLOWED_ORIGIN'),salt:required('SAFETY_SOURCE_SALT'),sourceHeader};
Deno.serve(createSafetyHandler(createSafetyBackend(config),config));
