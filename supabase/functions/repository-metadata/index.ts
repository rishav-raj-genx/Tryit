import { createRepositoryBackend, createRepositoryHandler } from '../_shared/repository-handler.ts';
declare const Deno: { readonly env: { readonly get: (key: string) => string | undefined }; readonly serve: (handler: (request: Request) => Promise<Response>) => void };
const required = (key: string): string => { const value = Deno.env.get(key); if (!value) throw new Error('Missing repository configuration: ' + key); return value; };
const config = { restUrl: required('REPOSITORY_REST_URL'), serviceKey: (Deno.env.get('TRYIT_SERVICE_KEY') || required('SUPABASE_SERVICE_ROLE_KEY')), allowedOrigin: required('REPOSITORY_ALLOWED_ORIGIN') };
Deno.serve(createRepositoryHandler(createRepositoryBackend(config), config.allowedOrigin));
